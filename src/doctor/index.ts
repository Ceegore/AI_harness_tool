import { access } from "node:fs/promises";
import path from "node:path";
import { loadHarnessConfig } from "../config/load.js";
import { assertProjectLockFresh } from "../project/lock.js";
import { materializePhasePacket } from "../project/materialize.js";
import { loadAndValidateProjectMap } from "../project/validate.js";
import { discoverRepository } from "../git/git.js";
import { isPathWithin } from "../util/paths.js";

export interface DoctorCheck {
  name: string;
  passed: boolean;
  message: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  passed: boolean;
}

/** Run all local diagnostics without starting OpenCode or modifying project files. */
export async function runDoctor(projectRoot: string): Promise<DoctorReport> {
  const root = path.resolve(projectRoot);
  const checks: DoctorCheck[] = [];
  checks.push(checkNodeVersion());
  checks.push(await checkGitRepository(root));

  let config: Awaited<ReturnType<typeof loadHarnessConfig>> | undefined;
  let projectMap: Awaited<ReturnType<typeof loadAndValidateProjectMap>> | undefined;
  try {
    config = await loadHarnessConfig(root);
    checks.push(pass("configuration", "openharness.yaml is valid"));
  } catch (error) {
    checks.push(fail("configuration", message(error)));
  }

  if (config !== undefined) {
    try {
      projectMap = await loadAndValidateProjectMap(root, config);
      checks.push(pass("project map", `${projectMap.phases.length} phase(s) are structurally valid`));
    } catch (error) {
      checks.push(fail("project map", message(error)));
    }
    checks.push(await checkRuntimePath(root, config));
  } else {
    checks.push(fail("project map", "skipped because configuration is invalid"));
    checks.push(fail("runtime path", "skipped because configuration is invalid"));
  }

  if (config !== undefined && projectMap !== undefined) {
    try {
      await assertProjectLockFresh(root, config, projectMap);
      checks.push(pass("project lock", "lock exists and matches current inputs"));
    } catch (error) {
      checks.push(fail("project lock", message(error)));
    }
    try {
      for (const phase of projectMap.phases) await materializePhasePacket(root, config, projectMap, phase.id);
      checks.push(pass("phase materialization", `${projectMap.phases.length} phase packet(s) materialize successfully`));
    } catch (error) {
      checks.push(fail("phase materialization", message(error)));
    }
  } else {
    checks.push(fail("project lock", "skipped because configuration or project map is invalid"));
    checks.push(fail("phase materialization", "skipped because configuration or project map is invalid"));
  }

  return { checks, passed: checks.every((check) => check.passed) };
}

function checkNodeVersion(): DoctorCheck {
  const major = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  return major >= 22
    ? pass("Node.js", `Node ${process.versions.node} (requires >= 22)`)
    : fail("Node.js", `Node ${process.versions.node} is too old (requires >= 22)`);
}

async function checkGitRepository(root: string): Promise<DoctorCheck> {
  try {
    const repository = await discoverRepository(root);
    return pass("Git repository", `repository found at ${repository.root}`);
  } catch (error) {
    return fail("Git repository", message(error));
  }
}

async function checkRuntimePath(root: string, config: Awaited<ReturnType<typeof loadHarnessConfig>>): Promise<DoctorCheck> {
  const runtimePath = config.runtime.dir === null
    ? path.join(path.dirname(root), ".oph-runtime", path.basename(root))
    : path.resolve(root, config.runtime.dir);
  if (isPathWithin(root, runtimePath)) return fail("runtime path", `runtime path is inside the project: ${runtimePath}`);
  try {
    await access(path.dirname(runtimePath));
    return pass("runtime path", `external runtime path is available: ${runtimePath}`);
  } catch {
    return fail("runtime path", `external runtime parent is not accessible: ${path.dirname(runtimePath)}`);
  }
}

function pass(name: string, message: string): DoctorCheck { return { name, passed: true, message }; }
function fail(name: string, message: string): DoctorCheck { return { name, passed: false, message }; }
function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
