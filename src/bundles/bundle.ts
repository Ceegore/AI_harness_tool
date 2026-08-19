import path from "node:path";
import { mkdtemp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { stringify as stringifyYaml } from "yaml";
import type { HarnessConfig, TrustedSource } from "../config/schema.js";
import { HarnessError } from "../errors.js";
import { sha256 } from "../util/hash.js";
import { assertRealPathWithin, resolveProjectPath, toPortablePath } from "../util/paths.js";

export interface BundleOptions {
  projectRoot: string;
  config: HarnessConfig;
  outputDir: string;
  compilerPrompt: string;
  auditPrompt?: string;
  auditMap?: string;
}

export interface BundleResult {
  outputDir: string;
  manifestPath: string;
  inventoryPath: string;
  files: number;
  bytes: number;
}

interface InventoryFile {
  sourceId: string;
  originalPath: string;
  bundlePath: string | null;
  size: number;
  sha256: string;
  contentAvailability: "full" | "text-included" | "inventory-only" | "excluded-sensitive";
  omittedReason?: string;
}

interface ManifestSource {
  id: string;
  originalPath: string;
  type: TrustedSource["type"];
  role: TrustedSource["role"];
  compilerExposure: TrustedSource["compilerExposure"];
  files: InventoryFile[];
}

const SENSITIVE_NAME = /(^|[.\-_])(env|credentials?|secrets?|tokens?|apikeys?|private[-_]?key|id_rsa|id_dsa|kubeconfig)([.\-_]|$)/i;
const SENSITIVE_EXT = /\.(pem|key|p12|pfx|jks|keystore|asc)$/i;

function fail(code: "BLOCKED" | "CONFIG_INVALID", message: string): never {
  throw new HarnessError(code, "fatal", message);
}

function isSensitive(name: string): boolean {
  const base = path.basename(name);
  return base === ".env" || base.startsWith(".env.") || SENSITIVE_NAME.test(base) || SENSITIVE_EXT.test(base);
}

function bytesForMiB(value: number): number { return value * 1024 * 1024; }

async function listFiles(root: string, projectRoot: string): Promise<string[]> {
  const output: string[] = [];
  async function visit(current: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const candidate = path.join(current, entry.name);
      if (entry.isDirectory()) await visit(candidate);
      else if (entry.isFile()) {
        await assertRealPathWithin(projectRoot, candidate);
        output.push(candidate);
      }
    }
  }
  await visit(root);
  return output.sort((a, b) => toPortablePath(path.relative(root, a)).localeCompare(toPortablePath(path.relative(root, b))));
}

async function sourceFiles(projectRoot: string, source: TrustedSource): Promise<Array<{ absolute: string; relative: string }>> {
  const root = resolveProjectPath(projectRoot, source.path);
  await assertRealPathWithin(projectRoot, root);
  const info = await stat(root);
  if (source.type !== "directory") {
    if (!info.isFile()) fail("CONFIG_INVALID", `Configured source is not a regular file: ${source.path}`);
    return [{ absolute: root, relative: path.basename(root) }];
  }
  const files = await listFiles(root, projectRoot);
  return files.map((absolute) => ({ absolute, relative: toPortablePath(path.relative(root, absolute)) }));
}

function validUtf8(data: Uint8Array): boolean {
  if (data.includes(0)) return false;
  try { new TextDecoder("utf-8", { fatal: true }).decode(data); return true; } catch { return false; }
}

async function inspectFile(source: TrustedSource, file: { absolute: string; relative: string }, maxTextBytes: number): Promise<InventoryFile> {
  const data = await readFile(file.absolute);
  const originalPath = toPortablePath(path.join(source.path, file.relative));
  const entry: InventoryFile = { sourceId: source.id, originalPath, bundlePath: null, size: data.byteLength, sha256: sha256(data), contentAvailability: "inventory-only" };
  if (isSensitive(originalPath)) { entry.contentAvailability = "excluded-sensitive"; entry.omittedReason = "sensitive filename"; return entry; }
  if (source.compilerExposure === "full") entry.contentAvailability = "full";
  else if (source.compilerExposure === "text_and_inventory" && data.byteLength <= maxTextBytes && validUtf8(data)) entry.contentAvailability = "text-included";
  return entry;
}

async function materialize(source: TrustedSource, files: Array<{ absolute: string; relative: string }>, root: string, config: HarnessConfig, projectRoot: string): Promise<InventoryFile[]> {
  const inspected = await Promise.all(files.map((file) => inspectFile(source, file, bytesForMiB(config.projectSpec.compilerBundle.maxTextHelperFileMiB))));
  const sourceIsFull = source.compilerExposure === "full";
  if (inspected.some((entry) => entry.contentAvailability === "excluded-sensitive")) fail("BLOCKED", `Sensitive input found in source ${source.id}; bundle generation is blocked.`);
  if (sourceIsFull && inspected.some((entry) => entry.size > bytesForMiB(config.projectSpec.compilerBundle.maxFullSourceMiB))) fail("BLOCKED", `Full source ${source.id} exceeds maxFullSourceMiB; no content was truncated.`);
  for (let index = 0; index < inspected.length; index += 1) {
    const entry = inspected[index]!;
    if (entry.contentAvailability === "inventory-only") continue;
    const file = files[index]!;
    const bundlePath = toPortablePath(path.join("sources", source.id, file.relative));
    const destination = path.join(root, bundlePath);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, await readFile(file.absolute));
    entry.bundlePath = bundlePath;
  }
  return inspected;
}

function totalBytes(root: string): Promise<number> {
  return listFiles(root, root).then(async (files) => (await Promise.all(files.map(async (file) => (await stat(file)).size))).reduce((a, b) => a + b, 0));
}

export async function createBundle(options: BundleOptions): Promise<BundleResult> {
  const { projectRoot, config, outputDir } = options;
  const absoluteOutput = path.resolve(outputDir);
  const parent = path.dirname(absoluteOutput);
  const name = path.basename(absoluteOutput);
  await mkdir(parent, { recursive: true });
  const existing = await stat(absoluteOutput).then(() => true).catch(() => false);
  if (existing) fail("BLOCKED", `Bundle output already exists: ${absoluteOutput}`);
  const staging = await mkdtemp(path.join(parent, `.${name}.`));
  try {
    await writeFile(path.join(staging, "OPH_PROJECT_COMPILER_PROMPT.md"), options.compilerPrompt, "utf8");
    if (options.auditPrompt !== undefined) await writeFile(path.join(staging, "OPH_PROJECT_COMPILATION_AUDIT_PROMPT.md"), options.auditPrompt, "utf8");
    const sources: ManifestSource[] = [];
    for (const source of [...config.projectSpec.sources].sort((a, b) => a.id.localeCompare(b.id))) {
      const files = await sourceFiles(projectRoot, source);
      const inventory = await materialize(source, files, staging, config, projectRoot);
      sources.push({ id: source.id, originalPath: source.path, type: source.type, role: source.role, compilerExposure: source.compilerExposure, files: inventory });
    }
    const inventory = { schemaVersion: 1, sources };
    await writeFile(path.join(staging, "SOURCE_INVENTORY.yaml"), stringifyYaml(inventory), "utf8");
    if (options.auditPrompt !== undefined) {
      const mapPath = resolveProjectPath(projectRoot, config.projectSpec.manifest);
      const map = options.auditMap ?? await readFile(mapPath, "utf8").catch(() => "");
      await writeFile(path.join(staging, "oph-project.yaml"), map, "utf8");
      if (map.length === 0) await writeFile(path.join(staging, "MAP_PARSE_DIAGNOSTICS.txt"), "Project map was unavailable; the auditor must reconstruct it from trusted sources.\n", "utf8");
    }
    const manifest = { schemaVersion: 1, kind: options.auditPrompt === undefined ? "compiler" : "audit", sources, generatedFiles: (await listFiles(staging, staging)).map((file) => toPortablePath(path.relative(staging, file))).sort() };
    await writeFile(path.join(staging, "COMPILER_BUNDLE_MANIFEST.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const bytes = await totalBytes(staging);
    if (bytes > bytesForMiB(config.projectSpec.compilerBundle.maxTotalMiB)) fail("BLOCKED", `Bundle exceeds maxTotalMiB; no content was truncated.`);
    await rename(staging, absoluteOutput);
    const files = await listFiles(absoluteOutput, absoluteOutput);
    return { outputDir: absoluteOutput, manifestPath: path.join(absoluteOutput, "COMPILER_BUNDLE_MANIFEST.json"), inventoryPath: path.join(absoluteOutput, "SOURCE_INVENTORY.yaml"), files: files.length, bytes };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

export const createCompilerBundle = (options: Omit<BundleOptions, "auditPrompt" | "auditMap">) => createBundle(options);
export const createAuditBundle = (options: BundleOptions & { auditPrompt: string }) => createBundle(options);
