import { z } from "zod";

const BlockerClass = z.enum(["none", "authority_conflict", "missing_input", "environment", "model_capacity", "unknown"]);
export const RepairResultSchema = z.object({
  schemaVersion: z.literal(1), stageExecutionId: z.string().min(1), attemptId: z.string().min(1), phaseId: z.string().min(1),
  stage: z.literal("REPAIR"), verdict: z.enum(["DONE", "BLOCKED"]), addressedFindings: z.array(z.string()),
  disputedFindings: z.array(z.object({ id: z.string().min(1), reason: z.string().min(1) }).strict()),
  remainingKnownProblems: z.array(z.string()), knownBlockers: z.array(z.string()), blockerClass: BlockerClass, summary: z.string()
}).strict().superRefine((value, context) => {
  if (value.verdict === "DONE" && value.knownBlockers.length > 0) context.addIssue({ code: "custom", message: "DONE requires an empty knownBlockers", path: ["knownBlockers"] });
  if (value.verdict === "DONE" && value.blockerClass !== "none") context.addIssue({ code: "custom", message: "DONE requires blockerClass none", path: ["blockerClass"] });
});
export type RepairResult = z.output<typeof RepairResultSchema>;
