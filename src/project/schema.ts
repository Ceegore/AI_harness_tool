import { z } from "zod";
import { IdSchema } from "../config/schema.js";

const PhaseIdSchema = z.string().min(1).max(128).refine(
  (value) => !value.includes("\\") && !value.includes("/") && ![...value].some((character) => character === "\0" || character.codePointAt(0)! < 32),
  "phase ID must not be a path or contain control characters"
);
export const SelectorSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("whole_file") }).strict(),
  z.object({ type: z.literal("heading"), headingPath: z.array(z.string().min(1)).min(1) }).strict(),
  z.object({ type: z.literal("anchor_range"), start: z.string().min(1), end: z.string().min(1), includeStart: z.boolean().default(true), includeEnd: z.boolean().default(true) }).strict()
]);
export const SourceRefSchema = z.object({ source: IdSchema, selector: SelectorSchema }).strict();
const SourceDirectiveSchema = z.object({ origin: z.literal("source"), source: IdSchema, selector: SelectorSchema }).strict();
const CompiledDirectiveSchema = z.object({ origin: z.literal("compiled"), inline: z.string().min(1), compiledFrom: z.array(SourceRefSchema).min(1) }).strict();
const SupportMaterialSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("source_file"), source: IdSchema }).strict(),
  z.object({ mode: z.literal("exact"), source: IdSchema, path: z.string().min(1) }).strict(),
  z.object({ mode: z.literal("glob"), source: IdSchema, path: z.string().min(1) }).strict()
]);
const PhaseSchema = z.object({
  id: PhaseIdSchema,
  title: z.string().min(1),
  order: z.number().int().positive(),
  dependsOn: z.array(PhaseIdSchema),
  phaseDefinition: SourceRefSchema,
  implementationDirective: z.union([SourceDirectiveSchema, CompiledDirectiveSchema]),
  authorityContext: z.array(SourceRefSchema),
  acceptanceContext: z.array(SourceRefSchema).min(1),
  supportMaterials: z.array(SupportMaterialSchema),
  additionalVerificationProfiles: z.array(IdSchema),
  unresolved: z.array(z.string()),
  compilerEvidence: z.object({ planPhaseIdentity: z.string().min(1), notes: z.array(z.string()) }).strict()
}).strict();

export const ProjectMapSchema = z.object({
  schemaVersion: z.literal(1),
  compilerContractVersion: z.literal(1),
  compilation: z.object({ status: z.enum(["READY", "BLOCKED"]), declaredPhaseCount: z.number().int().nonnegative(), unresolvedGlobalIssues: z.array(z.string()), notes: z.array(z.string()) }).strict(),
  globalContext: z.array(SourceRefSchema),
  crossPhaseAuditContext: z.array(SourceRefSchema),
  phases: z.array(PhaseSchema)
}).strict();

export type ProjectMap = z.output<typeof ProjectMapSchema>;
export type SourceRef = z.output<typeof SourceRefSchema>;
export type Selector = z.output<typeof SelectorSchema>;
export type ProjectPhase = ProjectMap["phases"][number];
export type SupportMaterial = ProjectPhase["supportMaterials"][number];
