import { mkdir } from "node:fs/promises";
import path from "node:path";
import { type HarnessConfig } from "../config/schema.js";
import { HarnessError } from "../errors.js";
import { isPathWithin } from "../util/paths.js";

export async function runtimeRoot(projectRoot: string, config: HarnessConfig): Promise<string> {
  const target = config.runtime.dir === null
    ? path.join(path.dirname(projectRoot), ".oph-runtime", path.basename(projectRoot))
    : path.resolve(projectRoot, config.runtime.dir);
  if (isPathWithin(projectRoot, target)) throw new HarnessError("CONFIG_INVALID", "fatal", "Runtime storage must be outside the project worktree.");
  await mkdir(target, { recursive: true });
  return target;
}

export function runDirectory(root: string, runId: string): string { return path.join(root, "runs", runId); }
