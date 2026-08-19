import { z } from "zod";

const BlockerClass = z.enum(["none", "authority_conflict", "missing_input", "environment", "model_capacity", "unknown"]);
const TestClaim = z.object({ command: z.string().min(1), result: z.enum(["PASS", "FAIL", "NOT_RUN"]) }).strict();

export const ImplementResultSchema = z.object({
  schemaVersion: z.literal(1), stageExecutionId: z.string().min(1), attemptId: z.string().min(1), phaseId: z.string().min(1),
  stage: z.literal("IMPLEMENT"), verdict: z.enum(["DONE", "BLOCKED"]), summary: z.string(),
  completedScope: z.array(z.string()), remainingScope: z.array(z.string()), knownBlockers: z.array(z.string()),
  blockerClass: BlockerClass, testsClaimed: z.array(TestClaim)
}).strict().superRefine((value, context) => {
  if (value.verdict === "DONE" && value.remainingScope.length > 0) context.addIssue({ code: "custom", message: "DONE requires an empty remainingScope", path: ["remainingScope"] });
  if (value.verdict === "DONE" && value.knownBlockers.length > 0) context.addIssue({ code: "custom", message: "DONE requires an empty knownBlockers", path: ["knownBlockers"] });
  if (value.verdict === "DONE" && value.blockerClass !== "none") context.addIssue({ code: "custom", message: "DONE requires blockerClass none", path: ["blockerClass"] });
});
export type ImplementResult = z.output<typeof ImplementResultSchema>;
