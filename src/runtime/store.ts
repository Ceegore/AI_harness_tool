import { appendFile, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import writeFileAtomic from "write-file-atomic";
import { HarnessError } from "../errors.js";
import { parseFinalAuditProgress, type FinalAuditProgress } from "../final-audit/progress.js";
import { type RunState, type RuntimeEvent } from "./types.js";

export class RuntimeStore {
  public constructor(private readonly directory: string) {}

  public async initialize(state: RunState): Promise<void> { await mkdir(this.directory, { recursive: true }); await this.writeState(state); }
  public async readState(): Promise<RunState> {
    try { return parseState(JSON.parse(await readFile(path.join(this.directory, "state.json"), "utf8"))); }
    catch (error) { throw new HarnessError("BLOCKED", "fatal", "Runtime state is missing or corrupted.", error); }
  }
  public async writeState(state: RunState): Promise<void> {
    const next = { ...state, updatedAt: new Date().toISOString() };
    await writeFileAtomic(path.join(this.directory, "state.json"), `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8" });
  }
  /** Atomically applies a bounded update to the latest persisted state. */
  public async updateState(update: (state: RunState) => RunState | Promise<RunState>): Promise<RunState> {
    const current = await this.readState();
    const next = await update(current);
    await this.writeState(next);
    return this.readState();
  }
  public async event(event: RuntimeEvent): Promise<void> { await appendFile(path.join(this.directory, "events.ndjson"), `${JSON.stringify(event)}\n`, "utf8"); }
  public async requestControl(control: "pause" | "stop"): Promise<void> { await writeFileAtomic(path.join(this.directory, "control.json"), `${JSON.stringify({ control, requestedAt: new Date().toISOString() })}\n`, { encoding: "utf8" }); }
  public async clearControl(): Promise<void> { await rm(path.join(this.directory, "control.json"), { force: true }); }
  /** Stores the final-audit state atomically so it can be resumed without redoing passed audits. */
  public async writeFinalAuditProgress(progress: FinalAuditProgress): Promise<void> {
    await writeFileAtomic(path.join(this.directory, "final-audit-progress.json"), `${JSON.stringify(progress, null, 2)}\n`, { encoding: "utf8" });
  }
  /** Returns no progress for runs created before final-audit persistence existed. */
  public async readFinalAuditProgress(): Promise<FinalAuditProgress | null> {
    try { return parseFinalAuditProgress(JSON.parse(await readFile(path.join(this.directory, "final-audit-progress.json"), "utf8"))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new HarnessError("BLOCKED", "fatal", "Final-audit progress is corrupted.", error);
    }
  }
}

function parseState(value: unknown): RunState {
  if (typeof value !== "object" || value === null || (value as Partial<RunState>).schemaVersion !== 1) throw new Error("Invalid state schema.");
  return value as RunState;
}
