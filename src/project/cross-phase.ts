import { type HarnessConfig } from "../config/schema.js";
import { sha256, sha256File } from "../util/hash.js";
import { resolveProjectPath } from "../util/paths.js";
import { extractSource } from "./selectors.js";
import { type ProjectMap, type SourceRef } from "./schema.js";
import { type PacketExcerpt } from "./materialize.js";

/** The bounded, immutable evidence packet supplied to the cross-phase auditor. */
export interface CrossPhaseAuditPacket {
  readonly scope: "cross-phase-audit";
  readonly approximateTokens: number;
  readonly excerpts: readonly PacketExcerpt[];
  readonly hash: string;
}

/**
 * Materializes only the references explicitly locked in crossPhaseAuditContext.
 *
 * This intentionally does not include global context, phase packets, support
 * materials, or implementation directives. Each excerpt retains source and
 * selector provenance so an auditor can distinguish quoted evidence from
 * instructions. The map's reference order is preserved and the packet hash is
 * derived from all provenance and content hashes for deterministic replay.
 */
export async function materializeCrossPhaseAuditPacket(
  projectRoot: string,
  config: HarnessConfig,
  projectMap: ProjectMap
): Promise<CrossPhaseAuditPacket> {
  const excerpts = await materializeLockedAuditExcerpts(projectRoot, config, projectMap.crossPhaseAuditContext);
  const provenance = excerpts.map((excerpt) => ({
    sourceId: excerpt.sourceId,
    sourceRole: excerpt.sourceRole,
    path: excerpt.path,
    selector: excerpt.selector,
    contentTreatment: excerpt.contentTreatment,
    sourceSha256: excerpt.sourceSha256,
    excerptSha256: excerpt.excerptSha256
  }));
  return {
    scope: "cross-phase-audit",
    approximateTokens: Math.ceil(excerpts.reduce((total, excerpt) => total + excerpt.content.length, 0) / 4),
    excerpts,
    hash: sha256(JSON.stringify({ scope: "cross-phase-audit", provenance }))
  };
}

/** Materializes only locked authority or implementation-plan excerpts for a final audit. */
export async function materializeLockedAuditExcerpts(
  projectRoot: string,
  config: HarnessConfig,
  references: readonly SourceRef[]
): Promise<PacketExcerpt[]> {
  const sources = new Map(config.projectSpec.sources.map((source) => [source.id, source]));
  const excerpts: PacketExcerpt[] = [];

  for (const ref of references) {
    const source = sources.get(ref.source);
    if (source === undefined) throw new Error(`Cross-phase audit references unknown source: ${ref.source}`);
    if (source.integrity !== "locked") throw new Error(`Cross-phase audit source is not locked: ${source.id}`);
    if (source.role !== "authority" && source.role !== "implementation_plan") {
      throw new Error(`Cross-phase audit source has an invalid role: ${source.id}`);
    }

    const absolute = resolveProjectPath(projectRoot, source.path);
    const extracted = await extractSource(absolute, source.type, ref.selector);
    const contentTreatment: PacketExcerpt["contentTreatment"] = source.role === "authority" ? "authority" : "evidence";
    excerpts.push({
      sourceId: source.id,
      sourceRole: source.role,
      path: source.path,
      selector: extracted.selectorDescription,
      contentTreatment,
      sourceSha256: await sha256File(absolute),
      excerptSha256: sha256(extracted.content),
      content: extracted.content
    });
  }
  return excerpts;
}
