import path from "node:path";
import { execa } from "execa";
import { HarnessError } from "../errors.js";

export interface GitRepository {
  root: string;
  gitDir: string;
}

export interface GitStatus {
  raw: string;
  entries: string[];
  clean: boolean;
}

export interface GitHead {
  commit: string;
  branch: string;
}

const forbiddenCommands = new Set(["push", "commit", "reset", "clean", "restore", "checkout", "switch", "rebase", "merge", "cherry-pick", "stash", "remote", "config"]);

/** Locate the worktree containing start, without changing repository state. */
export async function discoverRepository(start: string = process.cwd()): Promise<GitRepository> {
  const root = await runGit(["rev-parse", "--show-toplevel"], start);
  const gitDir = await runGit(["rev-parse", "--git-dir"], root);
  return { root: path.resolve(root), gitDir: path.resolve(root, gitDir) };
}

export async function getGitStatus(repository: GitRepository | string): Promise<GitStatus> {
  const cwd = typeof repository === "string" ? repository : repository.root;
  const raw = await runGit(["status", "--porcelain=v1", "--untracked-files=all"], cwd);
  const entries = raw === "" ? [] : raw.split("\n");
  return { raw, entries, clean: entries.length === 0 };
}

export async function getGitHead(repository: GitRepository | string): Promise<GitHead> {
  const cwd = typeof repository === "string" ? repository : repository.root;
  const commit = await runGit(["rev-parse", "HEAD"], cwd);
  const branch = await runGit(["branch", "--show-current"], cwd);
  return { commit, branch: branch || "HEAD" };
}

/** Read-only command runner. Mutating/history and remote commands are rejected. */
export async function runGit(args: readonly string[], cwd: string): Promise<string> {
  assertReadOnlyGitCommand(args);
  try {
    const result = await execa("git", [...args], { cwd, reject: false, stdin: "ignore" });
    if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `git exited with code ${result.exitCode}`);
    return result.stdout.trim();
  } catch (error) {
    if (error instanceof HarnessError) throw error;
    throw new HarnessError("GIT_UNSAFE", "fatal", `Git command failed: git ${args.join(" ")}`, error);
  }
}

function assertReadOnlyGitCommand(args: readonly string[]): void {
  const command = args.find((arg) => !arg.startsWith("-"));
  if (command === "remote" && args[1] === "-v") return;
  if (command === "config" && args.includes("--list")) return;
  if (command && forbiddenCommands.has(command)) {
    throw new HarnessError("GIT_UNSAFE", "fatal", `Blocked Git command: git ${command}. OPH never performs history, remote, or destructive Git operations.`);
  }
}
