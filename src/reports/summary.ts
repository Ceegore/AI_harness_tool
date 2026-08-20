import type { Finding } from "../completion/audit.js";
import type { ReportInput, RunSummary, HumanRequiredReport, HumanRequiredItem } from "./types.js";

const severities: readonly Finding["severity"][] = ["critical", "high", "medium", "low"];

export function buildRunSummary(input: ReportInput): RunSummary {
  const eventTypeCounts: Record<string, number> = {};
  for (const event of input.events) eventTypeCounts[event.type] = (eventTypeCounts[event.type] ?? 0) + 1;
  const findingCounts = Object.fromEntries(severities.map((severity) => [severity, 0])) as Record<Finding["severity"], number>;
  for (const finding of input.finalFindings) findingCounts[finding.severity] += 1;
  const blockingFindingCount = input.finalFindings.filter((finding) => ["critical", "high", "medium"].includes(finding.severity)).length;
  const humanRequiredCount = blockingFindingCount + (input.unverifiedRequiredItems?.length ?? 0);
  const verificationResults = input.verificationResults ?? [];
  const acceptedLimitationIds = [...new Set(verificationResults.flatMap((result) => result.deferredByLimitationId === undefined ? [] : [result.deferredByLimitationId]))];
  const completionQualifier = input.state.status !== "COMPLETE" ? null : acceptedLimitationIds.length > 0 ? "COMPLETE WITH ACCEPTED LIMITATIONS" : "COMPLETE";
  return {
    runId: input.state.runId, projectRoot: input.state.projectRoot, status: input.state.status,
    phaseId: input.state.phaseId, stage: input.state.stage, startedAt: input.state.createdAt,
    updatedAt: input.state.updatedAt, eventCount: input.events.length, eventTypeCounts,
    findingCounts, blockingFindingCount, humanRequiredCount, latestError: input.state.latestError,
    lastEvent: input.events.at(-1) ?? null, verificationResults, acceptedLimitationIds, completionQualifier,
  };
}

export function buildHumanRequiredReport(input: ReportInput): HumanRequiredReport {
  const items: HumanRequiredItem[] = [];
  for (const finding of input.finalFindings) {
    if (!["critical", "high", "medium"].includes(finding.severity)) continue;
    items.push({ kind: "finding", id: finding.id, title: finding.title, severity: finding.severity,
      reason: `${finding.observed} Expected: ${finding.expected}`, evidence: finding.evidence,
      remediationOutcome: finding.remediationOutcome });
  }
  for (const item of input.unverifiedRequiredItems ?? []) {
    items.push({ kind: "unverified-required-item", id: `required:${item.item}`, title: item.item,
      severity: item.blocking ? "blocking" : "low", reason: item.reason, evidence: [], remediationOutcome: "Human verification required." });
  }
  return { runId: input.state.runId, status: input.state.status, items };
}
