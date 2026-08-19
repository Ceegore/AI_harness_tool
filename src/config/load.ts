import path from "node:path";
import { HarnessError } from "../errors.js";
import { resolveProjectPath } from "../util/paths.js";
import { readSafeYaml } from "./safe-yaml.js";
import { HarnessConfigSchema, type HarnessConfig } from "./schema.js";

export async function loadHarnessConfig(projectRoot: string): Promise<HarnessConfig> {
  const raw = await readSafeYaml(path.join(projectRoot, "openharness.yaml"));
  const parsed = HarnessConfigSchema.safeParse(raw);
  if (!parsed.success) throw new HarnessError("CONFIG_INVALID", "fatal", parsed.error.issues.map((issue) => issue.message).join("; "));
  for (const source of parsed.data.projectSpec.sources) resolveProjectPath(projectRoot, source.path);
  return parsed.data;
}
