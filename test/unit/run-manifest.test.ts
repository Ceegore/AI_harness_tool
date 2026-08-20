import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertRunManifestFresh, createRunManifest, writeRunManifest } from "../../src/runtime/manifest.js";
import type { HarnessConfig } from "../../src/config/schema.js";

const config = { projectSpec: { manifest: "oph-project.yaml", lock: "oph-project.lock.json" } } as HarnessConfig;

describe("run manifest", () => {
  it("accepts an unchanged input snapshot and blocks a changed map", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "oph-manifest-"));
    const runtime = path.join(root, "runtime");
    try {
      await Promise.all([
        writeFile(path.join(root, "openharness.yaml"), "schemaVersion: 1\n"),
        writeFile(path.join(root, "oph-project.yaml"), "schemaVersion: 1\n"),
        writeFile(path.join(root, "oph-project.lock.json"), "{}\n")
      ]);
      await writeRunManifest(runtime, await createRunManifest(root, config, "run-1"));
      await expect(assertRunManifestFresh(runtime, root, config, "run-1")).resolves.toBeUndefined();
      await writeFile(path.join(root, "oph-project.yaml"), "changed\n");
      await expect(assertRunManifestFresh(runtime, root, config, "run-1")).rejects.toThrow(/HARNESS_CONFIG_MUTATED/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
