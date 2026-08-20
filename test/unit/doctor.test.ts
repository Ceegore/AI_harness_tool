import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkConfiguredPhaseRange, checkOpenCodeCompatibility, checkOpenCodeIsolation, checkRuntimeLockAvailability } from "../../src/doctor/index.js";
import type { HarnessConfig } from "../../src/config/schema.js";
import type { ProjectMap } from "../../src/project/schema.js";
import type { OpenCodeCliProbe } from "../../src/opencode/cli.js";
import { hasPureCapability } from "../../src/opencode/cli.js";

const roots: string[] = [];
const config = (startPhase: string | null, stopAfterPhase: string | null, allowPartialRun = true): HarnessConfig => ({
  run: { startPhase, stopAfterPhase, allowPartialRun },
  runtime: { dir: null, mode: "external" }
} as HarnessConfig);
const projectMap = { phases: [{ id: "build", order: 1 }, { id: "ship", order: 2 }] } as ProjectMap;

describe("doctor readiness checks", () => {
  it("blocks project-local OpenCode extensions without modifying files", async () => {
    const root = await mkdtemp(join(tmpdir(), "oph-doctor-"));
    roots.push(root);
    await mkdir(join(root, ".opencode", "plugins"), { recursive: true });
    await writeFile(join(root, ".opencode", "plugins", "plugin.ts"), "export default {};\n");
    const result = await checkOpenCodeIsolation(root);
    expect(result.passed).toBe(false);
    expect(result.name).toBe("OpenCode isolation");
  });

  it("accepts a complete phase range and rejects a reversed range", () => {
    expect(checkConfiguredPhaseRange(config("build", "ship"), projectMap).passed).toBe(true);
    expect(checkConfiguredPhaseRange(config("ship", "build"), projectMap).passed).toBe(false);
  });

  it("reports a missing runtime lock as available without creating it", async () => {
    const root = await mkdtemp(join(tmpdir(), "oph-doctor-"));
    roots.push(root);
    const result = await checkRuntimeLockAvailability(root, config(null, null));
    expect(result.passed).toBe(true);
    expect(result.message).toContain("no active lock");
  });

  it("reports an incompatible OpenCode major through the compatibility check", async () => {
    const result = await checkOpenCodeCompatibility(async () => ({ version: "2.0.0", help: "--pure" }) as OpenCodeCliProbe);
    expect(result).toMatchObject({ passed: false, name: "OpenCode compatibility" });
  });

  it("recognizes ANSI-formatted pure capability help", () => {
    expect(hasPureCapability("\u001b[36m--pure\u001b[0m  run without external plugins")).toBe(true);
  });
});

afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
