import { realpath } from "node:fs/promises";
import path from "node:path";
import { HarnessError } from "../errors.js";

export function resolveProjectPath(projectRoot: string, candidate: string): string {
  if (path.isAbsolute(candidate)) {
    throw new HarnessError("CONFIG_INVALID", "fatal", "Configured paths must be project-relative.");
  }
  const resolved = path.resolve(projectRoot, candidate);
  if (!isPathWithin(projectRoot, resolved)) {
    throw new HarnessError("CONFIG_INVALID", "fatal", `Path escapes the project root: ${candidate}`);
  }
  return resolved;
}

export function isPathWithin(parent: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

export async function assertRealPathWithin(root: string, candidate: string): Promise<string> {
  const [realRoot, realCandidate] = await Promise.all([realpath(root), realpath(candidate)]);
  if (!isPathWithin(realRoot, realCandidate)) {
    throw new HarnessError("CONFIG_INVALID", "fatal", `Resolved path escapes the project root: ${candidate}`);
  }
  return realCandidate;
}

export function toPortablePath(value: string): string {
  return value.split(path.sep).join("/");
}
