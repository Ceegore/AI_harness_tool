import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import writeFileAtomic from "write-file-atomic";
import { type HarnessConfig } from "../config/schema.js";
import { HarnessError } from "../errors.js";
import { sha256File } from "../util/hash.js";
import { resolveProjectPath } from "../util/paths.js";

export interface RunManifest {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly projectRoot: string;
  readonly createdAt: string;
  readonly configSha256: string;
  readonly projectMapSha256: string;
  readonly projectLockSha256: string;
}

/** Captures only non-sensitive immutable input fingerprints for a single run. */
export async function createRunManifest(projectRoot: string, config: HarnessConfig, runId: string): Promise<RunManifest> {
  return {
    schemaVersion: 1, runId, projectRoot: path.resolve(projectRoot), createdAt: new Date().toISOString(),
    configSha256: await sha256File(path.join(projectRoot, "openharness.yaml")),
    projectMapSha256: await sha256File(resolveProjectPath(projectRoot, config.projectSpec.manifest)),
    projectLockSha256: await sha256File(resolveProjectPath(projectRoot, config.projectSpec.lock))
  };
}

export async function writeRunManifest(directory: string, manifest: RunManifest): Promise<void> {
  await mkdir(directory, { recursive: true });
  await writeFileAtomic(path.join(directory, "run-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8" });
}

/** Fails closed if a resumed run no longer has the exact locked input snapshot. */
export async function assertRunManifestFresh(directory: string, projectRoot: string, config: HarnessConfig, runId: string): Promise<void> {
  const persisted = await readRunManifest(directory);
  const current = await createRunManifest(projectRoot, config, runId);
  if (persisted.runId !== current.runId || persisted.projectRoot !== current.projectRoot || persisted.configSha256 !== current.configSha256 || persisted.projectMapSha256 !== current.projectMapSha256 || persisted.projectLockSha256 !== current.projectLockSha256) {
    throw new HarnessError("PROJECT_SPEC_STALE", "fatal", "HARNESS_CONFIG_MUTATED: run inputs no longer match the persisted snapshot.");
  }
}

async function readRunManifest(directory: string): Promise<RunManifest> {
  try {
    const value: unknown = JSON.parse(await readFile(path.join(directory, "run-manifest.json"), "utf8"));
    if (!isRunManifest(value)) throw new Error("invalid run manifest");
    return value;
  } catch (error) {
    throw new HarnessError("PROJECT_SPEC_STALE", "fatal", "Run manifest is missing or invalid; refusing resume.", error);
  }
}

function isRunManifest(value: unknown): value is RunManifest {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Partial<RunManifest>;
  return record.schemaVersion === 1 && typeof record.runId === "string" && typeof record.projectRoot === "string" && typeof record.createdAt === "string" && [record.configSha256, record.projectMapSha256, record.projectLockSha256].every((hash) => typeof hash === "string" && /^[a-f0-9]{64}$/u.test(hash));
}
