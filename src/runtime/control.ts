import { access, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { HarnessError } from "../errors.js";
import { isPathWithin } from "../util/paths.js";
import { runtimeRoot, runDirectory } from "./paths.js";
import { RuntimeStore } from "./store.js";
import type { HarnessConfig } from "../config/schema.js";
import type { RunState } from "./types.js";
import type { RuntimeEvent } from "./types.js";
import { FindingSchema, UnverifiedRequiredItemSchema, type Finding, type UnverifiedRequiredItem } from "../completion/audit.js";
import { buildHumanRequiredReport, buildRunSummary } from "../reports/summary.js";
import { renderHumanRequiredJson, renderHumanRequiredMarkdown, renderRunSummaryJson, renderRunSummaryMarkdown } from "../reports/render.js";
import type { HumanRequiredReport, RunSummary } from "../reports/types.js";
import type { VerificationResult } from "../verification/runner.js";

export interface RuntimeRun { state: RunState; directory: string }

export async function latestRun(projectRoot: string, config: HarnessConfig, runId?: string): Promise<RuntimeRun> {
  const root = await runtimeRoot(projectRoot, config);
  const runs = path.join(root, "runs");
  if (runId) return readRun(runs, runId);
  let entries;
  try { entries = await readdir(runs, { withFileTypes: true }); } catch { throw noRun(); }
  const candidates: RuntimeRun[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try { candidates.push(await readRun(runs, entry.name)); } catch { /* Ignore incomplete directories. */ }
  }
  if (candidates.length === 0) throw noRun();
  candidates.sort((a, b) => b.state.updatedAt.localeCompare(a.state.updatedAt));
  return candidates[0]!;
}

export async function requestRuntimeControl(projectRoot: string, config: HarnessConfig, control: "pause" | "stop", runId?: string): Promise<RuntimeRun> {
  const run = await latestRun(projectRoot, config, runId);
  await new RuntimeStore(run.directory).requestControl(control);
  return run;
}

export async function resetRuntime(projectRoot: string, config: HarnessConfig): Promise<string> {
  const root = await runtimeRoot(projectRoot, config);
  const canonicalProject = await realpath(projectRoot);
  const canonicalRuntime = await realpath(root);
  if (isPathWithin(canonicalProject, canonicalRuntime) || canonicalProject === canonicalRuntime) {
    throw new HarnessError("CONFIG_INVALID", "fatal", "Refusing to remove runtime storage inside the project worktree.");
  }
  await rm(canonicalRuntime, { recursive: true, force: true });
  return canonicalRuntime;
}

export interface PersistedReport {
  state: RunState;
  eventCount: number;
  recentEvents: unknown[];
  /** All valid events, retained for summaries while the legacy report remains bounded. */
  events?: readonly RuntimeEvent[];
  /** Valid audit payloads recovered from all persisted events. */
  finalFindings?: readonly Finding[];
  unverifiedRequiredItems?: readonly UnverifiedRequiredItem[];
  verificationResults?: readonly VerificationResult[];
}

export async function readReport(run: RuntimeRun): Promise<PersistedReport> {
  let lines: string[] = [];
  try { lines = (await readFile(path.join(run.directory, "events.ndjson"), "utf8")).split(/\r?\n/).filter(Boolean); } catch { /* Events are optional. */ }
  const events = lines.map((line) => { try { return JSON.parse(line) as unknown; } catch { return { malformed: true }; } });
  const typedEvents = events.filter((event): event is RuntimeEvent => isRuntimeEvent(event));
  const audit = persistedAuditData(typedEvents);
  return { state: run.state, eventCount: events.length, recentEvents: events.slice(-10), events: typedEvents, finalFindings: audit.findings, unverifiedRequiredItems: audit.unverifiedRequiredItems, verificationResults: persistedVerificationResults(typedEvents) };
}

/** Build the structured summary from audit data persisted in runtime events.
 * Older runs may not contain findings; those are intentionally reported as empty.
 */
export function reportSummary(report: PersistedReport): RunSummary {
  const events = report.events ?? report.recentEvents.filter((event): event is RuntimeEvent => isRuntimeEvent(event));
  return buildRunSummary({ state: report.state, events, finalFindings: report.finalFindings ?? [], unverifiedRequiredItems: report.unverifiedRequiredItems ?? [], verificationResults: report.verificationResults ?? [] });
}

export function reportHumanRequired(report: PersistedReport): HumanRequiredReport {
  const events = report.events ?? report.recentEvents.filter((event): event is RuntimeEvent => isRuntimeEvent(event));
  return buildHumanRequiredReport({ state: report.state, events, finalFindings: report.finalFindings ?? [], unverifiedRequiredItems: report.unverifiedRequiredItems ?? [] });
}

export function reportSummaryMarkdown(report: PersistedReport): string { return renderRunSummaryMarkdown(reportSummary(report)); }
export function reportSummaryJson(report: PersistedReport): string { return renderRunSummaryJson(reportSummary(report)); }
export function reportHumanRequiredMarkdown(report: PersistedReport): string { return renderHumanRequiredMarkdown(reportHumanRequired(report)); }
export function reportHumanRequiredJson(report: PersistedReport): string { return renderHumanRequiredJson(reportHumanRequired(report)); }

export function reportMarkdown(report: PersistedReport): string {
  const { state } = report;
  return ["# OpenCode Phase Harness report", "", `- Project: ${state.projectRoot}`, `- Run: ${state.runId}`,
    `- State: ${state.status}`, `- Phase: ${state.phaseId ?? "none"}`, `- Stage: ${state.stage ?? "none"}`,
    `- Updated: ${state.updatedAt}`, `- Events: ${report.eventCount}`, `- Paused: ${state.paused}`,
    `- Stop requested: ${state.stopRequested}`, `- Last error: ${state.latestError ? `${state.latestError.code}: ${state.latestError.message}` : "none"}`, ""].join("\n");
}

export function reportJson(report: PersistedReport): string {
  // Keep the original report shape stable; use --view summary or human-required for enriched reports.
  return `${JSON.stringify({ state: report.state, eventCount: report.eventCount, recentEvents: report.recentEvents }, null, 2)}\n`;
}
export async function writeReport(output: string, destination: string): Promise<void> { await mkdir(path.dirname(destination), { recursive: true }); await writeFile(destination, output, "utf8"); }

async function readRun(runs: string, runId: string): Promise<RuntimeRun> {
  if (!/^[A-Za-z0-9._-]+$/.test(runId)) throw new HarnessError("BLOCKED", "fatal", "Invalid run ID.");
  const directory = runDirectory(runs, runId);
  try { await access(path.join(directory, "state.json")); } catch { throw noRun(runId); }
  const state = await new RuntimeStore(directory).readState();
  if (state.runId !== runId) throw new HarnessError("BLOCKED", "fatal", "Runtime state run ID does not match its directory.");
  return { state, directory };
}
function noRun(runId?: string): HarnessError { return new HarnessError("BLOCKED", "resumable", runId ? `Run '${runId}' does not exist.` : "No persisted run exists for this project."); }

function isRuntimeEvent(value: unknown): value is RuntimeEvent {
  return typeof value === "object" && value !== null && typeof (value as RuntimeEvent).type === "string" && typeof (value as RuntimeEvent).message === "string";
}

function persistedAuditData(events: readonly RuntimeEvent[]): { findings: Finding[]; unverifiedRequiredItems: UnverifiedRequiredItem[] } {
  const findings: Finding[] = [];
  const unverifiedRequiredItems: UnverifiedRequiredItem[] = [];
  for (const event of events) {
    const details = event.details;
    if (details === undefined) continue;
    const findingValues = Array.isArray(details.findings) ? details.findings : [];
    const itemValues = Array.isArray(details.unverifiedRequiredItems) ? details.unverifiedRequiredItems : [];
    for (const value of findingValues) { const parsed = FindingSchema.safeParse(value); if (parsed.success) findings.push(parsed.data); }
    for (const value of itemValues) { const parsed = UnverifiedRequiredItemSchema.safeParse(value); if (parsed.success) unverifiedRequiredItems.push(parsed.data); }
  }
  return { findings, unverifiedRequiredItems };
}

function persistedVerificationResults(events: readonly RuntimeEvent[]): VerificationResult[] {
  for (const event of [...events].reverse()) {
    if (!event.type.endsWith("FINAL_VERIFICATION") || !Array.isArray(event.details?.results)) continue;
    const results = event.details.results.filter(isVerificationResult);
    if (results.length > 0) return results;
  }
  return [];
}

function isVerificationResult(value: unknown): value is VerificationResult {
  if (typeof value !== "object" || value === null) return false;
  const result = value as Partial<VerificationResult>;
  return typeof result.id === "string" && typeof result.name === "string" && typeof result.command === "string"
    && typeof result.required === "boolean" && (result.status === "PASS" || result.status === "FAIL" || result.status === "DEFERRED")
    && (result.outcome === "PASS" || result.outcome === "FAIL") && typeof result.timedOut === "boolean"
    && typeof result.output === "string" && typeof result.durationMs === "number";
}
