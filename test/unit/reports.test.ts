import { describe, expect, it } from "vitest";
import { buildHumanRequiredReport, buildRunSummary, renderHumanRequiredMarkdown, renderRunSummaryMarkdown } from "../../src/reports/index.js";
import type { RunState, RuntimeEvent } from "../../src/runtime/types.js";
import type { Finding, UnverifiedRequiredItem } from "../../src/completion/audit.js";
import { reportHumanRequiredMarkdown, reportJson, reportSummaryMarkdown } from "../../src/runtime/control.js";
import type { VerificationResult } from "../../src/verification/runner.js";

const state: RunState = {
  schemaVersion: 1, runId: "run-1", projectRoot: "C:/project", status: "BLOCKED", phaseId: "phase-2",
  stage: "FINAL_AUDIT", stageExecutionId: "exec-1", activeAttemptId: null, activeSessionId: null,
  paused: false, stopRequested: false, createdAt: "2026-08-20T10:00:00.000Z", updatedAt: "2026-08-20T10:05:00.000Z",
  baselineHeadCommit: "abc", latestObservedHeadCommit: "def", latestError: { code: "AUDIT_BLOCKED", message: "Review required" },
};
const events: RuntimeEvent[] = [
  { timestamp: state.createdAt, type: "RUN_STARTED", message: "started" },
  { timestamp: state.updatedAt, type: "AUDIT_BLOCKED", message: "blocked" },
];
const finding: Finding = { id: "F-1", severity: "high", title: "Missing test", requirement: "Tests", evidence: ["test output"], observed: "No test", expected: "Test exists", remediationOutcome: "Not repaired" };
const unverified: UnverifiedRequiredItem = { item: "Human acceptance", blocking: true, reason: "No reviewer approval" };
const deferredVerification: VerificationResult = { id: "sdk", name: "SDK", command: "sdk test", required: true, exitCode: null, status: "DEFERRED", outcome: "FAIL", timedOut: false, deferredReason: "UNAVAILABLE", deferredByLimitationId: "lim-sdk", unavailableReason: "SDK unavailable", output: "SDK unavailable", durationMs: 1 };

describe("reports", () => {
  it("summarizes state, events, and final findings deterministically", () => {
    const summary = buildRunSummary({ state, events, finalFindings: [finding], unverifiedRequiredItems: [unverified] });
    expect(summary.eventTypeCounts).toEqual({ RUN_STARTED: 1, AUDIT_BLOCKED: 1 });
    expect(summary.findingCounts).toEqual({ critical: 0, high: 1, medium: 0, low: 0 });
    expect(summary.blockingFindingCount).toBe(1);
    expect(summary.humanRequiredCount).toBe(2);
    expect(summary.lastEvent?.type).toBe("AUDIT_BLOCKED");
  });

  it("renders a human-readable summary and action report", () => {
    const input = { state, events, finalFindings: [finding], unverifiedRequiredItems: [unverified] };
    const summaryMarkdown = renderRunSummaryMarkdown(buildRunSummary(input));
    const humanMarkdown = renderHumanRequiredMarkdown(buildHumanRequiredReport(input));
    expect(summaryMarkdown).toContain("# Run summary");
    expect(summaryMarkdown).toContain("- high: 1");
    expect(humanMarkdown).toContain("F-1: Missing test");
    expect(humanMarkdown).toContain("required:Human acceptance");
  });

  it("explicitly reports when no human action is required", () => {
    const report = buildHumanRequiredReport({ state: { ...state, status: "COMPLETE" }, events: [], finalFindings: [] });
    expect(report.items).toHaveLength(0);
    expect(renderHumanRequiredMarkdown(report)).toContain("No human action is currently required.");
  });

  it("renders persisted audit payloads through the report views", () => {
    const persisted = {
      state,
      eventCount: events.length,
      recentEvents: events,
      events: [{ ...events[1], details: { findings: [finding], unverifiedRequiredItems: [unverified] } }],
      finalFindings: [finding],
      unverifiedRequiredItems: [unverified],
    };
    expect(reportSummaryMarkdown(persisted)).toContain("- Human-required items: 2");
    expect(reportHumanRequiredMarkdown(persisted)).toContain("F-1: Missing test");
    expect(JSON.parse(reportJson(persisted))).not.toHaveProperty("finalFindings");
  });

  it("qualifies completed runs with accepted verification limitations", () => {
    const summary = buildRunSummary({ state: { ...state, status: "COMPLETE" }, events, finalFindings: [], verificationResults: [deferredVerification] });
    expect(summary.completionQualifier).toBe("COMPLETE WITH ACCEPTED LIMITATIONS");
    expect(renderRunSummaryMarkdown(summary)).toContain("COMPLETE WITH ACCEPTED LIMITATIONS");
    expect(renderRunSummaryMarkdown(summary)).toContain("accepted limitation: lim-sdk");
  });
});
