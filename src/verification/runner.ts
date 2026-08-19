import { execa } from "execa";
import { type HarnessConfig } from "../config/schema.js";

export interface VerificationResult { id: string; name: string; required: boolean; outcome: "PASS" | "FAIL"; exitCode: number | undefined; output: string; durationMs: number }

export async function runVerification(projectRoot: string, config: HarnessConfig, profileIds: string[]): Promise<VerificationResult[]> {
  const commands = profileIds.flatMap((profile) => config.verification.profiles[profile] ?? []);
  const seen = new Set<string>();
  const results: VerificationResult[] = [];
  for (const command of commands) {
    if (seen.has(command.id)) continue;
    seen.add(command.id);
    const started = Date.now();
    try {
      const result = await execa({ shell: true, cwd: projectRoot, timeout: config.timeouts.verificationCommandMinutes * 60_000, reject: false })`${command.command}`;
      results.push({ id: command.id, name: command.name, required: command.required, outcome: result.exitCode === 0 ? "PASS" : "FAIL", exitCode: result.exitCode, output: `${result.stdout}\n${result.stderr}`.trim(), durationMs: Date.now() - started });
    } catch (error) {
      results.push({ id: command.id, name: command.name, required: command.required, outcome: "FAIL", exitCode: undefined, output: error instanceof Error ? error.message : "Verification process failed.", durationMs: Date.now() - started });
    }
  }
  return results;
}
