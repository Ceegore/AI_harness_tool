import { HarnessError } from "../errors.js";
import { discoverRepository, getGitHead, getGitStatus, type GitRepository } from "./git.js";

export async function assertCleanStart(start: string = process.cwd()): Promise<GitRepository> {
  const repository = await discoverRepository(start);
  const status = await getGitStatus(repository);
  if (!status.clean) {
    throw new HarnessError("GIT_UNSAFE", "resumable", "Git worktree is dirty at run start. Commit or otherwise resolve changes before starting a new unattended run.", { reason: "GIT_DIRTY_START", entries: status.entries });
  }
  return repository;
}

export async function assertSameHead(repository: GitRepository, expectedHead: string): Promise<void> {
  const current = await getGitHead(repository);
  if (current.commit !== expectedHead) {
    throw new HarnessError("GIT_UNSAFE", "resumable", "Git history changed during an AI stage; OPH will not rewrite history.", { reason: "UNEXPECTED_GIT_HISTORY_CHANGE", expectedHead, currentHead: current.commit });
  }
}

export async function assertSameBranch(repository: GitRepository, expectedBranch: string): Promise<void> {
  const current = await getGitHead(repository);
  if (current.branch !== expectedBranch) {
    throw new HarnessError("GIT_UNSAFE", "resumable", "The Git branch changed while resuming a run.", { reason: "BRANCH_CHANGED", expectedBranch, currentBranch: current.branch });
  }
}
