import { access, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { HarnessError } from "../errors.js";
import { isPathWithin } from "../util/paths.js";
import { runtimeRoot, runDirectory } from "./paths.js";
import { RuntimeStore } from "./store.js";
import type { HarnessConfig } from "../config/schema.js";
import type { RunState } from "./types.js";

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

export interface PersistedReport { state: RunState; eventCount: number; recentEvents: unknown[] }

export async function readReport(run: RuntimeRun): Promise<PersistedReport> {
  let lines: string[] = [];
  try { lines = (await readFile(path.join(run.directory, "events.ndjson"), "utf8")).split(/\r?\n/).filter(Boolean); } catch { /* Events are optional. */ }
  const events = lines.map((line) => { try { return JSON.parse(line) as unknown; } catch { return { malformed: true }; } });
  return { state: run.state, eventCount: events.length, recentEvents: events.slice(-10) };
}

export function reportMarkdown(report: PersistedReport): string {
  const { state } = report;
  return ["# OpenCode Phase Harness report", "", `- Project: ${state.projectRoot}`, `- Run: ${state.runId}`,
    `- State: ${state.status}`, `- Phase: ${state.phaseId ?? "none"}`, `- Stage: ${state.stage ?? "none"}`,
    `- Updated: ${state.updatedAt}`, `- Events: ${report.eventCount}`, `- Paused: ${state.paused}`,
    `- Stop requested: ${state.stopRequested}`, `- Last error: ${state.latestError ? `${state.latestError.code}: ${state.latestError.message}` : "none"}`, ""].join("\n");
}

export function reportJson(report: PersistedReport): string { return `${JSON.stringify(report, null, 2)}\n`; }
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
