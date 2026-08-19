import { z } from "zod";

export interface FinalAuditFinding {
  readonly severity: "critical" | "high" | "medium" | "low";
  readonly id?: string;
}

export interface FinalAuditUnverifiedItem {
  readonly blocking: boolean;
  readonly item?: string;
}

export interface FinalAuditResult {
  readonly verdict: "PASS" | "FAIL" | "BLOCKED";
  readonly findings: readonly FinalAuditFinding[];
  readonly unverifiedRequiredItems: readonly FinalAuditUnverifiedItem[];
}

export type RegressionAuditStatus = "PENDING" | "RUNNING" | "PASSED" | "BLOCKED";
export type CrossPhaseAuditStatus = "NOT_STARTED" | "RUNNING" | "PASSED" | "BLOCKED";
export type FinalAuditStatus = "REGRESSION_SWEEP" | "CROSS_PHASE" | "COMPLETE" | "BLOCKED";

export interface RegressionAuditProgress {
  readonly phaseId: string;
  readonly status: RegressionAuditStatus;
  readonly result?: FinalAuditResult;
}

export interface FinalAuditProgress {
  readonly schemaVersion: 1;
  readonly phaseIds: readonly string[];
  readonly regressionAudits: readonly RegressionAuditProgress[];
  readonly crossPhase: CrossPhaseAuditStatus;
  readonly status: FinalAuditStatus;
  readonly currentPhaseId: string | null;
}

const severitySchema = z.enum(["critical", "high", "medium", "low"]);
const resultSchema = z.object({
  verdict: z.enum(["PASS", "FAIL", "BLOCKED"]),
  findings: z.array(z.object({ severity: severitySchema, id: z.string().optional() }).strict()),
  unverifiedRequiredItems: z.array(z.object({ blocking: z.boolean(), item: z.string().optional() }).strict())
}).strict();
const progressSchema = z.object({
  schemaVersion: z.literal(1),
  phaseIds: z.array(z.string().min(1)),
  regressionAudits: z.array(z.object({ phaseId: z.string().min(1), status: z.enum(["PENDING", "RUNNING", "PASSED", "BLOCKED"]), result: resultSchema.optional() }).strict()),
  crossPhase: z.enum(["NOT_STARTED", "RUNNING", "PASSED", "BLOCKED"]),
  status: z.enum(["REGRESSION_SWEEP", "CROSS_PHASE", "COMPLETE", "BLOCKED"]),
  currentPhaseId: z.string().min(1).nullable()
}).strict();

export function createFinalAuditProgress(phaseIds: readonly string[]): FinalAuditProgress {
  const ids = [...phaseIds];
  assertPhaseIds(ids);
  return { schemaVersion: 1, phaseIds: ids, regressionAudits: ids.map((phaseId) => ({ phaseId, status: "PENDING" })), crossPhase: "NOT_STARTED", status: ids.length === 0 ? "CROSS_PHASE" : "REGRESSION_SWEEP", currentPhaseId: ids[0] ?? null };
}

/** Validates and normalizes persisted JSON before it is used for a resume. */
export function parseFinalAuditProgress(value: unknown): FinalAuditProgress {
  const parsed = progressSchema.parse(value) as FinalAuditProgress;
  assertPhaseIds(parsed.phaseIds);
  if (parsed.regressionAudits.length !== parsed.phaseIds.length || parsed.regressionAudits.some((audit, index) => audit.phaseId !== parsed.phaseIds[index])) throw new Error("Final-audit regression phases must match the locked phase order.");
  const active = parsed.regressionAudits.filter((audit) => audit.status === "RUNNING");
  if (active.length > 1) throw new Error("Final-audit progress cannot have multiple running regression audits.");
  if (parsed.currentPhaseId !== null && !parsed.phaseIds.includes(parsed.currentPhaseId)) throw new Error("Final-audit current phase is not in the locked phase list.");
  return parsed;
}

/** Returns the first unfinished phase; PASSED phases are never returned. */
export function nextRegressionPhase(progress: FinalAuditProgress): string | null {
  return progress.regressionAudits.find((audit) => audit.status !== "PASSED")?.phaseId ?? null;
}

export function beginRegressionAudit(progress: FinalAuditProgress, phaseId?: string): FinalAuditProgress {
  ensureRunnable(progress);
  const target = phaseId ?? nextRegressionPhase(progress);
  if (target === null) return beginCrossPhaseAudit(progress);
  const audit = requireAudit(progress, target);
  if (audit.status === "PASSED") throw new Error(`Regression audit for phase ${target} already passed.`);
  const expected = nextRegressionPhase(progress);
  if (target !== expected) throw new Error(`Regression audits must run in locked order; expected ${expected}.`);
  return { ...progress, status: "REGRESSION_SWEEP", currentPhaseId: target, regressionAudits: progress.regressionAudits.map((item): RegressionAuditProgress => item.phaseId === target ? { phaseId: item.phaseId, status: "RUNNING" } : item) };
}

export function recordRegressionAudit(progress: FinalAuditProgress, phaseId: string, result: FinalAuditResult, blockingSeverities: readonly FinalAuditFinding["severity"][] = ["critical", "high", "medium"]): FinalAuditProgress {
  ensureRunnable(progress);
  const audit = requireAudit(progress, phaseId);
  if (audit.status !== "RUNNING" || progress.currentPhaseId !== phaseId) throw new Error(`Regression audit for phase ${phaseId} is not running.`);
  const blocked = result.verdict === "BLOCKED" || hasBlockingOutcome(result, blockingSeverities);
  const updated: RegressionAuditProgress[] = progress.regressionAudits.map((item): RegressionAuditProgress => item.phaseId === phaseId ? { phaseId: item.phaseId, status: blocked ? "BLOCKED" : "PASSED", result } : item);
  if (blocked) return { ...progress, regressionAudits: updated, status: "BLOCKED", currentPhaseId: phaseId };
  const next = updated.find((item) => item.status !== "PASSED")?.phaseId ?? null;
  return { ...progress, regressionAudits: updated, status: next === null ? "CROSS_PHASE" : "REGRESSION_SWEEP", currentPhaseId: next };
}

export function beginCrossPhaseAudit(progress: FinalAuditProgress): FinalAuditProgress {
  if (progress.status === "BLOCKED") throw new Error("Cannot start cross-phase audit from blocked progress.");
  if (progress.regressionAudits.some((audit) => audit.status !== "PASSED")) throw new Error("All regression audits must pass before cross-phase audit.");
  if (progress.crossPhase === "PASSED") return { ...progress, status: "COMPLETE", currentPhaseId: null };
  if (progress.crossPhase === "BLOCKED") throw new Error("Cross-phase audit is blocked.");
  return { ...progress, status: "CROSS_PHASE", crossPhase: "RUNNING", currentPhaseId: null };
}

export function recordCrossPhaseAudit(progress: FinalAuditProgress, result: FinalAuditResult, blockingSeverities: readonly FinalAuditFinding["severity"][] = ["critical", "high", "medium"]): FinalAuditProgress {
  if (progress.status === "BLOCKED") throw new Error("Cannot record cross-phase audit on blocked progress.");
  if (progress.crossPhase !== "RUNNING") throw new Error("Cross-phase audit is not running.");
  const blocked = result.verdict === "BLOCKED" || hasBlockingOutcome(result, blockingSeverities);
  return { ...progress, crossPhase: blocked ? "BLOCKED" : "PASSED", status: blocked ? "BLOCKED" : "COMPLETE", currentPhaseId: null };
}

export function hasBlockingOutcome(result: FinalAuditResult, blockingSeverities: readonly FinalAuditFinding["severity"][] = ["critical", "high", "medium"]): boolean {
  return result.findings.some((finding) => blockingSeverities.includes(finding.severity)) || result.unverifiedRequiredItems.some((item) => item.blocking);
}

function requireAudit(progress: FinalAuditProgress, phaseId: string): RegressionAuditProgress {
  const audit = progress.regressionAudits.find((item) => item.phaseId === phaseId);
  if (!audit) throw new Error(`Unknown regression phase: ${phaseId}.`);
  return audit;
}
function ensureRunnable(progress: FinalAuditProgress): void { if (progress.status === "BLOCKED" || progress.status === "COMPLETE") throw new Error(`Final audit is already ${progress.status.toLowerCase()}.`); }
function assertPhaseIds(ids: readonly string[]): void { if (new Set(ids).size !== ids.length || ids.some((id) => id.trim() === "")) throw new Error("Final-audit phase IDs must be unique and non-empty."); }
