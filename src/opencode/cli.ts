import { execa } from "execa";
import { HarnessError } from "../errors.js";

export interface OpenCodeCliProbe { executable: string; pureSupported: boolean; version: string }

/** Read-only capability probe; it never starts an OpenCode server or authenticates a provider. */
export async function probeOpenCodeCli(executable = "opencode"): Promise<OpenCodeCliProbe> {
  const [versionResult, helpResult] = await Promise.all([
    execa(executable, ["--version"], { reject: false, stdin: "ignore" }),
    execa(executable, ["--help"], { reject: false, stdin: "ignore" })
  ]);
  if (versionResult.exitCode !== 0 || helpResult.exitCode !== 0) throw new HarnessError("BLOCKED", "fatal", "OpenCode CLI is unavailable or did not respond to read-only capability probes.", { executable, versionError: versionResult.stderr, helpError: helpResult.stderr });
  const version = versionResult.stdout.trim();
  if (!version) throw new HarnessError("BLOCKED", "fatal", "OpenCode CLI did not provide a version.");
  return { executable, version, pureSupported: /(?:^|\s)--pure(?:\s|,|$)/m.test(helpResult.stdout) };
}

export function assertSupportedOpenCodeCli(probe: OpenCodeCliProbe): void {
  if (!probe.pureSupported) throw new HarnessError("BLOCKED", "fatal", "OPENCODE_MAJOR_UNSUPPORTED: required --pure capability is unavailable.");
  const major = Number.parseInt(probe.version.replace(/^v/i, "").split(".")[0] ?? "", 10);
  if (!Number.isFinite(major) || major !== 1) throw new HarnessError("BLOCKED", "fatal", `OPENCODE_MAJOR_UNSUPPORTED: expected OpenCode 1.x, received '${probe.version}'.`);
}
