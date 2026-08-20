import { describe, expect, it } from "vitest";
import { type CompletionResult } from "../../src/completion/completion-protocol.js";
import { type OpenCodeGateway } from "../../src/opencode/types.js";
import { type PhasePacket } from "../../src/project/materialize.js";
import { runPhaseController } from "../../src/workflow/controller.js";
import { createPhaseState, transitionPhase } from "../../src/workflow/state-machine.js";
import { type PhaseMachineState } from "../../src/workflow/types.js";

const packet: PhasePacket = {
  phase: { id: "phase-1", title: "First phase", order: 1, dependsOn: [] },
  approximateTokens: 1, excerpts: [], supportMaterials: [], verificationProfiles: ["unit"], hash: "hash"
};

const config = {
  models: {
    implement: { providerId: "provider", modelId: "implement" },
    repair: { providerId: "provider", modelId: "repair" },
    audit: { providerId: "provider", modelId: "audit" },
    finalAudit: { providerId: "provider", modelId: "final-audit" }
  },
  workflow: {
    maxAuditRoundsPerPhase: 3, maxRepairRoundsPerPhase: 3, maxContinuationsPerSession: 3
  }
} as never;

type Attempt = { stage: "IMPLEMENT" | "REPAIR" | "AUDIT"; sessionId?: string; stageExecutionId?: string };

class UnusedGateway implements OpenCodeGateway {
  public async health(): Promise<boolean> { return true; }
  public async projectPath(): Promise<string> { return "/project"; }
  public async listProviders(): Promise<unknown> { return []; }
  public async createSession(): Promise<never> { throw new Error("gateway should not be called by injected executor"); }
  public async getSession(): Promise<null> { return null; }
  public async getSessionMessages(): Promise<[]> { return []; }
  public async getSessionRuntimeStatus(): Promise<"idle"> { return "idle"; }
  public async prompt(): Promise<void> {}
  public async abort(): Promise<void> {}
  public async close(): Promise<void> {}
}

function implementResult(stageExecutionId: string, attemptId: string): CompletionResult {
  return { schemaVersion: 1, stageExecutionId, attemptId, phaseId: "phase-1", stage: "IMPLEMENT", verdict: "DONE", summary: "implemented", completedScope: ["scope"], remainingScope: [], knownBlockers: [], blockerClass: "none", testsClaimed: [] };
}

function repairResult(stageExecutionId: string, attemptId: string): CompletionResult {
  return { schemaVersion: 1, stageExecutionId, attemptId, phaseId: "phase-1", stage: "REPAIR", verdict: "DONE", addressedFindings: ["finding-1"], disputedFindings: [], remainingKnownProblems: [], knownBlockers: [], blockerClass: "none", summary: "repaired" };
}

function auditResult(stageExecutionId: string, attemptId: string): CompletionResult {
  return { schemaVersion: 1, stageExecutionId, attemptId, phaseId: "phase-1", stage: "AUDIT", verdict: "PASS", findings: [], unverifiedRequiredItems: [], summary: "clean" };
}

function dependencies(attempts: Attempt[], outcomes: Array<{ result: CompletionResult | null; incomplete: boolean }>) {
  let index = 0;
  return {
    executeStage: async (_gateway: OpenCodeGateway, request: Attempt): Promise<{ stageExecutionId: string; sessionId: string; attemptId: string; result: CompletionResult | null; incomplete: boolean }> => {
      attempts.push(request);
      const outcome = outcomes[index++] ?? { result: auditResult(`audit-exec-${index}`, `audit-attempt-${index}`), incomplete: false };
      return { stageExecutionId: outcome.result?.stageExecutionId ?? `${request.stage.toLowerCase()}-exec-${index}`, sessionId: request.sessionId ?? `session-${index}`, attemptId: outcome.result?.attemptId ?? `attempt-${index}`, ...outcome };
    },
    verify: async () => [{ id: "unit", name: "unit", required: true, outcome: "PASS" as const, exitCode: 0, output: "", durationMs: 1 }],
    checkpoint: async () => {}
  };
}

describe("phase controller resume behavior", () => {
  it("accepts an injected IMPLEMENT state and retains its prior session across continuation", async () => {
    const attempts: Attempt[] = [];
    const result = await runPhaseController({ projectRoot: "/project", config, gateway: new UnusedGateway(), packet, agent: "build" }, dependencies(attempts, [
      { result: null, incomplete: true },
      { result: implementResult("implement-exec-2", "implement-attempt-2"), incomplete: false },
      { result: auditResult("audit-exec-3", "audit-attempt-3"), incomplete: false }
    ]), { initialState: createPhaseState("phase-1"), sessionId: "prior-session", stageExecutionId: "implement-exec-1" });

    expect(result.completed).toBe(true);
    expect(attempts.slice(0, 2).map((attempt) => attempt.sessionId)).toEqual(["prior-session", "prior-session"]);
    expect(attempts[0]?.stageExecutionId).toBe("implement-exec-1");
  });

  it("resumes REPAIR with the persisted session before moving through verification", async () => {
    let state: PhaseMachineState = createPhaseState("phase-1");
    state = transitionPhase(state, { type: "IMPLEMENT_RESULT", verdict: "DONE" }).state;
    state = transitionPhase(state, { type: "VERIFY_RESULT", verdict: "FAIL" }).state;
    const attempts: Attempt[] = [];
    await runPhaseController({ projectRoot: "/project", config, gateway: new UnusedGateway(), packet, agent: "build" }, dependencies(attempts, [
      { result: repairResult("repair-exec-2", "repair-attempt-2"), incomplete: false },
      { result: auditResult("audit-exec-3", "audit-attempt-3"), incomplete: false }
    ]), { initialState: state, sessionId: "repair-session", stageExecutionId: "repair-exec-1" });

    expect(attempts[0]).toMatchObject({ stage: "REPAIR", sessionId: "repair-session", stageExecutionId: "repair-exec-1" });
  });

  it("starts AUDIT in a fresh session after a resumed implementation session", async () => {
    const attempts: Attempt[] = [];
    await runPhaseController({ projectRoot: "/project", config, gateway: new UnusedGateway(), packet, agent: "build" }, dependencies(attempts, [
      { result: implementResult("implement-exec-1", "implement-attempt-1"), incomplete: false },
      { result: auditResult("audit-exec-2", "audit-attempt-2"), incomplete: false }
    ]), { initialState: createPhaseState("phase-1"), sessionId: "resumed-implementation-session", stageExecutionId: "implement-exec-1" });

    expect(attempts.map((attempt) => attempt.stage)).toEqual(["IMPLEMENT", "AUDIT"]);
    expect(attempts[1]?.sessionId).toBeUndefined();
  });

  it("reconciles a persisted completion before issuing another prompt", async () => {
    const attempts: Attempt[] = [];
    const result = await runPhaseController({ projectRoot: "/project", config, gateway: new UnusedGateway(), packet, agent: "build" }, dependencies(attempts, [
      { result: auditResult("audit-exec-2", "audit-attempt-2"), incomplete: false }
    ]), { initialState: createPhaseState("phase-1"), sessionId: "implementation-session", stageExecutionId: "implement-exec-1", reconciledResult: implementResult("implement-exec-1", "implement-attempt-1") });

    expect(result.completed).toBe(true);
    expect(attempts.map((attempt) => attempt.stage)).toEqual(["AUDIT"]);
  });
});
