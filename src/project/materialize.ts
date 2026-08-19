import path from "node:path";
import fg from "fast-glob";
import { type HarnessConfig, type TrustedSource } from "../config/schema.js";
import { sha256, sha256File } from "../util/hash.js";
import { resolveProjectPath, toPortablePath } from "../util/paths.js";
import { extractSource } from "./selectors.js";
import { type ProjectMap, type ProjectPhase, type SourceRef } from "./schema.js";

export interface PhasePacket { phase: Pick<ProjectPhase, "id" | "title" | "order" | "dependsOn">; approximateTokens: number; excerpts: PacketExcerpt[]; supportMaterials: string[]; verificationProfiles: string[]; hash: string }
export interface PacketExcerpt { sourceId: string; sourceRole: TrustedSource["role"]; path: string; selector: string; contentTreatment: "directive" | "authority" | "acceptance" | "support" | "evidence"; sourceSha256: string; excerptSha256: string; content: string }

export async function materializePhasePacket(projectRoot: string, config: HarnessConfig, projectMap: ProjectMap, phaseId: string, auditMode = false): Promise<PhasePacket> {
  const phase = projectMap.phases.find((item) => item.id === phaseId);
  if (!phase) throw new Error(`Unknown phase: ${phaseId}`);
  const sources = new Map(config.projectSpec.sources.map((source) => [source.id, source]));
  const excerpts: PacketExcerpt[] = [];
  const add = async (ref: SourceRef, treatment: PacketExcerpt["contentTreatment"]): Promise<void> => {
    const source = sources.get(ref.source)!;
    const absolute = resolveProjectPath(projectRoot, source.path);
    const extracted = await extractSource(absolute, source.type, ref.selector);
    excerpts.push({ sourceId: source.id, sourceRole: source.role, path: source.path, selector: extracted.selectorDescription, contentTreatment: treatment, sourceSha256: await sha256File(absolute), excerptSha256: sha256(extracted.content), content: extracted.content });
  };
  for (const ref of projectMap.globalContext) await add(ref, "authority");
  await add(phase.phaseDefinition, "evidence");
  if (phase.implementationDirective.origin === "source") await add(phase.implementationDirective, auditMode ? "evidence" : "directive");
  for (const ref of phase.authorityContext) await add(ref, "authority");
  for (const ref of phase.acceptanceContext) await add(ref, "acceptance");
  const supportMaterials = await listSupportMaterials(projectRoot, config, phase);
  const verificationProfiles = [...new Set([...config.verification.defaultProfiles, ...phase.additionalVerificationProfiles])];
  const hash = sha256(JSON.stringify({ phase: phase.id, excerpts: excerpts.map((item) => item.excerptSha256), supportMaterials, verificationProfiles }));
  return { phase: { id: phase.id, title: phase.title, order: phase.order, dependsOn: phase.dependsOn }, approximateTokens: Math.ceil(excerpts.reduce((total, item) => total + item.content.length, 0) / 4), excerpts, supportMaterials, verificationProfiles, hash };
}

async function listSupportMaterials(projectRoot: string, config: HarnessConfig, phase: ProjectPhase): Promise<string[]> {
  const sources = new Map(config.projectSpec.sources.map((source) => [source.id, source]));
  const results = new Set<string>();
  for (const material of phase.supportMaterials) {
    const source = sources.get(material.source)!;
    if (material.mode === "source_file") { results.add(source.path); continue; }
    const root = resolveProjectPath(projectRoot, source.path);
    const files = material.mode === "exact" ? [material.path] : await fg(material.path, { cwd: root, onlyFiles: true, dot: true, followSymbolicLinks: false });
    for (const file of files) results.add(toPortablePath(path.join(source.path, file)));
  }
  return [...results].sort();
}
