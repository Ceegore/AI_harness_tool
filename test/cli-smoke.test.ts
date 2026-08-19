import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const builtCli = path.join(repositoryRoot, "dist", "cli.js");
const tsxBinary = process.platform === "win32"
  ? path.join(repositoryRoot, "node_modules", ".bin", "tsx.cmd")
  : path.join(repositoryRoot, "node_modules", ".bin", "tsx");

function cliCommand(): { executable: string; args: string[] } {
  if (existsSync(tsxBinary)) return { executable: tsxBinary, args: ["src/cli.ts"] };
  if (existsSync(builtCli)) return { executable: process.execPath, args: [builtCli] };
  throw new Error("CLI smoke tests require dist/cli.js or an installed tsx binary. Run `npm run build` first.");
}

function runCli(...args: string[]): string {
  const command = cliCommand();
  return execFileSync(command.executable, [...command.args, ...args], {
    cwd: repositoryRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  }, 20_000);
}

describe("CLI smoke checks", () => {
  it("prints a semantic version", () => {
    expect(runCli("--version").trim()).toMatch(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/);
  }, 20_000);

  it("shows the required top-level commands in help", () => {
    const help = runCli("--help");
    for (const command of ["init", "project", "phase", "validate-config", "status", "pause", "stop", "resume", "report", "reset-runtime", "doctor"]) {
      expect(help).toContain(command);
    }
  }, 20_000);

  it("shows project and phase subcommands in help", () => {
    const projectHelp = runCli("project", "--help");
    for (const command of ["validate", "compiler-prompt", "audit-prompt", "compiler-bundle", "audit-bundle"]) {
      expect(projectHelp).toContain(command);
    }

    const phaseHelp = runCli("phase", "--help");
    for (const command of ["preview", "list"]) expect(phaseHelp).toContain(command);
  }, 20_000);
});
