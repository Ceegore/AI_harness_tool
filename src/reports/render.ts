import type { HumanRequiredReport, RunSummary } from "./types.js";

export function renderRunSummaryMarkdown(summary: RunSummary): string {
  const counts = Object.entries(summary.findingCounts).map(([severity, count]) => `- ${severity}: ${count}`);
  const events = Object.entries(summary.eventTypeCounts).map(([type, count]) => `- ${type}: ${count}`);
  return ["# Run summary", "", `- Run: ${summary.runId}`, `- Project: ${summary.projectRoot}`,
    `- Status: ${summary.status}`, `- Completion: ${summary.completionQualifier ?? "not complete"}`, `- Phase: ${summary.phaseId ?? "none"}`, `- Stage: ${summary.stage ?? "none"}`,
    `- Created: ${summary.startedAt}`, `- Updated: ${summary.updatedAt}`, `- Events: ${summary.eventCount}`,
    `- Human-required items: ${summary.humanRequiredCount}`, "", "## Findings", "", ...counts,
    "", "## Verification", "", ...(summary.verificationResults.length === 0 ? ["- none"] : summary.verificationResults.map((result) => `- ${result.id}: ${result.status}${result.deferredByLimitationId === undefined ? "" : ` (accepted limitation: ${result.deferredByLimitationId})`}`)),
    ...(summary.acceptedLimitationIds.length === 0 ? [] : ["", `- Accepted limitations: ${summary.acceptedLimitationIds.join(", ")}`]),
    "", "## Event types", "", ...(events.length > 0 ? events : ["- none"]), "",
    `- Latest error: ${summary.latestError ? `${summary.latestError.code}: ${summary.latestError.message}` : "none"}`, ""].join("\n");
}

export function renderHumanRequiredMarkdown(report: HumanRequiredReport): string {
  const lines = ["# Human-required actions", "", `- Run: ${report.runId}`, `- Status: ${report.status}`, ""];
  if (report.items.length === 0) return [...lines, "No human action is currently required.", ""].join("\n");
  lines.push(`Items requiring review: ${report.items.length}`, "");
  for (const item of report.items) {
    lines.push(`## ${item.id}: ${item.title}`, "", `- Type: ${item.kind}`, `- Severity: ${item.severity}`,
      `- Reason: ${item.reason}`, `- Remediation outcome: ${item.remediationOutcome}`);
    if (item.evidence.length > 0) lines.push("- Evidence:", ...item.evidence.map((evidence) => `  - ${evidence}`));
    lines.push("");
  }
  return lines.join("\n");
}

export function renderRunSummaryJson(summary: RunSummary): string { return `${JSON.stringify(summary, null, 2)}\n`; }
export function renderHumanRequiredJson(report: HumanRequiredReport): string { return `${JSON.stringify(report, null, 2)}\n`; }
