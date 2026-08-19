import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HarnessError } from "../../src/errors.js";
import { extractSource } from "../../src/project/selectors.js";

async function markdown(contents: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "oph-selector-"));
  const file = path.join(directory, "source.md");
  await writeFile(file, contents, "utf8");
  return file;
}

describe("Markdown source selectors", () => {
  it("uses the exact heading hierarchy and respects the next peer heading", async () => {
    const file = await markdown("# Parent\nintro\n## Target\nkeep\n### Nested\nalso keep\n## Next\nexclude\n");
    const result = await extractSource(file, "markdown", { type: "heading", headingPath: ["Parent", "Target"] });
    expect(result.content).toContain("also keep");
    expect(result.content).not.toContain("exclude");
  });

  it("rejects ambiguous anchor boundaries", async () => {
    const file = await markdown("START\na\nSTART\nb\nEND");
    await expect(extractSource(file, "markdown", { type: "anchor_range", start: "START", end: "END", includeStart: true, includeEnd: true })).rejects.toMatchObject<HarnessError>({ code: "SOURCE_SELECTOR_INVALID" });
  });
});
