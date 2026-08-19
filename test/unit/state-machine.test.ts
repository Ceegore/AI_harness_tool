import { describe, expect, it } from "vitest";
import { createPhaseState, transitionPhase } from "../../src/workflow/state-machine.js";

const done = { type: "IMPLEMENT_RESULT" as const, verdict: "DONE" as const };
const passVerify = { type: "VERIFY_RESULT" as const, verdict: "PASS" as const };
const passAudit = { type: "AUDIT_RESULT" as const, verdict: "PASS" as const, findings: [] };

function throughAudit() {
  let state = createPhaseState("phase-1");
  state = transitionPhase(state, done).state;
  state = transitionPhase(state, passVerify).state;
  return { state, result: transitionPhase(state, passAudit) };
}

describe("phase state machine", () => {
  it("runs implement, verify, audit and becomes checkpoint eligible only after a clean audit", () => {
    const { result } = throughAudit();
    expect(result.accepted).toBe(true);
    if (result.accepted) expect(result.state).toMatchObject({ stage: "PHASE_PASS", checkpointEligible: true, auditRounds: 1 });
  });

  it("routes verification failures to repair and then back to verify", () => {
    let state = transitionPhase(createPhaseState("p"), done).state;
    const failed = transitionPhase(state, { type: "VERIFY_RESULT", verdict: "FAIL" });
    expect(failed).toMatchObject({ accepted: true, event: "REPAIR_REQUIRED", state: { stage: "REPAIR", repairRounds: 1 } });
    if (failed.accepted) expect(transitionPhase(failed.state, { type: "REPAIR_RESULT", verdict: "DONE" }).state.stage).toBe("VERIFY");
  });

  it("blocks on blocking audit and enforces both loop limits", () => {
    const initial = transitionPhase(createPhaseState("p"), done).state;
    const verify = transitionPhase(initial, passVerify).state;
    const blocked = transitionPhase(verify, { type: "AUDIT_RESULT", verdict: "FAIL", findings: ["CRITICAL"] });
    expect(blocked).toMatchObject({ accepted: true, event: "REPAIR_REQUIRED" });

    let state = verify;
    const limits = { maxAuditRounds: 1, maxRepairRounds: 1, blockingSeverities: ["MEDIUM", "HIGH", "CRITICAL"] as const };
    state = transitionPhase(state, { type: "AUDIT_RESULT", verdict: "FAIL", findings: ["HIGH"] }, limits).state;
    state = transitionPhase(state, { type: "REPAIR_RESULT", verdict: "DONE" }, limits).state;
    state = transitionPhase(state, passVerify, limits).state;
    const overAudit = transitionPhase(state, { type: "AUDIT_RESULT", verdict: "FAIL", findings: ["HIGH"] }, limits);
    expect(overAudit).toMatchObject({ accepted: true, state: { stage: "BLOCKED", blockedReason: "MAX_AUDIT_ROUNDS" } });
  });

  it("uses the reviewed blocking-severity policy", () => {
    const state = transitionPhase(transitionPhase(createPhaseState("p"), done).state, passVerify).state;
    const result = transitionPhase(state, { type: "AUDIT_RESULT", verdict: "PASS", findings: ["LOW"] }, { maxAuditRounds: 1, maxRepairRounds: 1, blockingSeverities: ["LOW"] });
    expect(result).toMatchObject({ accepted: true, event: "REPAIR_REQUIRED" });
  });

  it("rejects checkpoint before audit pass and supports the next phase", () => {
    const early = transitionPhase(createPhaseState("p"), { type: "CHECKPOINT_RESULT", success: true });
    expect(early.accepted).toBe(false);
    const { result } = throughAudit();
    if (!result.accepted) throw new Error("expected pass");
    const checkpoint = transitionPhase(result.state, { type: "CHECKPOINT_RESULT", success: true });
    expect(checkpoint).toMatchObject({ accepted: true, state: { stage: "CHECKPOINT" } });
    if (checkpoint.accepted) expect(transitionPhase(checkpoint.state, { type: "START_NEXT_PHASE", phaseId: "p2" }).state.stage).toBe("IMPLEMENT");
  });
});
