import { describe, expect, it } from "vitest";
import { beginCrossPhaseAudit, beginRegressionAudit, createFinalAuditProgress, nextRegressionPhase, parseFinalAuditProgress, recordCrossPhaseAudit, recordRegressionAudit, type FinalAuditResult } from "../../src/final-audit/progress.js";

const pass: FinalAuditResult = { verdict: "PASS", findings: [], unverifiedRequiredItems: [] };
const lowOnly: FinalAuditResult = { verdict: "FAIL", findings: [{ severity: "low" }], unverifiedRequiredItems: [] };
const medium: FinalAuditResult = { verdict: "PASS", findings: [{ severity: "medium" }], unverifiedRequiredItems: [] };

describe("final audit progress", () => {
  it("resumes at the first unfinished regression phase", () => {
    let progress = createFinalAuditProgress(["one", "two", "three"]);
    progress = beginRegressionAudit(progress, "one");
    progress = recordRegressionAudit(progress, "one", pass);
    progress = beginRegressionAudit(progress);
    expect(nextRegressionPhase(progress)).toBe("two");
    expect(progress.regressionAudits[0]?.status).toBe("PASSED");
  });

  it("blocks on medium findings and does not start cross-phase", () => {
    let progress = beginRegressionAudit(createFinalAuditProgress(["one"]));
    progress = recordRegressionAudit(progress, "one", medium);
    expect(progress.status).toBe("BLOCKED");
    expect(() => beginCrossPhaseAudit(progress)).toThrow();
  });

  it("allows low findings, then runs cross-phase exactly once", () => {
    let progress = beginRegressionAudit(createFinalAuditProgress(["one"]));
    progress = recordRegressionAudit(progress, "one", lowOnly);
    progress = beginCrossPhaseAudit(progress);
    expect(progress.crossPhase).toBe("RUNNING");
    progress = recordCrossPhaseAudit(progress, pass);
    expect(progress.status).toBe("COMPLETE");
    expect(() => recordCrossPhaseAudit(progress, pass)).toThrow();
  });

  it("rejects malformed or reordered persisted progress", () => {
    expect(() => parseFinalAuditProgress({ schemaVersion: 1, phaseIds: ["one"], regressionAudits: [], crossPhase: "NOT_STARTED", status: "REGRESSION_SWEEP", currentPhaseId: "one" })).toThrow();
    expect(() => parseFinalAuditProgress({ schemaVersion: 1, phaseIds: ["one", "two"], regressionAudits: [{ phaseId: "two", status: "PASSED" }, { phaseId: "one", status: "PENDING" }], crossPhase: "NOT_STARTED", status: "REGRESSION_SWEEP", currentPhaseId: "one" })).toThrow();
  });
});
