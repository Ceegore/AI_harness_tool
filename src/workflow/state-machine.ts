import {
  DEFAULT_PHASE_MACHINE_LIMITS,
  type AuditTransition,
  type FindingSeverity,
  type PhaseMachineLimits,
  type PhaseMachineState,
  type PhaseTransitionInput,
  type PhaseTransitionResult,
} from "./types.js";

const blockingSeverities = new Set<FindingSeverity>(["MEDIUM", "HIGH", "CRITICAL"]);

function blocked(state: PhaseMachineState, reason: string): PhaseTransitionResult {
  return { accepted: true, event: "BLOCKED", state: { ...state, stage: "BLOCKED", blockedReason: reason, checkpointEligible: false, lastMessage: reason } };
}

function reject(state: PhaseMachineState, reason: string): PhaseTransitionResult {
  return { accepted: false, state, reason };
}

function repairState(state: PhaseMachineState, limits: PhaseMachineLimits, message: string | null): PhaseTransitionResult {
  const repairRounds = state.repairRounds + 1;
  if (repairRounds > limits.maxRepairRounds) return blocked(state, "MAX_REPAIR_ROUNDS");
  return { accepted: true, event: "REPAIR_REQUIRED", state: { ...state, stage: "REPAIR", repairRounds, checkpointEligible: false, lastMessage: message } };
}

function auditRequiresRepair(input: AuditTransition): boolean {
  return input.verdict === "FAIL" || (input.findings ?? []).some((severity) => blockingSeverities.has(severity));
}

export function createPhaseState(phaseId: string): PhaseMachineState {
  if (!phaseId.trim()) throw new Error("phaseId must not be empty");
  return { phaseId, stage: "IMPLEMENT", auditRounds: 0, repairRounds: 0, checkpointEligible: false, blockedReason: null, lastMessage: null };
}

export function transitionPhase(
  state: PhaseMachineState,
  input: PhaseTransitionInput,
  limits: PhaseMachineLimits = DEFAULT_PHASE_MACHINE_LIMITS,
): PhaseTransitionResult {
  if (!Number.isInteger(limits.maxAuditRounds) || limits.maxAuditRounds < 1 || !Number.isInteger(limits.maxRepairRounds) || limits.maxRepairRounds < 1) {
    throw new Error("phase machine limits must be positive integers");
  }
  if (state.stage === "BLOCKED") return reject(state, "Phase is blocked and cannot transition");

  switch (input.type) {
    case "IMPLEMENT_RESULT":
      if (state.stage !== "IMPLEMENT") return reject(state, `IMPLEMENT_RESULT is invalid in ${state.stage}`);
      if (input.verdict === "BLOCKED") return blocked(state, input.message ?? "IMPLEMENT_BLOCKED");
      if (input.verdict === "INCOMPLETE") return { accepted: true, event: "IMPLEMENT_RESUME", state: { ...state, lastMessage: input.message ?? "Implementation incomplete" } };
      return { accepted: true, event: "VERIFY_REQUIRED", state: { ...state, stage: "VERIFY", lastMessage: input.message ?? null } };
    case "VERIFY_RESULT":
      if (state.stage !== "VERIFY") return reject(state, `VERIFY_RESULT is invalid in ${state.stage}`);
      if (input.verdict === "BLOCKED") return blocked(state, input.message ?? "VERIFY_BLOCKED");
      if (input.verdict === "FAIL") return repairState(state, limits, input.message ?? "Verification failed; repair required");
      return { accepted: true, event: "AUDIT_REQUIRED", state: { ...state, stage: "AUDIT", lastMessage: input.message ?? null } };
    case "AUDIT_RESULT": {
      if (state.stage !== "AUDIT") return reject(state, `AUDIT_RESULT is invalid in ${state.stage}`);
      if (input.verdict === "BLOCKED") return blocked(state, input.message ?? "AUDIT_BLOCKED");
      const auditRounds = state.auditRounds + 1;
      if (auditRounds > limits.maxAuditRounds) return blocked(state, "MAX_AUDIT_ROUNDS");
      if (auditRequiresRepair(input)) {
        const next = repairState({ ...state, auditRounds }, limits, input.message ?? "Audit found repairable findings");
        return next;
      }
      return { accepted: true, event: "PHASE_PASS", state: { ...state, stage: "PHASE_PASS", auditRounds, checkpointEligible: true, lastMessage: input.message ?? null } };
    }
    case "REPAIR_RESULT":
      if (state.stage !== "REPAIR") return reject(state, `REPAIR_RESULT is invalid in ${state.stage}`);
      if (input.verdict === "BLOCKED") return blocked(state, input.message ?? "REPAIR_BLOCKED");
      if (input.verdict === "INCOMPLETE") return { accepted: true, event: "REPAIR_RESUME", state: { ...state, lastMessage: input.message ?? "Repair incomplete" } };
      return { accepted: true, event: "VERIFY_REQUIRED", state: { ...state, stage: "VERIFY", lastMessage: input.message ?? null } };
    case "CHECKPOINT_RESULT":
      if (state.stage !== "PHASE_PASS" || !state.checkpointEligible) return reject(state, "Checkpoint is only eligible after a passing audit");
      if (!input.success) return blocked(state, input.message ?? "CHECKPOINT_FAILED");
      return { accepted: true, event: "CHECKPOINT_COMPLETE", state: { ...state, stage: "CHECKPOINT", lastMessage: input.message ?? null } };
    case "START_NEXT_PHASE":
      if (state.stage !== "CHECKPOINT") return reject(state, `START_NEXT_PHASE is invalid in ${state.stage}`);
      return { accepted: true, event: "NEXT_PHASE", state: { ...createPhaseState(input.phaseId), lastMessage: `Started phase ${input.phaseId}` } };
  }
}
