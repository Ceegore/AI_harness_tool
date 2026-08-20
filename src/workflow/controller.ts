import { type CompletionResult } from "../completion/completion-protocol.js";
import { type AuditResult } from "../completion/audit.js";
import { type HarnessConfig } from "../config/schema.js";
import { type OpenCodeGateway } from "../opencode/types.js";
import { type PhasePacket } from "../project/materialize.js";
import { executeStageAttempt } from "../stages/executor.js";
import { type VerificationResult, runVerification } from "../verification/runner.js";
import { createPhaseState, transitionPhase } from "./state-machine.js";
import { type PhaseMachineState } from "./types.js";

export interface PhaseControllerDependencies {
  executeStage?: typeof executeStageAttempt;
  verify?: typeof runVerification;
  checkpoint: (phaseId: string) => Promise<void>;
  onTransition?: (state: PhaseMachineState, event: string) => Promise<void>;
  onAttempt?: (attempt: { stageExecutionId: string; attemptId: string; sessionId: string; stage: "IMPLEMENT" | "REPAIR" | "AUDIT" }) => Promise<void>;
}

export interface PhaseControllerInput { projectRoot: string; config: HarnessConfig; gateway: OpenCodeGateway; packet: PhasePacket; agent: string }
export interface PhaseControllerResult { state: PhaseMachineState; completed: boolean; sessionIds: string[] }

/** Runs one complete phase. All transitions are persisted by the caller through onTransition. */
export interface ResumablePhaseControllerInput { initialState?: PhaseMachineState; sessionId?: string; stageExecutionId?: string; reconciledResult?: CompletionResult }

export async function runPhaseController(input: PhaseControllerInput, dependencies: PhaseControllerDependencies, resume: ResumablePhaseControllerInput = {}): Promise<PhaseControllerResult> {
  const execute = dependencies.executeStage ?? executeStageAttempt;
  const verify = dependencies.verify ?? runVerification;
  const configuredSeverities = input.config.workflow.blockingSeverities ?? ["critical", "high", "medium"];
  const limits = { maxAuditRounds: input.config.workflow.maxAuditRoundsPerPhase, maxRepairRounds: input.config.workflow.maxRepairRoundsPerPhase, blockingSeverities: configuredSeverities.map((severity) => severity.toUpperCase() as "LOW" | "MEDIUM" | "HIGH" | "CRITICAL") };
  let state = resume.initialState ?? createPhaseState(input.packet.phase.id);
  if (state.phaseId !== input.packet.phase.id) throw new Error("Resumed controller state does not match the materialized phase.");
  let sessionId: string | undefined = resume.sessionId;
  const resumingAudit = resume.initialState?.stage === "AUDIT";
  const sessionIds: string[] = [];
  const stageExecutionIds: Partial<Record<"IMPLEMENT" | "REPAIR" | "AUDIT", string>> = state.stage === "IMPLEMENT" || state.stage === "REPAIR" || state.stage === "AUDIT" ? { [state.stage]: resume.stageExecutionId } : {};
  const continuations: Partial<Record<"IMPLEMENT" | "REPAIR", number>> = {};
  const advance = async (event: Parameters<typeof transitionPhase>[1]): Promise<void> => {
    const transition = transitionPhase(state, event, limits);
    if (!transition.accepted) throw new Error(`Invalid workflow transition: ${transition.reason}`);
    state = transition.state;
    await dependencies.onTransition?.(state, transition.event);
  };
  await dependencies.onTransition?.(state, "PHASE_STARTED");
  if (resume.reconciledResult !== undefined) {
    if (state.stage === "AUDIT") {
      if (resume.reconciledResult.stage !== "AUDIT") throw new Error("Reconciled completion does not match the persisted audit stage.");
      const audit: AuditResult = resume.reconciledResult;
      await advance({ type: "AUDIT_RESULT", verdict: audit.verdict, findings: audit.findings.map((finding) => finding.severity.toUpperCase() as "LOW" | "MEDIUM" | "HIGH" | "CRITICAL"), message: audit.summary });
    } else if (state.stage === "IMPLEMENT" || state.stage === "REPAIR") {
      if (resume.reconciledResult.stage !== state.stage) throw new Error("Reconciled completion does not match the persisted stage.");
      await advance(resultTransition(resume.reconciledResult));
    } else throw new Error("Only active model stages can be reconciled.");
  }
  while (state.stage !== "BLOCKED" && state.stage !== "CHECKPOINT") {
    if (state.stage === "IMPLEMENT" || state.stage === "REPAIR") {
      const stage = state.stage;
      const execution = await execute(input.gateway, {
        stage, phaseId: input.packet.phase.id, packet: input.packet, model: stage === "IMPLEMENT" ? input.config.models.implement : input.config.models.repair, agent: input.agent,
        ...(stageExecutionIds[stage] === undefined ? {} : { stageExecutionId: stageExecutionIds[stage] }),
        ...(sessionId === undefined ? {} : { sessionId }),
        onAttemptStarted: async (identity) => {
          stageExecutionIds[stage] = identity.stageExecutionId;
          sessionId = identity.sessionId;
          if (!sessionIds.includes(identity.sessionId)) sessionIds.push(identity.sessionId);
          await dependencies.onAttempt?.({ ...identity, stage });
        }
      });
      stageExecutionIds[stage] = execution.stageExecutionId;
      sessionId = execution.sessionId;
      if (!sessionIds.includes(sessionId)) sessionIds.push(sessionId);
      if (execution.incomplete || execution.result === null) {
        const continuationCount = (continuations[stage] ?? 0) + 1;
        continuations[stage] = continuationCount;
        const exhausted = continuationCount > input.config.workflow.maxContinuationsPerSession;
        await advance({ type: stage === "IMPLEMENT" ? "IMPLEMENT_RESULT" : "REPAIR_RESULT", verdict: exhausted ? "BLOCKED" : "INCOMPLETE", message: exhausted ? "MAX_CONTINUATIONS_PER_SESSION" : "No valid completion result." });
        continue;
      }
      await advance(resultTransition(execution.result));
      continue;
    }
    if (state.stage === "VERIFY") {
      const results = await verify(input.projectRoot, input.config, input.packet.verificationProfiles);
      const failed = results.filter((result) => result.required && result.outcome === "FAIL" && !isAcceptedDeferred(input.config, result, input.packet.phase.id));
      await advance({ type: "VERIFY_RESULT", verdict: failed.length === 0 ? "PASS" : "FAIL", message: verificationSummary(results) });
      continue;
    }
    if (state.stage === "AUDIT") {
      const execution = await execute(input.gateway, {
        stage: "AUDIT", phaseId: input.packet.phase.id, packet: input.packet, model: input.config.models.audit, agent: input.agent,
        ...(resumingAudit && sessionId !== undefined ? { sessionId } : {}),
        ...(stageExecutionIds.AUDIT === undefined ? {} : { stageExecutionId: stageExecutionIds.AUDIT }),
        onAttemptStarted: async (identity) => {
          stageExecutionIds.AUDIT = identity.stageExecutionId;
          sessionId = identity.sessionId;
          if (!sessionIds.includes(identity.sessionId)) sessionIds.push(identity.sessionId);
          await dependencies.onAttempt?.({ ...identity, stage: "AUDIT" });
        }
      });
      stageExecutionIds.AUDIT = execution.stageExecutionId;
      sessionId = execution.sessionId;
      if (!sessionIds.includes(execution.sessionId)) sessionIds.push(execution.sessionId);
      if (execution.incomplete || execution.result === null) { await advance({ type: "AUDIT_RESULT", verdict: "BLOCKED", message: "Independent audit ended without a valid completion result." }); continue; }
      if (execution.result.stage !== "AUDIT") throw new Error("Audit stage returned a mismatched completion result.");
      const audit: AuditResult = execution.result;
      await advance({ type: "AUDIT_RESULT", verdict: audit.verdict, findings: audit.findings.map((finding) => finding.severity.toUpperCase() as "LOW" | "MEDIUM" | "HIGH" | "CRITICAL"), message: audit.summary });
      continue;
    }
    if (state.stage === "PHASE_PASS") { await dependencies.checkpoint(input.packet.phase.id); await advance({ type: "CHECKPOINT_RESULT", success: true }); }
  }
  return { state, completed: state.stage === "CHECKPOINT", sessionIds };
}

function resultTransition(result: CompletionResult) {
  if (result.stage === "IMPLEMENT") return { type: "IMPLEMENT_RESULT" as const, verdict: result.verdict, message: result.summary };
  if (result.stage === "REPAIR") return { type: "REPAIR_RESULT" as const, verdict: result.verdict, message: result.summary };
  throw new Error(`Unexpected stage completion: ${result.stage}`);
}
function isAcceptedDeferred(config: HarnessConfig, result: VerificationResult, phaseId: string): boolean { return result.status === "DEFERRED" && result.deferredReason === "UNAVAILABLE" && config.acceptedLimitations.some((limitation) => limitation.effect === "defer_if_unavailable" && limitation.verificationCommands.includes(result.id) && (limitation.scope === "all" || limitation.scope.includes(phaseId))); }
function verificationSummary(results: VerificationResult[]): string { return results.map((result) => `${result.id}: ${result.status}`).join(", "); }
