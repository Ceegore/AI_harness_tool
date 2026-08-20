import { z } from "zod";

export const IdSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9._-]{0,127}$/);
const RelativePathSchema = z.string().min(1).refine(
  (value) => !value.includes("\0") && !/^(?:[A-Za-z]:)?[\\/]/.test(value) && !value.split(/[\\/]/).includes(".."),
  "must be a safe project-relative path"
);
const CommandSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  command: z.string().min(1),
  required: z.boolean(),
  cwd: RelativePathSchema.optional(),
  timeoutMinutes: z.number().positive().optional(),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()).optional(),
  availability: z.discriminatedUnion("type", [
    z.object({ type: z.literal("always") }).strict(),
    z.object({ type: z.literal("executable"), executable: z.string().min(1) }).strict(),
    z.object({ type: z.literal("command"), command: z.string().min(1), unavailableExitCodes: z.array(z.number().int()).min(1).refine((codes) => !codes.includes(0), "must not include exit code 0") }).strict()
  ]).optional()
}).strict();
const AcceptedLimitationSchema = z.object({
  id: IdSchema,
  scope: z.union([z.literal("all"), z.array(IdSchema).min(1)]),
  description: z.string().min(1),
  verificationCommands: z.array(IdSchema).min(1),
  effect: z.literal("defer_if_unavailable")
}).strict();
const SourceSchema = z.object({
  id: IdSchema,
  path: RelativePathSchema,
  type: z.enum(["markdown", "file", "directory"]),
  role: z.enum(["authority", "implementation_plan", "support_root", "support_file"]),
  integrity: z.literal("locked"),
  compilerExposure: z.enum(["full", "text_and_inventory", "inventory"])
}).strict().superRefine((source, context) => {
  const allowed = {
    authority: ["markdown", "file"],
    implementation_plan: ["markdown", "file"],
    support_root: ["directory"],
    support_file: ["markdown", "file"]
  } as const;
  if (!allowed[source.role].includes(source.type as never)) {
    context.addIssue({ code: "custom", message: `Source role ${source.role} is incompatible with type ${source.type}.` });
  }
});

const ModelSchema = z.object({ providerId: IdSchema, modelId: z.string().min(1) }).strict();
const ProfileSchema = z.array(CommandSchema).min(1).superRefine((commands, context) => {
  const ids = new Set<string>();
  for (const command of commands) {
    if (ids.has(command.id)) context.addIssue({ code: "custom", message: `Duplicate command ID: ${command.id}` });
    ids.add(command.id);
  }
});

export const HarnessConfigSchema = z.object({
  schemaVersion: z.literal(1),
  project: z.object({ name: z.string().min(1), root: RelativePathSchema, warnOnProtectedBranch: z.boolean().default(true) }).strict(),
  projectSpec: z.object({
    manifest: RelativePathSchema.default("oph-project.yaml"),
    lock: RelativePathSchema.default("oph-project.lock.json"),
    allowCompiledDirectives: z.boolean().default(false),
    authorityPolicy: z.string().min(1),
    sources: z.array(SourceSchema).min(1),
    compilerBundle: z.object({ maxFullSourceMiB: z.number().positive().default(32), maxTextHelperFileMiB: z.number().positive().default(2), maxTotalMiB: z.number().positive().default(256), sensitiveFilePolicy: z.literal("block").default("block") }).strict()
  }).strict(),
  models: z.object({ implement: ModelSchema, repair: ModelSchema, audit: ModelSchema, finalAudit: ModelSchema }).strict(),
  completionProtocol: z.object({ mode: z.enum(["auto", "structured", "sentinel"]).default("auto"), structuredRetryCount: z.number().int().min(0).default(1), allowSentinelFallback: z.boolean().default(true) }).strict(),
  workflow: z.object({
    blockingSeverities: z.array(z.enum(["critical", "high", "medium", "low"])).default(["critical", "high", "medium"]),
    maxAuditRoundsPerPhase: z.number().int().positive().default(10), maxRepairRoundsPerPhase: z.number().int().positive().default(12),
    maxContinuationsPerSession: z.number().int().positive().default(5), maxRecoverySessionsPerStage: z.number().int().positive().default(2),
    maxInfrastructureRetries: z.number().int().positive().default(4), maxProtocolRetries: z.number().int().positive().default(2), maxConsecutiveNoProgress: z.number().int().positive().default(2),
    continuationBackoffSeconds: z.array(z.number().int().nonnegative()).min(1).default([3, 5, 10, 20, 30]), infrastructureBackoffSeconds: z.array(z.number().int().nonnegative()).min(1).default([15, 30, 60, 120])
  }).strict(),
  timeouts: z.object({ promptHardMinutes: z.number().positive().default(120), noActivityMinutes: z.number().positive().default(30), verificationCommandMinutes: z.number().positive().default(30), serverStartSeconds: z.number().positive().default(15) }).strict(),
  context: z.object({ warnApproxTokens: z.number().positive().default(100000), hardMaxApproxTokens: z.number().positive().nullable().default(null) }).strict(),
  verification: z.object({ defaultProfiles: z.array(IdSchema).min(1), finalProfiles: z.array(IdSchema).min(1), profiles: z.record(IdSchema, ProfileSchema) }).strict(),
  git: z.object({ createPhaseCommits: z.literal(true).default(true), commitPrefix: z.string().min(1).default("harness:") }).strict(),
  server: z.object({ mode: z.enum(["managed", "attach"]).default("managed"), hostname: z.literal("127.0.0.1").default("127.0.0.1"), port: z.union([z.literal("auto"), z.number().int().min(1).max(65535)]).default("auto") }).strict(),
  runtime: z.object({ mode: z.literal("external").default("external"), dir: RelativePathSchema.nullable().default(null) }).strict(),
  permissions: z.object({ profile: z.enum(["standard"]).default("standard") }).strict(),
  opencodeIsolation: z.object({ extensionPolicy: z.literal("builtins_only") }).strict(),
  run: z.object({ startPhase: z.string().nullable().default(null), stopAfterPhase: z.string().nullable().default(null), allowPartialRun: z.boolean().default(false) }).strict(),
  acceptedLimitations: z.array(AcceptedLimitationSchema).default([])
}).strict().superRefine((config, context) => {
  const sourceIds = new Set<string>();
  for (const source of config.projectSpec.sources) {
    if (sourceIds.has(source.id)) context.addIssue({ code: "custom", message: `Duplicate source ID: ${source.id}` });
    sourceIds.add(source.id);
  }
  const profiles = new Set(Object.keys(config.verification.profiles));
  for (const profile of [...config.verification.defaultProfiles, ...config.verification.finalProfiles]) {
    if (!profiles.has(profile)) context.addIssue({ code: "custom", message: `Unknown verification profile: ${profile}` });
  }
  const defaults = config.verification.defaultProfiles.flatMap((id) => config.verification.profiles[id] ?? []);
  if (!defaults.some((command) => command.required)) context.addIssue({ code: "custom", message: "At least one default verification command must be required." });
  const commandIds = Object.values(config.verification.profiles).flat().map((command) => command.id);
  const commands = new Set(commandIds);
  if (commands.size !== commandIds.length) context.addIssue({ code: "custom", message: "Verification command IDs must be unique across profiles." });
  const limitationIds = new Set<string>();
  for (const limitation of config.acceptedLimitations) {
    if (limitationIds.has(limitation.id)) context.addIssue({ code: "custom", message: `Duplicate accepted limitation ID: ${limitation.id}` });
    limitationIds.add(limitation.id);
    for (const commandId of limitation.verificationCommands) if (!commands.has(commandId)) context.addIssue({ code: "custom", message: `Accepted limitation references unknown command ID: ${commandId}` });
  }
});

export type HarnessConfig = z.output<typeof HarnessConfigSchema>;
export type TrustedSource = HarnessConfig["projectSpec"]["sources"][number];
