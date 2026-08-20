import { execa, execaCommand, type ExecaError } from "execa";
import { relative, resolve, isAbsolute } from "node:path";
import { type HarnessConfig } from "../config/schema.js";

export interface VerificationResult {
  id: string; name: string; command: string; required: boolean; exitCode: number | null;
  status: "PASS" | "FAIL" | "DEFERRED"; outcome: "PASS" | "FAIL"; timedOut: boolean; deferredReason?: "UNAVAILABLE" | "CONFIG_ERROR"; deferredByLimitationId?: string;
  unavailableReason?: string; output: string; durationMs: number;
}

type ExtendedCommand = { id: string; name: string; command: string; required: boolean; cwd?: string; timeoutMinutes?: number; env?: Record<string, string>; availability?: { type: "always" } | { type: "executable"; executable: string } | { type: "command"; command: string; unavailableExitCodes: number[] } };
const asExtended = (command: unknown): ExtendedCommand => command as ExtendedCommand;
const isInside = (root: string, candidate: string): boolean => { const rel = relative(resolve(root), resolve(candidate)); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };
const combinedOutput = (stdout: unknown, stderr: unknown): string => [stdout, stderr].filter((value): value is string => typeof value === "string" && value.length > 0).join("\n").trim();

type RunningProcess = { pid?: number };
async function terminateProcessTree(child: RunningProcess): Promise<void> {
  if (!child.pid) return;
  try {
    if (process.platform === "win32") await execaCommand(`taskkill /PID ${child.pid} /T /F`, { reject: false, timeout: 5_000 });
    else { try { process.kill(-child.pid, "SIGTERM"); } catch { process.kill(child.pid, "SIGTERM"); } }
  } catch { /* Best effort cleanup. */ }
}

type AvailabilityCheck = { deferred: true; reason: string } | { deferred: false; reason: string } | undefined;
async function checkAvailability(command: ExtendedCommand): Promise<AvailabilityCheck> {
  if (!command.availability || command.availability.type === "always") return undefined;
  if (command.availability.type === "executable") {
    const probe = await execaCommand(`${command.availability.executable} --version`, { shell: true, reject: false, timeout: 5_000 });
    return probe.exitCode === 0 ? undefined : { deferred: true, reason: `Required executable is unavailable: ${command.availability.executable}` };
  }
  const probe = await execaCommand(command.availability.command, { shell: true, reject: false, timeout: 5_000 });
  if (probe.exitCode === 0) return undefined;
  if (probe.exitCode !== undefined && command.availability.unavailableExitCodes.includes(probe.exitCode)) return { deferred: true, reason: `Availability command reported unavailable (exit ${probe.exitCode}).` };
  return { deferred: false, reason: `Availability command failed unexpectedly (exit ${probe.exitCode ?? "unknown"}).` };
}

export async function runVerification(projectRoot: string, config: HarnessConfig, profileIds: string[]): Promise<VerificationResult[]> {
  const commands = profileIds.flatMap((profile) => config.verification.profiles[profile] ?? []);
  const seen = new Set<string>();
  const results: VerificationResult[] = [];
  for (const raw of commands) {
    const command = asExtended(raw);
    if (seen.has(command.id)) continue;
    seen.add(command.id);
    const started = Date.now();
    const base = { id: command.id, name: command.name, command: command.command, required: command.required };
    const availability = await checkAvailability(command);
    if (availability !== undefined) {
      const status = availability.deferred ? "DEFERRED" : "FAIL";
      results.push({ ...base, status, outcome: "FAIL", timedOut: false, ...(availability.deferred ? { deferredReason: "UNAVAILABLE" as const } : {}), unavailableReason: availability.reason, exitCode: null, output: availability.reason, durationMs: Date.now() - started });
      continue;
    }
    const cwd = command.cwd ? resolve(projectRoot, command.cwd) : projectRoot;
    if (!isInside(projectRoot, cwd)) { const reason = "Verification working directory must remain inside the project root."; results.push({ ...base, status: "FAIL", outcome: "FAIL", timedOut: false, deferredReason: "CONFIG_ERROR", unavailableReason: reason, exitCode: null, output: reason, durationMs: Date.now() - started }); continue; }
    let child: RunningProcess | undefined;
    try {
      const options = { shell: true as const, cwd, extendEnv: true as const, timeout: (command.timeoutMinutes ?? config.timeouts.verificationCommandMinutes) * 60_000, reject: false as const, buffer: true as const, ...(command.env ? { env: command.env } : {}) };
      const processHandle = execa(command.command, options);
      child = processHandle as unknown as RunningProcess;
      const result = await processHandle;
      const timedOut = Boolean((result as unknown as { timedOut?: boolean }).timedOut);
      const passed = result.exitCode === 0 && !timedOut;
      results.push({ ...base, status: passed ? "PASS" : "FAIL", outcome: passed ? "PASS" : "FAIL", timedOut, exitCode: result.exitCode ?? null, output: combinedOutput(result.stdout, result.stderr), durationMs: Date.now() - started });
    } catch (error) {
      const execaError = error as ExecaError;
      const timedOut = Boolean(execaError.timedOut);
      if (timedOut && child) await terminateProcessTree(child);
      results.push({ ...base, status: "FAIL", outcome: "FAIL", timedOut, exitCode: execaError.exitCode ?? null, output: combinedOutput(execaError.stdout, execaError.stderr) || (error instanceof Error ? error.message : "Verification process failed."), durationMs: Date.now() - started });
    }
  }
  return results;
}
