import { stat } from "node:fs/promises";
import path from "node:path";
import { type HarnessConfig, type TrustedSource } from "../config/schema.js";
import { HarnessError } from "../errors.js";
import { assertRealPathWithin, resolveProjectPath } from "../util/paths.js";
import { readSafeYaml } from "../config/safe-yaml.js";
import { type ProjectMap, ProjectMapSchema, type SourceRef } from "./schema.js";
import { extractSource } from "./selectors.js";

export async function loadAndValidateProjectMap(projectRoot: string, config: HarnessConfig): Promise<ProjectMap> {
  const manifestPath = resolveProjectPath(projectRoot, config.projectSpec.manifest);
  const parsed = ProjectMapSchema.safeParse(await readSafeYaml(manifestPath));
  if (!parsed.success) throw invalid(parsed.error.issues.map((issue) => issue.message).join("; "));
  const projectMap = parsed.data;
  validateStructure(projectMap, config);
  await validateReferences(projectRoot, projectMap, config);
  return projectMap;
}

function validateStructure(projectMap: ProjectMap, config: HarnessConfig): void {
  const { compilation, phases } = projectMap;
  if (compilation.status === "READY") {
    if (compilation.declaredPhaseCount < 1 || compilation.declaredPhaseCount !== phases.length || compilation.unresolvedGlobalIssues.length > 0) throw invalid("READY maps require a complete, resolved phase list.");
    const ids = new Set<string>();
    for (const [index, phase] of phases.entries()) {
      if (phase.order !== index + 1 || ids.has(phase.id) || phase.unresolved.length > 0) throw invalid("READY phase IDs must be unique, ordered 1..N, and resolved.");
      ids.add(phase.id);
    }
    for (const phase of phases) for (const dependency of phase.dependsOn) if (!ids.has(dependency)) throw invalid(`Phase ${phase.id} depends on an unknown phase.`);
  } else if (compilation.unresolvedGlobalIssues.length === 0) throw invalid("BLOCKED maps must include an unresolved global issue.");
  const profiles = new Set(Object.keys(config.verification.profiles));
  for (const phase of phases) for (const id of phase.additionalVerificationProfiles) if (!profiles.has(id)) throw invalid(`Phase ${phase.id} references unknown verification profile ${id}.`);
  const phaseIds = new Set(phases.map((phase) => phase.id));
  for (const limitation of config.acceptedLimitations) {
    if (limitation.scope === "all") continue;
    for (const phaseId of limitation.scope) if (!phaseIds.has(phaseId)) throw invalid(`Accepted limitation ${limitation.id} references unknown phase: ${phaseId}`);
  }
}

async function validateReferences(projectRoot: string, projectMap: ProjectMap, config: HarnessConfig): Promise<void> {
  const sources = new Map(config.projectSpec.sources.map((source) => [source.id, source]));
  const validateRef = async (ref: SourceRef, allowed: readonly TrustedSource["role"][]): Promise<void> => {
    const source = sources.get(ref.source);
    if (source === undefined || !allowed.includes(source.role)) throw invalid(`Source ${ref.source} has an invalid role for this reference.`);
    const sourcePath = resolveProjectPath(projectRoot, source.path);
    await assertRealPathWithin(projectRoot, sourcePath);
    await extractSource(sourcePath, source.type, ref.selector);
  };
  for (const ref of [...projectMap.globalContext, ...projectMap.crossPhaseAuditContext]) await validateRef(ref, ["authority", "implementation_plan"]);
  for (const phase of projectMap.phases) {
    await validateRef(phase.phaseDefinition, ["implementation_plan"]);
    if (phase.implementationDirective.origin === "source") await validateRef(phase.implementationDirective, ["implementation_plan"]);
    else {
      if (!config.projectSpec.allowCompiledDirectives) throw invalid("Compiled implementation directives are not allowed by configuration.");
      for (const ref of phase.implementationDirective.compiledFrom) await validateRef(ref, ["authority", "implementation_plan"]);
    }
    for (const ref of phase.authorityContext) await validateRef(ref, ["authority"]);
    for (const ref of phase.acceptanceContext) await validateRef(ref, ["authority", "implementation_plan"]);
    for (const material of phase.supportMaterials) {
      const source = sources.get(material.source);
      const role = material.mode === "source_file" ? "support_file" : "support_root";
      if (source === undefined || source.role !== role) throw invalid(`Support material source ${material.source} has an invalid role.`);
      const root = resolveProjectPath(projectRoot, source.path);
      if (material.mode === "source_file") continue;
      if (path.isAbsolute(material.path) || material.path.split(/[\\/]/).includes("..")) throw invalid("Support material escapes its trusted root.");
      const target = path.join(root, material.path);
      if (material.mode === "exact") {
        await assertRealPathWithin(root, target);
        if (!(await stat(target)).isFile()) throw invalid(`Support material is not a file: ${material.path}`);
      }
    }
  }
}

function invalid(message: string): HarnessError {
  return new HarnessError("PROJECT_MAP_INVALID", "fatal", message);
}
