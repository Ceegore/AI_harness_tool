import { createHash } from "node:crypto";
import { getGitHead, runGit, type GitRepository } from "./git.js";

export interface GitFingerprint {
  branch: string;
  head: string;
  remotes: string;
  config: string;
  sha256: string;
}

export async function getGitFingerprint(repository: GitRepository): Promise<GitFingerprint> {
  const head = await getGitHead(repository);
  const remotes = await runGit(["remote", "-v"], repository.root);
  const config = await runGit(["config", "--local", "--list", "--show-origin"], repository.root);
  const normalizedRemotes = redactSecrets(remotes);
  const normalizedConfig = redactSecrets(config);
  const canonical = [head.branch, head.commit, normalizedRemotes, normalizedConfig].join("\n");
  return { branch: head.branch, head: head.commit, remotes: normalizedRemotes, config: normalizedConfig, sha256: createHash("sha256").update(canonical).digest("hex") };
}

function redactSecrets(value: string): string {
  return value.replace(/(https?:\/\/)([^\s/@]+):([^\s/@]+)@/gi, "$1<redacted>@").replace(/(https?:\/\/[^\s/]+\/)[^\s]+/gi, (match) => match);
}
