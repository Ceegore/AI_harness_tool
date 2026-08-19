import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const releaseDirectory = path.join(root, "release");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const requiredEntries = [
  "package/templates/OPH_PROJECT_COMPILER_PROMPT.md",
  "package/templates/OPH_PROJECT_COMPILATION_AUDIT_PROMPT.md",
];

function run(command, args) {
  execFileSync(command, args, { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
}

async function packageArchive() {
  await mkdir(releaseDirectory, { recursive: true });
  const output = execFileSync(npmCommand, ["pack", "--json", "--pack-destination", releaseDirectory], {
    cwd: root,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const records = JSON.parse(output);
  const filename = records.at(-1)?.filename;
  if (typeof filename !== "string" || !filename.endsWith(".tgz")) {
    throw new Error("npm pack did not return a package archive.");
  }
  return path.join(releaseDirectory, path.basename(filename));
}

async function copyBundleFiles() {
  await copyFile(path.join(root, "README_QUICKSTART.md"), path.join(releaseDirectory, "README_QUICKSTART.md"));
  await copyFile(path.join(root, "install.ps1"), path.join(releaseDirectory, "install.ps1"));
  await copyFile(path.join(root, "install.sh"), path.join(releaseDirectory, "install.sh"));
  const templateDirectory = path.join(releaseDirectory, "templates");
  await mkdir(templateDirectory, { recursive: true });
  for (const name of ["OPH_PROJECT_COMPILER_PROMPT.md", "OPH_PROJECT_COMPILATION_AUDIT_PROMPT.md"]) {
    await copyFile(path.join(root, "templates", name), path.join(templateDirectory, name));
  }
}

async function verifyArchive(archive) {
  const listing = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" });
  for (const entry of requiredEntries) {
    if (!listing.split(/\r?\n/).includes(entry)) throw new Error(`Package archive is missing ${entry}.`);
  }
}

async function writeChecksums(archive) {
  const names = (await readdir(releaseDirectory)).filter((name) => name.endsWith(".tgz"));
  const lines = [];
  for (const name of names) {
    const digest = createHash("sha256").update(await readFile(path.join(releaseDirectory, name))).digest("hex");
    lines.push(`${digest}  ${name}`);
  }
  await writeFile(path.join(releaseDirectory, "checksums.txt"), `${lines.join("\n")}\n`, "utf8");
  if (!names.includes(path.basename(archive))) throw new Error("Checksum generation missed the package archive.");
}

run(npmCommand, ["run", "typecheck"]);
run(npmCommand, ["run", "lint"]);
run(npmCommand, ["test", "--", "--run"]);
run(npmCommand, ["run", "build"]);
const archive = await packageArchive();
await verifyArchive(archive);
await copyBundleFiles();
await writeChecksums(archive);
console.log(`Release bundle created at ${releaseDirectory}`);
