import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import writeFileAtomic from "write-file-atomic";
import { HarnessError } from "../errors.js";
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
  public async event(event: RuntimeEvent): Promise<void> { await appendFile(path.join(this.directory, "events.ndjson"), `${JSON.stringify(event)}\n`, "utf8"); }
  public async requestControl(control: "pause" | "stop"): Promise<void> { await writeFileAtomic(path.join(this.directory, "control.json"), `${JSON.stringify({ control, requestedAt: new Date().toISOString() })}\n`, { encoding: "utf8" }); }
}

function parseState(value: unknown): RunState {
  if (typeof value !== "object" || value === null || (value as Partial<RunState>).schemaVersion !== 1) throw new Error("Invalid state schema.");
  return value as RunState;
}
