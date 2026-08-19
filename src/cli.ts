#!/usr/bin/env node
import { access, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Command } from "commander";
import { loadHarnessConfig } from "./config/load.js";
import { asHarnessError } from "./errors.js";
import { assertProjectLockFresh, createProjectLock, writeProjectLock } from "./project/lock.js";
import { materializePhasePacket } from "./project/materialize.js";
import { loadAndValidateProjectMap } from "./project/validate.js";
import { latestRun, readReport, reportHumanRequiredJson, reportHumanRequiredMarkdown, reportJson, reportMarkdown, reportSummaryJson, reportSummaryMarkdown, requestRuntimeControl, resetRuntime, writeReport } from "./runtime/control.js";
import { runDoctor } from "./doctor/index.js";
import { createAuditBundle, createCompilerBundle } from "./bundles/index.js";
import { resolveProjectPath } from "./util/paths.js";
import { resumeProject, runProject } from "./workflow/run.js";
import { discoverResumableRuns, transitionRuntimeState } from "./runtime/resume.js";
import type { RuntimeRun } from "./runtime/control.js";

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
projectOption(project.command("compiler-prompt").description("Print the project compiler contract")).action(async () => console.log(await template("OPH_PROJECT_COMPILER_PROMPT.md")));
projectOption(project.command("audit-prompt").description("Print the independent compilation audit contract")).action(async () => console.log(await template("OPH_PROJECT_COMPILATION_AUDIT_PROMPT.md")));
projectOption(project.command("compiler-bundle").description("Create a local compiler input bundle from trusted configured sources").requiredOption("--out <dir>", "Output directory (must not already exist)")).action(async (options) => {
  const { root, config } = await loadConfigOnly(options);
  const result = await createCompilerBundle({
    projectRoot: root,
    config,
    outputDir: path.resolve(options.out),
    compilerPrompt: await template("OPH_PROJECT_COMPILER_PROMPT.md")
  });
  console.log(`Created compiler bundle at ${result.outputDir} (${result.files} files, ${result.bytes} bytes).`);
});
projectOption(project.command("audit-bundle").description("Create a local independent audit input bundle from trusted configured sources").requiredOption("--out <dir>", "Output directory (must not already exist)")).action(async (options) => {
  const { root, config } = await loadConfigOnly(options);
  const mapPath = resolveProjectPath(root, config.projectSpec.manifest);
  const auditMap = await readFile(mapPath, "utf8").catch(() => undefined);
  const result = await createAuditBundle({
    projectRoot: root,
    config,
    outputDir: path.resolve(options.out),
    compilerPrompt: await template("OPH_PROJECT_COMPILER_PROMPT.md"),
    auditPrompt: await template("OPH_PROJECT_COMPILATION_AUDIT_PROMPT.md"),
    ...(auditMap === undefined ? {} : { auditMap })
  });
  console.log(`Created audit bundle at ${result.outputDir} (${result.files} files, ${result.bytes} bytes).`);
});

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

const status = projectOption(program.command("status").description("Show the persisted runtime state")).option("--format <format>", "Output format", "text");
status.action(async (options) => {
  const { root, config } = await loadConfigOnly(options);
  const run = await latestRun(root, config);
  if (options.format === "json") console.log(JSON.stringify(run.state, null, 2)); else console.log(statusText(run.state));
});

for (const control of ["pause", "stop"] as const) {
  const command = projectOption(program.command(control).description(`Request a ${control} from the active runtime`)).option("--run <runId>", "Target a specific run");
  command.action(async (options) => {
    const { root, config } = await loadConfigOnly(options);
    const run = await requestRuntimeControl(root, config, control, options.run);
    console.log(`${control.toUpperCase()} requested for run ${run.state.runId}.`);
  });
}

const resume = projectOption(program.command("resume").description("Resume one paused persisted run"))
  .option("--run <runId>", "Target a specific run")
  .option("--list", "List resumable runs without changing runtime state");
resume.action(async (options) => {
  const { root, config, map } = await loadProject(options);
  const runs = await discoverResumableRuns(root, config);
  if (options.list) {
    if (runs.length === 0) { console.log("No resumable runs found."); return; }
    for (const run of runs) console.log(`${run.state.runId} ${run.state.status} ${run.state.updatedAt}`);
    return;
  }

  const selected = options.run
    ? await latestRun(root, config, options.run)
    : selectPausedRun(runs);
  if (selected.state.status !== "PAUSED") {
    throw new Error(`Cannot resume run '${selected.state.runId}': it is ${selected.state.status.toLowerCase()}, not paused.`);
  }
  const state = await transitionRuntimeState(selected, "resume");
  console.log(`Run ${state.runId} resumed (PAUSED -> RUNNING).`);
  const completed = await resumeProject(root, config, map, state.runId);
  console.log(`Run ${completed.runId} recovery finished with ${completed.status}.`);
});

const report = projectOption(program.command("report").description("Render a read-only persisted runtime report"))
  .option("--run <runId>", "Target a specific run").option("--format <format>", "markdown or json", "markdown")
  .option("--view <view>", "runtime, summary, or human-required", "runtime").option("--out <path>", "Write report to a file");
report.action(async (options) => {
  const { root, config } = await loadConfigOnly(options);
  const output = await readReport(await latestRun(root, config, options.run));
  if (options.format !== "json" && options.format !== "markdown") throw new Error("Report format must be markdown or json.");
  if (!["runtime", "summary", "human-required"].includes(options.view)) throw new Error("Report view must be runtime, summary, or human-required.");
  const rendered = options.view === "summary"
    ? (options.format === "json" ? reportSummaryJson(output) : reportSummaryMarkdown(output))
    : options.view === "human-required"
      ? (options.format === "json" ? reportHumanRequiredJson(output) : reportHumanRequiredMarkdown(output))
      : (options.format === "json" ? reportJson(output) : reportMarkdown(output));
  if (options.out) await writeReport(rendered, path.resolve(options.out)); else process.stdout.write(rendered);
});

const reset = projectOption(program.command("reset-runtime").description("Delete external runtime metadata (never changes Git)")).option("--yes", "Confirm runtime deletion");
reset.action(async (options) => {
  if (!options.yes) throw new Error("Refusing to reset runtime without explicit --yes.");
  const { root, config } = await loadConfigOnly(options);
  const removed = await resetRuntime(root, config);
  console.log(`Removed runtime metadata at ${removed}. Current source changes were not reverted.`);
});

projectOption(program.command("doctor").description("Run read-only local readiness diagnostics")).action(async (options) => {
  const report = await runDoctor(await projectRoot(options));
  for (const check of report.checks) console.log(`${check.passed ? "PASS" : "FAIL"} ${check.name}: ${check.message}`);
  if (!report.passed) throw new Error("Doctor found one or more failures.");
});

projectOption(program.command("run").description("Run the locked phase workflow")).action(async (options) => {
  const { root, config, map } = await loadProject(options);
  const state = await runProject(root, config, map);
  console.log(`Run ${state.runId} finished with ${state.status}.`);
});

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

async function loadConfigOnly(options: { project: string }) {
  const root = await projectRoot(options);
  return { root, config: await loadHarnessConfig(root) };
}

function statusText(state: import("./runtime/types.js").RunState): string {
  return [`Project: ${state.projectRoot}`, `Run: ${state.runId}`, `State: ${state.status}`, `Phase: ${state.phaseId ?? "none"}`,
    `Stage: ${state.stage ?? "none"}`, `Updated: ${state.updatedAt}`, `Paused: ${state.paused}`, `Stop requested: ${state.stopRequested}`,
    `Last error: ${state.latestError ? `${state.latestError.code}: ${state.latestError.message}` : "none"}`].join("\n");
}

function selectPausedRun(runs: RuntimeRun[]): RuntimeRun {
  const paused = runs.filter((run) => run.state.status === "PAUSED");
  if (paused.length === 1) return paused[0]!;
  if (paused.length > 1) {
    throw new Error(`Multiple paused runs found (${paused.map((run) => run.state.runId).join(", ")}); specify --run <runId>.`);
  }
  if (runs.length > 0) throw new Error("No paused run found; resumable runs are currently running.");
  throw new Error("No resumable run found.");
}

async function template(name: string): Promise<string> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(here, "../templates", name), path.resolve(here, "../../templates", name)];
  for (const candidate of candidates) {
    try { return await readFile(candidate, "utf8"); } catch { /* Try the next packaging location. */ }
  }
  throw new Error(`Could not locate template: ${name}`);
}
