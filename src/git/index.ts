export { createGitCheckpoint, assertGitCheckpoint, type GitCheckpoint } from "./checkpoint.js";
export { assertCleanStart, assertSameBranch, assertSameHead } from "./guards.js";
export { discoverRepository, getGitHead, getGitStatus, type GitHead, type GitRepository, type GitStatus } from "./git.js";
export { commitPhaseCheckpoint } from "./commit.js";
