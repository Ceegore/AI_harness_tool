import { execa } from "execa";
import { HarnessError } from "../errors.js";
import { getGitHead, getGitStatus, type GitRepository } from "./git.js";

/**
 * Create the explicit commit used as a phase checkpoint.
 *
 * Callers are responsible for deciding whether a phase is eligible for a
 * checkpoint. This helper only stages the current worktree and commits it;
 * it never rewrites history or contacts a remote.
 */
export async function commitPhaseCheckpoint(repository: GitRepository, message: string): Promise<string> {
  const commitMessage = validateCommitMessage(message);
  const status = await getGitStatus(repository);
  if (status.clean) {
    throw new HarnessError("GIT_UNSAFE", "resumable", "Cannot create an empty phase checkpoint commit.", { reason: "GIT_EMPTY_CHECKPOINT" });
  }

  await runCheckpointGit(repository, ["add", "-A"]);
  await runCheckpointGit(repository, ["commit", "-m", commitMessage]);
  return (await getGitHead(repository)).commit;
}

function validateCommitMessage(message: string): string {
  if (message.trim().length === 0 || message.includes("\0")) {
    throw new HarnessError("GIT_UNSAFE", "fatal", "A non-empty, NUL-free checkpoint commit message is required.", { reason: "GIT_INVALID_CHECKPOINT_MESSAGE" });
  }
  return message;
}

async function runCheckpointGit(repository: GitRepository, args: readonly string[]): Promise<void> {
  try {
    const result = await execa("git", [...args], { cwd: repository.root, reject: false, stdin: "ignore" });
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `git exited with code ${result.exitCode}`);
    }
  } catch (error) {
    if (error instanceof HarnessError) throw error;
    throw new HarnessError("GIT_UNSAFE", "resumable", `Checkpoint Git command failed: git ${args.join(" ")}`, error);
  }
}
