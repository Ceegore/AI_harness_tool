import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { materializeCrossPhaseAuditPacket } from "../../src/project/cross-phase.js";
import { type HarnessConfig } from "../../src/config/schema.js";
import { type ProjectMap } from "../../src/project/schema.js";

const config = (sourcePath: string, role: "authority" | "implementation_plan" = "authority"): HarnessConfig => ({
  projectSpec: { sources: [{ id: "context", path: sourcePath, type: "markdown", role, integrity: "locked", compilerExposure: "full" }] }
} as unknown as HarnessConfig);

const map = (sourceId: string): ProjectMap => ({
  schemaVersion: 1, compilerContractVersion: 1,
  compilation: { status: "READY", declaredPhaseCount: 1, unresolvedGlobalIssues: [], notes: [] },
  globalContext: [], crossPhaseAuditContext: [{ source: sourceId, selector: { type: "whole_file" } }], phases: []
});

async function fixture(contents: string): Promise<{ root: string; source: string }> {
  const root = await mkdtemp(path.join(tmpdir(), "oph-cross-phase-"));
  const source = "context.md";
  await writeFile(path.join(root, source), contents, "utf8");
  return { root, source };
}

describe("cross-phase audit packet materialization", () => {
  it("uses only locked cross-phase references and preserves provenance", async () => {
    const item = await fixture("# Integration\nKeep shared state coherent.\n");
    const packet = await materializeCrossPhaseAuditPacket(item.root, config(item.source), map("context"));
    expect(packet.scope).toBe("cross-phase-audit");
    expect(packet.excerpts).toHaveLength(1);
    expect(packet.excerpts[0]).toMatchObject({ sourceId: "context", sourceRole: "authority", contentTreatment: "authority", path: item.source, selector: "whole_file" });
    expect(packet.excerpts[0]?.sourceSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(packet.hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("is deterministic and changes when locked evidence changes", async () => {
    const item = await fixture("First version\n");
    const first = await materializeCrossPhaseAuditPacket(item.root, config(item.source), map("context"));
    const second = await materializeCrossPhaseAuditPacket(item.root, config(item.source), map("context"));
    expect(second).toEqual(first);
    await writeFile(path.join(item.root, item.source), "Second version\n", "utf8");
    const changed = await materializeCrossPhaseAuditPacket(item.root, config(item.source), map("context"));
    expect(changed.hash).not.toBe(first.hash);
    expect(changed.excerpts[0]?.content).toContain("Second version");
  });

  it("rejects an invalid cross-phase source role", async () => {
    const item = await fixture("support\n");
    const invalidConfig = config(item.source) as HarnessConfig & { projectSpec: { sources: Array<{ role: string }> } };
    invalidConfig.projectSpec.sources[0]!.role = "support_file";
    await expect(materializeCrossPhaseAuditPacket(item.root, invalidConfig, map("context"))).rejects.toThrow("invalid role");
  });
});
