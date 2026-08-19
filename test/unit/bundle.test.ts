import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCompilerBundle } from "../../src/bundles/bundle.js";
import type { HarnessConfig } from "../../src/config/schema.js";

const roots: string[] = [];
function config(sourcePath: string, compilerExposure: "full" | "text_and_inventory" | "inventory" = "full"): HarnessConfig {
  return { projectSpec: { sources: [{ id: "plan", path: sourcePath, type: "file", role: "implementation_plan", integrity: "locked", compilerExposure }], compilerBundle: { maxFullSourceMiB: 1, maxTextHelperFileMiB: 1, maxTotalMiB: 2 } } } as unknown as HarnessConfig;
}
afterEach(async () => { await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true }))); });

describe("local compiler bundles", () => {
  it("writes deterministic inventory and source content", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "oph-bundle-")); roots.push(root);
    await writeFile(path.join(root, "plan.md"), "# Plan\n", "utf8");
    const result = await createCompilerBundle({ projectRoot: root, config: config("plan.md"), outputDir: path.join(root, "bundle"), compilerPrompt: "prompt\n" });
    expect(await readFile(path.join(result.outputDir, "sources", "plan", "plan.md"), "utf8")).toBe("# Plan\n");
    expect(await readFile(result.inventoryPath, "utf8")).toContain("originalPath: plan.md");
  });

  it("blocks sensitive filenames before materialization", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "oph-bundle-")); roots.push(root);
    await writeFile(path.join(root, ".env"), "TOKEN=secret\n", "utf8");
    await expect(createCompilerBundle({ projectRoot: root, config: config(".env"), outputDir: path.join(root, "bundle"), compilerPrompt: "prompt\n" })).rejects.toThrow(/Sensitive input/);
  });

  it("keeps binary text helpers in inventory only", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "oph-bundle-")); roots.push(root);
    await writeFile(path.join(root, "helper.bin"), Buffer.from([0, 1, 2]));
    const result = await createCompilerBundle({ projectRoot: root, config: config("helper.bin", "text_and_inventory"), outputDir: path.join(root, "bundle"), compilerPrompt: "prompt\n" });
    expect(await readFile(path.join(result.outputDir, "SOURCE_INVENTORY.yaml"), "utf8")).toContain("inventory-only");
  });
});
