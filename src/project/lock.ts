import { readFile } from "node:fs/promises";
import path from "node:path";
import fg from "fast-glob";
import writeFileAtomic from "write-file-atomic";
import { type HarnessConfig } from "../config/schema.js";
import { HarnessError } from "../errors.js";
import { sha256, sha256File, normalizeTextForHash } from "../util/hash.js";
import { resolveProjectPath, toPortablePath } from "../util/paths.js";
import { type ProjectMap } from "./schema.js";

export interface ProjectLock {
  schemaVersion: 1;
  textHashPolicy: "text-lf-v1";
  createdAt: string;
  configSha256: string;
  manifestSha256: string;
  sources: Array<{ id: string; path: string; sha256: string }>;
  supportMaterials: Array<{ source: string; path: string; sha256: string }>;
  instructionFiles: Array<{ path: string; sha256: string }>;
}

export async function createProjectLock(projectRoot: string, config: HarnessConfig, projectMap: ProjectMap): Promise<ProjectLock> {
  const sourceHashes = await Promise.all(config.projectSpec.sources.map(async (source) => ({
    id: source.id, path: source.path, sha256: await hashPortableFile(resolveProjectPath(projectRoot, source.path), source.type !== "directory")
  })));
  const supportMaterials = await freezeSupportMaterials(projectRoot, config, projectMap);
  const instructionFiles = await freezeProjectInstructions(projectRoot);
  return {
    schemaVersion: 1, textHashPolicy: "text-lf-v1", createdAt: new Date().toISOString(),
    configSha256: await hashPortableFile(path.join(projectRoot, "openharness.yaml"), true),
    manifestSha256: await hashPortableFile(resolveProjectPath(projectRoot, config.projectSpec.manifest), true),
    sources: sourceHashes, supportMaterials, instructionFiles
  };
}

export async function writeProjectLock(projectRoot: string, config: HarnessConfig, lock: ProjectLock): Promise<void> {
  const target = resolveProjectPath(projectRoot, config.projectSpec.lock);
  await writeFileAtomic(target, `${JSON.stringify(lock, null, 2)}\n`, { encoding: "utf8" });
}

export async function readProjectLock(projectRoot: string, config: HarnessConfig): Promise<ProjectLock> {
  const target = resolveProjectPath(projectRoot, config.projectSpec.lock);
  try {
    const raw: unknown = JSON.parse(await readFile(target, "utf8"));
    if (!isProjectLock(raw)) throw new Error("invalid lock schema");
    return raw;
  } catch (error) {
    throw new HarnessError("PROJECT_SPEC_STALE", "fatal", "Project lock is missing or invalid. Run `oph project validate --lock`.", error);
  }
}

export async function assertProjectLockFresh(projectRoot: string, config: HarnessConfig, projectMap: ProjectMap): Promise<void> {
  const existing = await readProjectLock(projectRoot, config);
  const current = await createProjectLock(projectRoot, config, projectMap);
  if (JSON.stringify(comparable(existing)) !== JSON.stringify(comparable(current))) {
    throw new HarnessError("PROJECT_SPEC_STALE", "fatal", "One or more planning or authority inputs changed. Regenerate or independently audit oph-project.yaml, then validate and lock again.");
  }
}

async function freezeSupportMaterials(projectRoot: string, config: HarnessConfig, projectMap: ProjectMap): Promise<ProjectLock["supportMaterials"]> {
  const sources = new Map(config.projectSpec.sources.map((source) => [source.id, source]));
  const frozen = new Map<string, ProjectLock["supportMaterials"][number]>();
  for (const phase of projectMap.phases) for (const material of phase.supportMaterials) {
    const source = sources.get(material.source)!;
    if (material.mode === "source_file") {
      const absolute = resolveProjectPath(projectRoot, source.path);
      frozen.set(`${source.id}:${source.path}`, { source: source.id, path: source.path, sha256: await sha256File(absolute) });
      continue;
    }
    const root = resolveProjectPath(projectRoot, source.path);
    const matches = material.mode === "exact" ? [material.path] : await fg(material.path, { cwd: root, onlyFiles: true, dot: true, followSymbolicLinks: false });
    if (matches.length === 0) throw new HarnessError("PROJECT_MAP_INVALID", "fatal", `Support material matched no files: ${material.path}`);
    for (const match of matches.sort()) {
      const absolute = path.join(root, match);
      const portable = toPortablePath(path.join(source.path, match));
      frozen.set(`${source.id}:${portable}`, { source: source.id, path: portable, sha256: await sha256File(absolute) });
    }
  }
  return [...frozen.values()].sort((a, b) => `${a.source}:${a.path}`.localeCompare(`${b.source}:${b.path}`));
}

async function hashPortableFile(filePath: string, normalizeText: boolean): Promise<string> {
  if (!normalizeText) return sha256File(filePath);
  return sha256(normalizeTextForHash(await readFile(filePath, "utf8")));
}

function comparable(lock: ProjectLock): Omit<ProjectLock, "createdAt"> {
  return { schemaVersion: lock.schemaVersion, textHashPolicy: lock.textHashPolicy, configSha256: lock.configSha256, manifestSha256: lock.manifestSha256, sources: lock.sources, supportMaterials: lock.supportMaterials, instructionFiles: lock.instructionFiles };
}

function isProjectLock(value: unknown): value is ProjectLock {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Partial<ProjectLock>;
  return item.schemaVersion === 1 && item.textHashPolicy === "text-lf-v1" && Array.isArray(item.sources) && Array.isArray(item.supportMaterials) && Array.isArray(item.instructionFiles);
}

async function freezeProjectInstructions(projectRoot: string): Promise<ProjectLock["instructionFiles"]> {
  const files = await fg("**/AGENTS.md", { cwd: projectRoot, onlyFiles: true, dot: true, caseSensitiveMatch: false, ignore: ["**/.git/**", "**/node_modules/**"], followSymbolicLinks: false });
  return Promise.all(files.sort().map(async (file) => ({ path: toPortablePath(file), sha256: await hashPortableFile(path.join(projectRoot, file), true) })));
}
