#!/usr/bin/env node
import { access, writeFile } from "node:fs/promises";
import path from "node:path";
import { Command } from "commander";
import { loadHarnessConfig } from "./config/load.js";
import { asHarnessError } from "./errors.js";
import { assertProjectLockFresh, createProjectLock, writeProjectLock } from "./project/lock.js";
import { materializePhasePacket } from "./project/materialize.js";
import { loadAndValidateProjectMap } from "./project/validate.js";

const VERSION = "0.1.0";

function projectOption(command: Command): Command {
  return command.option("--project <path>", "Project root (defaults to the current directory)", process.cwd());
}

async function projectRoot(options: { project: string }): Promise<string> {
  return path.resolve(options.project);
}

async function loadProject(options: { project: string }) {
  const root = await projectRoot(options);
  const config = await loadHarnessConfig(root);
  const map = await loadAndValidateProjectMap(root, config);
  return { root, config, map };
}

const program = new Command();
program.name("oph").description("OpenCode Phase Harness").version(VERSION);

projectOption(program.command("init").description("Create safe OPH project configuration templates")).action(async (options) => {
  const root = await projectRoot(options);
  const configPath = path.join(root, "openharness.yaml");
  try { await access(configPath); throw new Error("openharness.yaml already exists; refusing to overwrite it."); } catch (error) { if (!(error as NodeJS.ErrnoException).code?.includes("ENOENT")) throw error; }
  await writeFile(configPath, initialConfig(), "utf8");
  await writeFile(path.join(root, "SOURCE_INVENTORY.yaml"), "sources: []\n", "utf8");
  console.log("Created openharness.yaml and SOURCE_INVENTORY.yaml. Register reviewed sources, generate oph-project.yaml with the compiler prompt, then run `oph project validate --lock`.");
});

const project = program.command("project").description("Project compilation commands");
projectOption(project.command("validate").description("Structurally validate the project map").option("--lock", "Create or refresh the project lock")).action(async (options) => {
  const { root, config, map } = await loadProject(options);
  if (options.lock) { await writeProjectLock(root, config, await createProjectLock(root, config, map)); console.log("STRUCTURALLY VALID + SOURCE-LOCKED"); }
  else console.log(`STRUCTURALLY VALID: ${map.phases.length} phase(s). This does not prove semantic coverage.`);
});
projectOption(project.command("compiler-prompt").description("Print the project compiler contract")).action(async () => console.log(compilerPrompt()));
projectOption(project.command("audit-prompt").description("Print the independent compilation audit contract")).action(async () => console.log(auditPrompt()));

const phase = program.command("phase").description("Phase inspection commands");
projectOption(phase.command("preview <phaseId>").description("Materialize a phase packet without calling a model")).action(async (phaseId, options) => {
  const { root, config, map } = await loadProject(options);
  await assertProjectLockFresh(root, config, map);
  const packet = await materializePhasePacket(root, config, map, phaseId);
  console.log(JSON.stringify(packet, null, 2));
});
projectOption(phase.command("list").description("List compiled phases")).action(async (options) => {
  const { map } = await loadProject(options);
  for (const item of map.phases) console.log(`${item.order}. ${item.id} — ${item.title}`);
});

projectOption(program.command("validate-config").description("Validate openharness.yaml")).action(async (options) => { await loadProject(options); console.log("Configuration and project map are valid."); });

program.hook("preAction", async () => undefined);
program.parseAsync().catch((error: unknown) => {
  const failure = asHarnessError(error);
  console.error(`[${failure.code}] ${failure.message}`);
  process.exitCode = failure.code === "CONFIG_INVALID" || failure.code === "PROJECT_MAP_INVALID" ? 2 : 3;
});

function initialConfig(): string {
  return `schemaVersion: 1
project:
  name: ReplaceMe
  root: .
  warnOnProtectedBranch: true
projectSpec:
  manifest: oph-project.yaml
  lock: oph-project.lock.json
  allowCompiledDirectives: false
  authorityPolicy: "Describe the reviewed authority hierarchy."
  sources: []
  compilerBundle: { maxFullSourceMiB: 32, maxTextHelperFileMiB: 2, maxTotalMiB: 256, sensitiveFilePolicy: block }
models:
  implement: { providerId: replace-provider, modelId: replace-model }
  repair: { providerId: replace-provider, modelId: replace-model }
  audit: { providerId: replace-provider, modelId: replace-model }
  finalAudit: { providerId: replace-provider, modelId: replace-model }
completionProtocol: { mode: auto, structuredRetryCount: 1, allowSentinelFallback: true }
workflow: { blockingSeverities: [critical, high, medium], maxAuditRoundsPerPhase: 10, maxRepairRoundsPerPhase: 12, maxContinuationsPerSession: 5, maxRecoverySessionsPerStage: 2, maxInfrastructureRetries: 4, maxProtocolRetries: 2, maxConsecutiveNoProgress: 2, continuationBackoffSeconds: [3, 5, 10], infrastructureBackoffSeconds: [15, 30, 60] }
timeouts: { promptHardMinutes: 120, noActivityMinutes: 30, verificationCommandMinutes: 30, serverStartSeconds: 15 }
context: { warnApproxTokens: 100000, hardMaxApproxTokens: null }
verification: { defaultProfiles: [default], finalProfiles: [default], profiles: { default: [{ id: typecheck, name: Typecheck, command: "npm run typecheck", required: true }] } }
git: { createPhaseCommits: true, commitPrefix: "harness:" }
server: { mode: managed, hostname: 127.0.0.1, port: auto }
runtime: { mode: external, dir: null }
permissions: { profile: standard }
opencodeIsolation: { extensionPolicy: builtins_only }
run: { startPhase: null, stopAfterPhase: null, allowPartialRun: false }
acceptedLimitations: []
`;
}

function compilerPrompt(): string { return "# OPH PROJECT COMPILER — CONTRACT V1\n\nCreate only a deterministic `oph-project.yaml` from the reviewed source registry. Do not implement code, invent sources, create commands, or weaken verification. Use exact source-backed selectors and return BLOCKED for unresolved authority or phase-coverage issues."; }
function auditPrompt(): string { return "# OPH PROJECT COMPILATION — INDEPENDENT AUDIT V1\n\nIndependently compare the complete reviewed sources with `oph-project.yaml`. Find missing, duplicate, reordered, unsafe, or invalid mappings. Do not implement code or alter the trusted source registry."; }
