import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { globalOpenCodeConfigRoots, scanGlobalOpenCodeInstructionIsolation, scanProjectOpenCodeIsolation } from "../../src/opencode/isolation.js";

const temporaryRoots: string[] = [];
afterEach(async () => { await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "oph-isolation-"));
  temporaryRoots.push(root);
  return root;
}

describe("OpenCode project isolation scan", () => {
  it("reports extensions while leaving lockable project AGENTS.md untouched", async () => {
    const root = await fixture();
    await mkdir(join(root, ".opencode", "plugins"), { recursive: true });
    await writeFile(join(root, ".opencode", "plugins", "example.ts"), "export default {};");
    await writeFile(join(root, "AGENTS.md"), "project instructions");
    const result = await scanProjectOpenCodeIsolation(root);
    expect(result.blocked).toBe(true);
    expect(result.findings.map((finding) => finding.code)).toEqual(["UNTRUSTED_OPENCODE_EXTENSION"]);
    expect(await import("node:fs/promises").then(({ readFile: read }) => read(join(root, "AGENTS.md"), "utf8"))).toBe("project instructions");
  });

  it("detects enabled MCP and config instructions, but ignores disabled MCP entries", async () => {
    const root = await fixture();
    await writeFile(join(root, "opencode.json"), JSON.stringify({ instructions: ["local.md"], mcp: { safe: { enabled: false }, risky: { command: "server" } } }));
    const result = await scanProjectOpenCodeIsolation(root);
    expect(result.findings.map((finding) => finding.code)).toEqual(["ENABLED_MCP_DETECTED", "UNTRUSTED_OPENCODE_INSTRUCTION"]);
  });

  it("is clean for an ordinary project", async () => {
    const result = await scanProjectOpenCodeIsolation(await fixture());
    expect(result).toMatchObject({ blocked: false, findings: [] });
  });

  it("blocks a global OpenCode AGENTS.md from unattended use", async () => {
    const root = await fixture();
    await writeFile(join(root, "AGENTS.md"), "global rule");
    const result = await scanGlobalOpenCodeInstructionIsolation([root]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.code).toBe("UNTRUSTED_OPENCODE_INSTRUCTION");
  });

  it("includes an explicitly configured global OpenCode directory", () => {
    expect(globalOpenCodeConfigRoots({ OPENCODE_CONFIG_DIR: "C:/safe/opencode" }, "C:/home")).toContain("C:\\safe\\opencode");
  });
});
