import { hostname } from "node:os";
import { mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import writeFileAtomic from "write-file-atomic";
import { HarnessError } from "../errors.js";

/** The portable, project-wide runtime lock stored outside the worktree. */
export interface RuntimeLockRecord {
  pid: number;
  hostname: string;
  startedAt: string;
  heartbeatAt: string;
  runId: string;
}

export interface RuntimeLockOptions {
  staleAfterMs?: number;
  now?: () => Date;
  hostName?: string;
  pid?: number;
  isProcessAlive?: (pid: number) => boolean | Promise<boolean>;
}

const DEFAULT_STALE_AFTER_MS = 30_000;

/**
 * Acquires the only runtime lock for a project. Stale recovery is conservative:
 * only a dead PID on this host and an old heartbeat may be reclaimed.
 */
export async function acquireRuntimeLock(
  runtimeRoot: string,
  runId: string,
  options: RuntimeLockOptions = {},
): Promise<RuntimeLock> {
  await mkdir(runtimeRoot, { recursive: true });
  const lockPath = path.join(runtimeRoot, "lock.json");
  const now = options.now ?? (() => new Date());
  const owner: RuntimeLockRecord = {
    pid: options.pid ?? process.pid,
    hostname: options.hostName ?? hostname(),
    startedAt: now().toISOString(),
    heartbeatAt: now().toISOString(),
    runId,
  };
  try {
    await createLock(lockPath, owner);
    return new RuntimeLock(lockPath, owner, options);
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
  }

  const existing = await readLock(lockPath);
  if (!existing) throw lockUnsafe("Runtime lock exists but cannot be read safely.");
  if (existing.hostname !== owner.hostname) {
    throw lockUnsafe("Runtime lock belongs to another host; remove it manually after verifying ownership.", existing);
  }
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const heartbeatAge = now().getTime() - Date.parse(existing.heartbeatAt);
  const alive = await (options.isProcessAlive ?? isProcessAlive)(existing.pid);
  if (alive || heartbeatAge <= staleAfterMs) {
    throw new HarnessError("RUNTIME_LOCKED", "resumable", `Runtime is already locked by run '${existing.runId}'.`, existing);
  }
  // Unlink only the exact lock we inspected, then retry wx creation. A race is
  // handled by the retry's normal active-lock path; we never kill a process.
  await unlink(lockPath).catch((unlinkError: unknown) => {
    if (!isNotFound(unlinkError)) throw unlinkError;
  });
  try {
    await createLock(lockPath, owner);
    return new RuntimeLock(lockPath, owner, options);
  } catch (error) {
    if (isAlreadyExists(error)) throw new HarnessError("RUNTIME_LOCKED", "resumable", "Runtime lock became active while recovering a stale lock.");
    throw error;
  }
}

export class RuntimeLock {
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private released = false;

  public constructor(
    private readonly lockPath: string,
    private readonly owner: RuntimeLockRecord,
    private readonly options: RuntimeLockOptions = {},
  ) {}

  public get record(): RuntimeLockRecord { return this.owner; }

  /** Starts periodic atomic heartbeat replacement. */
  public startHeartbeat(intervalMs = 5_000): void {
    if (this.heartbeatTimer || this.released) return;
    this.heartbeatTimer = setInterval(() => { void this.heartbeat(); }, intervalMs);
    this.heartbeatTimer.unref?.();
  }

  public async heartbeat(): Promise<void> {
    if (this.released) throw lockUnsafe("Cannot heartbeat a released runtime lock.");
    const current = await readLock(this.lockPath);
    if (!sameOwner(current, this.owner)) throw lockUnsafe("Runtime lock ownership changed; execution must stop.", current);
    const now = (this.options.now ?? (() => new Date()))().toISOString();
    await writeFileAtomic(this.lockPath, `${JSON.stringify({ ...this.owner, heartbeatAt: now }, null, 2)}\n`, { encoding: "utf8" });
    this.owner.heartbeatAt = now;
  }

  /** Stops heartbeat and removes only this process/run's lock. */
  public async release(): Promise<void> {
    if (this.released) return;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    const current = await readLock(this.lockPath);
    if (!sameOwner(current, this.owner)) throw lockUnsafe("Runtime lock ownership changed; refusing to remove it.", current);
    await rm(this.lockPath, { force: true });
    this.released = true;
  }
}

async function createLock(lockPath: string, record: RuntimeLockRecord): Promise<void> {
  await writeFile(lockPath, `${JSON.stringify(record, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
}

async function readLock(lockPath: string): Promise<RuntimeLockRecord | null> {
  try {
    const value: unknown = JSON.parse(await readFile(lockPath, "utf8"));
    if (!isRecord(value)) return null;
    if (!Number.isSafeInteger(value.pid) || typeof value.hostname !== "string" || typeof value.runId !== "string" || typeof value.startedAt !== "string" || typeof value.heartbeatAt !== "string") return null;
    if (!Number.isFinite(Date.parse(value.startedAt)) || !Number.isFinite(Date.parse(value.heartbeatAt))) return null;
    return value as unknown as RuntimeLockRecord;
  } catch { return null; }
}

function isProcessAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}
function sameOwner(a: RuntimeLockRecord | null, b: RuntimeLockRecord): boolean {
  return a !== null && a.pid === b.pid && a.hostname === b.hostname && a.runId === b.runId && a.startedAt === b.startedAt;
}
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null; }
function isAlreadyExists(error: unknown): boolean { return (error as NodeJS.ErrnoException)?.code === "EEXIST"; }
function isNotFound(error: unknown): boolean { return (error as NodeJS.ErrnoException)?.code === "ENOENT"; }
function lockUnsafe(message: string, details?: unknown): HarnessError { return new HarnessError("RUNTIME_LOCK_UNSAFE", "fatal", message, details); }
