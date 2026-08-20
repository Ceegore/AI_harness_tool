import { access, readFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { loadHarnessConfig } from "../config/load.js";
import { assertProjectLockFresh } from "../project/lock.js";
import { materializePhasePacket } from "../project/materialize.js";
import { loadAndValidateProjectMap } from "../project/validate.js";
import { discoverRepository } from "../git/git.js";
import { isPathWithin } from "../util/paths.js";
import { scanGlobalOpenCodeInstructionIsolation, scanProjectOpenCodeIsolation } from "../opencode/isolation.js";
import { assertSupportedOpenCodeCli, probeOpenCodeCli } from "../opencode/cli.js";

export interface DoctorCheck {
  name: string;
  passed: boolean;
  message: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  passed: boolean;
}

/** Run all local diagnostics without starting OpenCode or modifying project files. */
export async function runDoctor(projectRoot: string): Promise<DoctorReport> {
  const root = path.resolve(projectRoot);
  const checks: DoctorCheck[] = [];
  checks.push(checkNodeVersion());
  checks.push(await checkOpenCodeCompatibility());
  checks.push(await checkGitRepository(root));
  checks.push(await checkOpenCodeIsolation(root));
  checks.push(await checkGlobalOpenCodeInstructionIsolation());

  let config: Awaited<ReturnType<typeof loadHarnessConfig>> | undefined;
  let projectMap: Awaited<ReturnType<typeof loadAndValidateProjectMap>> | undefined;
  try {
    config = await loadHarnessConfig(root);
    checks.push(pass("configuration", "openharness.yaml is valid"));
  } catch (error) {
    checks.push(fail("configuration", message(error)));
  }

  if (config !== undefined) {
    try {
      projectMap = await loadAndValidateProjectMap(root, config);
      checks.push(pass("project map", `${projectMap.phases.length} phase(s) are structurally valid`));
    } catch (error) {
      checks.push(fail("project map", message(error)));
    }
    checks.push(await checkRuntimePath(root, config));
    checks.push(await checkRuntimeLockAvailability(root, config));
  } else {
    checks.push(fail("project map", "skipped because configuration is invalid"));
    checks.push(fail("runtime path", "skipped because configuration is invalid"));
  }

  if (config !== undefined && projectMap !== undefined) {
    try {
      await assertProjectLockFresh(root, config, projectMap);
      checks.push(pass("project lock", "lock exists and matches current inputs"));
    } catch (error) {
      checks.push(fail("project lock", message(error)));
    }
    try {
      for (const phase of projectMap.phases) await materializePhasePacket(root, config, projectMap, phase.id);
      checks.push(pass("phase materialization", `${projectMap.phases.length} phase packet(s) materialize successfully`));
    } catch (error) {
      checks.push(fail("phase materialization", message(error)));
    }
    checks.push(checkConfiguredPhaseRange(config, projectMap));
  } else {
    checks.push(fail("project lock", "skipped because configuration or project map is invalid"));
    checks.push(fail("phase materialization", "skipped because configuration or project map is invalid"));
    checks.push(fail("phase range", "skipped because configuration or project map is invalid"));
  }

  return { checks, passed: checks.every((check) => check.passed) };
}

/** Verifies the pinned V1 CLI contract, including the required `--pure` mode. */
export async function checkOpenCodeCompatibility(probe = probeOpenCodeCli): Promise<DoctorCheck> {
  try {
    const result = await probe();
    assertSupportedOpenCodeCli(result);
    return pass("OpenCode compatibility", `OpenCode ${result.version} supports managed V1 --pure mode`);
  } catch (error) { return fail("OpenCode compatibility", message(error)); }
}

/** Read-only fail-closed check for global OpenCode rules. */
export async function checkGlobalOpenCodeInstructionIsolation(): Promise<DoctorCheck> {
  try {
    const scan = await scanGlobalOpenCodeInstructionIsolation();
    if (scan.blocked) return fail("global OpenCode instructions", `blocked by ${scan.findings.map((finding) => finding.path).join(", ")}`);
    return pass("global OpenCode instructions", "no global OpenCode AGENTS.md detected");
  } catch (error) { return fail("global OpenCode instructions", message(error)); }
}

function checkNodeVersion(): DoctorCheck {
  const major = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  return major >= 22
    ? pass("Node.js", `Node ${process.versions.node} (requires >= 22)`)
    : fail("Node.js", `Node ${process.versions.node} is too old (requires >= 22)`);
}

async function checkGitRepository(root: string): Promise<DoctorCheck> {
  try {
    const repository = await discoverRepository(root);
    return pass("Git repository", `repository found at ${repository.root}`);
  } catch (error) {
    return fail("Git repository", message(error));
  }
}

async function checkRuntimePath(root: string, config: Awaited<ReturnType<typeof loadHarnessConfig>>): Promise<DoctorCheck> {
  const runtimePath = runtimeRoot(root, config);
  if (isPathWithin(root, runtimePath)) return fail("runtime path", `runtime path is inside the project: ${runtimePath}`);
  try {
    await access(path.dirname(runtimePath));
    return pass("runtime path", `external runtime path is available: ${runtimePath}`);
  } catch {
    return fail("runtime path", `external runtime parent is not accessible: ${path.dirname(runtimePath)}`);
  }
}

/** Read-only check for project-local OpenCode extensions, MCP, and instructions. */
export async function checkOpenCodeIsolation(root: string): Promise<DoctorCheck> {
  try {
    const scan = await scanProjectOpenCodeIsolation(root);
    if (scan.blocked) {
      const details = scan.findings.slice(0, 5).map((finding) => `${finding.code} (${finding.path})`).join(", ");
      const suffix = scan.findings.length > 5 ? `; and ${scan.findings.length - 5} more` : "";
      return fail("OpenCode isolation", `blocked by ${details}${suffix}`);
    }
    return pass("OpenCode isolation", "no project-local OpenCode extensions, enabled MCP, or instruction overrides detected");
  } catch (error) {
    return fail("OpenCode isolation", message(error));
  }
}

/**
 * Checks whether the external runtime lock is available without acquiring,
 * removing, or otherwise modifying it. A stale lock is reported as available
 * because the normal runtime lock owner can safely recover it.
 */
export async function checkRuntimeLockAvailability(
  root: string,
  config: Awaited<ReturnType<typeof loadHarnessConfig>>,
): Promise<DoctorCheck> {
  const runtimePath = runtimeRoot(root, config);
  const lockPath = path.join(runtimePath, "lock.json");
  let raw: string;
  try { raw = await readFile(lockPath, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return pass("runtime lock", "runtime lock is available (no active lock found)");
    return fail("runtime lock", `cannot inspect lock: ${message(error)}`);
  }
  let value: unknown;
  try { value = JSON.parse(raw) as unknown; }
  catch { return fail("runtime lock", "lock exists but is not valid JSON; refusing to assume availability"); }
  if (!isLockRecord(value)) return fail("runtime lock", "lock exists but has an invalid record; refusing to assume availability");
  if (value.hostname !== hostname()) return fail("runtime lock", `runtime is locked by run '${value.runId}' on host ${value.hostname}`);
  const age = Date.now() - Date.parse(value.heartbeatAt);
  if (isProcessAlive(value.pid) && age >= 0) return fail("runtime lock", `runtime is locked by run '${value.runId}' (pid ${value.pid})`);
  if (age < 30_000) return fail("runtime lock", `runtime lock heartbeat is recent (run '${value.runId}')`);
  return pass("runtime lock", `stale runtime lock can be recovered safely (run '${value.runId}')`);
}

/** Validates configured start/stop phase IDs and their order without mutating configuration. */
export function checkConfiguredPhaseRange(
  config: Awaited<ReturnType<typeof loadHarnessConfig>>,
  projectMap: Awaited<ReturnType<typeof loadAndValidateProjectMap>>,
): DoctorCheck {
  const startId = config.run.startPhase;
  const stopId = config.run.stopAfterPhase;
  if (startId === null && stopId === null) return pass("phase range", "full configured phase range is valid");
  const byId = new Map(projectMap.phases.map((phase) => [phase.id, phase]));
  if (startId !== null && !byId.has(startId)) return fail("phase range", `configured startPhase '${startId}' does not exist in the project map`);
  if (stopId !== null && !byId.has(stopId)) return fail("phase range", `configured stopAfterPhase '${stopId}' does not exist in the project map`);
  const start = startId === null ? projectMap.phases[0] : byId.get(startId);
  const stop = stopId === null ? projectMap.phases.at(-1) : byId.get(stopId);
  if (start === undefined || stop === undefined || start.order > stop.order) {
    return fail("phase range", `configured phase range is reversed: ${startId ?? "first"} → ${stopId ?? "last"}`);
  }
  if (!config.run.allowPartialRun && (startId !== null || stopId !== null)) {
    return fail("phase range", "partial phase range is configured but run.allowPartialRun is false");
  }
  return pass("phase range", `configured phase range is valid: ${start.id} → ${stop.id}`);
}

function runtimeRoot(root: string, config: Awaited<ReturnType<typeof loadHarnessConfig>>): string {
  return config.runtime.dir === null
    ? path.join(path.dirname(root), ".oph-runtime", path.basename(root))
    : path.resolve(root, config.runtime.dir);
}

interface LockRecord { pid: number; hostname: string; runId: string; startedAt: string; heartbeatAt: string; }
function isLockRecord(value: unknown): value is LockRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return Number.isSafeInteger(record.pid) && typeof record.hostname === "string" && typeof record.runId === "string" && typeof record.startedAt === "string" && typeof record.heartbeatAt === "string" && Number.isFinite(Date.parse(record.startedAt)) && Number.isFinite(Date.parse(record.heartbeatAt));
}
function isProcessAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

function pass(name: string, message: string): DoctorCheck { return { name, passed: true, message }; }
function fail(name: string, message: string): DoctorCheck { return { name, passed: false, message }; }
function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
