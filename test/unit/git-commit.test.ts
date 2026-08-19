import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execa } from "execa";
import { afterEach, describe, expect, it } from "vitest";
import { commitPhaseCheckpoint } from "../../src/git/commit.js";
import { HarnessError } from "../../src/errors.js";
import { discoverRepository } from "../../src/git/git.js";

const temporaryRepositories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRepositories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("commitPhaseCheckpoint", () => {
  it("stages all changes, commits them, and returns the new HEAD", async () => {
    const directory = await createRepository();
    await writeFile(path.join(directory, "phase.txt"), "checkpoint\n", "utf8");
    const repository = await discoverRepository(directory);

    const head = await commitPhaseCheckpoint(repository, "harness: phase one checkpoint");
    const result = await execa("git", ["rev-parse", "HEAD"], { cwd: directory });

    expect(head).toBe(result.stdout.trim());
    expect((await execa("git", ["show", "-s", "--format=%s", "HEAD"], { cwd: directory })).stdout.trim()).toBe("harness: phase one checkpoint");
  }, 20_000);

  it("rejects an empty worktree without creating a commit", async () => {
    const directory = await createRepository();
    const repository = await discoverRepository(directory);

    await expect(commitPhaseCheckpoint(repository, "harness: empty")).rejects.toMatchObject({ code: "GIT_UNSAFE" });
  });

  it("rejects an empty message before touching Git", async () => {
    const directory = await createRepository();
    await writeFile(path.join(directory, "phase.txt"), "checkpoint\n", "utf8");
    const repository = await discoverRepository(directory);

    await expect(commitPhaseCheckpoint(repository, "  ")).rejects.toBeInstanceOf(HarnessError);
  });
});

async function createRepository(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "oph-git-commit-"));
  temporaryRepositories.push(directory);
  await execa("git", ["init", "-q"], { cwd: directory });
  await execa("git", ["config", "user.name", "OPH Test"], { cwd: directory });
  await execa("git", ["config", "user.email", "oph-test@example.invalid"], { cwd: directory });
  await writeFile(path.join(directory, "initial.txt"), "initial\n", "utf8");
  await execa("git", ["add", "-A"], { cwd: directory });
  await execa("git", ["commit", "-q", "-m", "initial"], { cwd: directory });
  return directory;
}
