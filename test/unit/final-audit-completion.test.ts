import { describe, expect, it } from "vitest";
import { parseCompletionResult, validateCompletionResult } from "../../src/completion/completion-protocol.js";

const regression = {
  schemaVersion: 1,
  stageExecutionId: "final-exec-1",
  attemptId: "regression-attempt-1",
  phaseId: "phase-one",
  stage: "FINAL_AUDIT",
  auditKind: "PHASE_REGRESSION",
  verdict: "PASS",
  findings: [],
  unverifiedRequiredItems: [],
  summary: "Regression audit passed."
} as const;

const crossPhase = {
  schemaVersion: 1,
  stageExecutionId: "final-exec-2",
  attemptId: "cross-phase-attempt-1",
  phaseId: null,
  stage: "FINAL_AUDIT",
  auditKind: "CROSS_PHASE",
  verdict: "PASS",
  findings: [],
  unverifiedRequiredItems: [],
  summary: "Cross-phase audit passed."
} as const;

describe("final audit completion identity", () => {
  it("accepts a phase regression result only for its phase and audit kind", () => {
    const identity = {
      stageExecutionId: "final-exec-1",
      attemptId: "regression-attempt-1",
      stage: "FINAL_AUDIT" as const,
      phaseId: "phase-one",
      auditKind: "PHASE_REGRESSION" as const
    };

    expect(parseCompletionResult(regression, identity)).toMatchObject({ auditKind: "PHASE_REGRESSION", phaseId: "phase-one" });
    expect(() => parseCompletionResult({ ...regression, phaseId: "phase-two" }, identity)).toThrow(/phaseId/);
    expect(() => parseCompletionResult({ ...regression, auditKind: "CROSS_PHASE", phaseId: null }, identity)).toThrow(/auditKind|phaseId/);
  });

  it("accepts a cross-phase result only with null phase identity", () => {
    const identity = {
      stageExecutionId: "final-exec-2",
      attemptId: "cross-phase-attempt-1",
      stage: "FINAL_AUDIT" as const,
      phaseId: null,
      auditKind: "CROSS_PHASE" as const
    };

    expect(parseCompletionResult(crossPhase, identity)).toMatchObject({ auditKind: "CROSS_PHASE", phaseId: null });
    expect(() => parseCompletionResult({ ...crossPhase, phaseId: "phase-one", auditKind: "PHASE_REGRESSION" }, identity)).toThrow(/auditKind|phaseId/);
  });

  it("rejects stale final-audit results from an earlier attempt or execution", () => {
    const identity = {
      stageExecutionId: "final-exec-current",
      attemptId: "attempt-current",
      stage: "FINAL_AUDIT" as const,
      phaseId: "phase-one",
      auditKind: "PHASE_REGRESSION" as const
    };
    const staleAttempt = { ...regression, stageExecutionId: "final-exec-current", attemptId: "attempt-old" };
    const staleExecution = { ...regression, stageExecutionId: "final-exec-old", attemptId: "attempt-current" };

    expect(validateCompletionResult(staleAttempt, identity).success).toBe(false);
    expect(validateCompletionResult(staleExecution, identity).success).toBe(false);
  });
});
