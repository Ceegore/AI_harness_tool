import { getGitFingerprint } from "./fingerprints.js";
import { assertSameBranch, assertSameHead } from "./guards.js";
import { getGitHead, type GitRepository } from "./git.js";
import { HarnessError } from "../errors.js";

export interface GitCheckpoint {
  head: string;
  branch: string;
  fingerprintSha256: string;
}

export async function createGitCheckpoint(repository: GitRepository): Promise<GitCheckpoint> {
  const head = await getGitHead(repository);
  const fingerprint = await getGitFingerprint(repository);
  return { head: head.commit, branch: head.branch, fingerprintSha256: fingerprint.sha256 };
}

/** Verify that a phase did not alter history, branch, or repository metadata. */
export async function assertGitCheckpoint(repository: GitRepository, checkpoint: GitCheckpoint): Promise<void> {
  await assertSameHead(repository, checkpoint.head);
  await assertSameBranch(repository, checkpoint.branch);
  const current = await getGitFingerprint(repository);
  if (current.sha256 !== checkpoint.fingerprintSha256) {
    throw new HarnessError("GIT_UNSAFE", "resumable", "Git repository metadata changed during an AI stage.", { reason: "GIT_METADATA_CHANGED", expectedFingerprint: checkpoint.fingerprintSha256, currentFingerprint: current.sha256 });
  }
}
