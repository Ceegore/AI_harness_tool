import { access, readdir } from "node:fs/promises";
import path from "node:path";
import { HarnessError } from "../errors.js";
import type { HarnessConfig } from "../config/schema.js";
import { runtimeRoot, runDirectory } from "./paths.js";
import { RuntimeStore } from "./store.js";
import type { RunState } from "./types.js";

export interface ResumableRun { state: RunState; directory: string }
export type RuntimeTransition = "pause" | "resume" | "stop";

/** Returns persisted runs that can safely be resumed by a controller. */
export async function discoverResumableRuns(projectRoot: string, config: HarnessConfig): Promise<ResumableRun[]> {
  const root = await runtimeRoot(projectRoot, config);
  const runs = path.join(root, "runs");
  let entries;
  try { entries = await readdir(runs, { withFileTypes: true }); } catch { return []; }
  const discovered: ResumableRun[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9._-]+$/.test(entry.name)) continue;
    const directory = runDirectory(runs, entry.name);
    try {
      await access(path.join(directory, "state.json"));
      const state = await new RuntimeStore(directory).readState();
      if (state.runId === entry.name && (state.status === "RUNNING" || state.status === "PAUSED")) {
        discovered.push({ state, directory });
      }
    } catch { /* Ignore incomplete or corrupt run directories during discovery. */ }
  }
  discovered.sort((a, b) => b.state.updatedAt.localeCompare(a.state.updatedAt));
  return discovered;
}

/** Applies one idempotent, fail-closed runtime transition atomically. */
export async function transitionRuntimeState(run: ResumableRun, transition: RuntimeTransition): Promise<RunState> {
  const store = new RuntimeStore(run.directory);
  const result = await store.updateState((current) => {
    if (current.runId !== run.state.runId) throw blocked("Run identity changed while transitioning.");
    switch (transition) {
      case "pause":
        if (current.status === "PAUSED") return { ...current, paused: true, stopRequested: false };
        if (current.status !== "RUNNING") throw blocked(`Cannot pause a ${current.status.toLowerCase()} run.`);
        return { ...current, status: "PAUSED", paused: true, stopRequested: false };
      case "resume":
        if (current.status === "RUNNING" && !current.paused) return current;
        if (current.status !== "PAUSED") throw blocked(`Cannot resume a ${current.status.toLowerCase()} run.`);
        return { ...current, status: "RUNNING", paused: false, stopRequested: false };
      case "stop":
        if (current.status === "STOPPED") return { ...current, paused: false, stopRequested: true };
        if (current.status !== "RUNNING" && current.status !== "PAUSED") throw blocked(`Cannot stop a ${current.status.toLowerCase()} run.`);
        return { ...current, status: "STOPPED", paused: false, stopRequested: true };
    }
  });
  await store.clearControl();
  return result;
}

function blocked(message: string): HarnessError {
  return new HarnessError("BLOCKED", "resumable", message);
}
