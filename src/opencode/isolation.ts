import { access, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { relative, resolve } from "node:path";

export type IsolationFindingKind = "plugin" | "custom_tool" | "agent" | "mode" | "command" | "skill" | "mcp" | "instruction" | "claude_rule";

export interface OpenCodeIsolationFinding {
  readonly code: "UNTRUSTED_OPENCODE_EXTENSION" | "ENABLED_MCP_DETECTED" | "UNTRUSTED_OPENCODE_INSTRUCTION";
  readonly kind: IsolationFindingKind;
  readonly path: string;
  readonly detail: string;
  readonly blocking: true;
}

export interface OpenCodeIsolationScan {
  readonly projectRoot: string;
  readonly findings: readonly OpenCodeIsolationFinding[];
  readonly blocked: boolean;
}

/** Finds global rule files that `--pure` alone cannot prove are ignored. */
export async function scanGlobalOpenCodeInstructionIsolation(roots = globalOpenCodeConfigRoots()): Promise<OpenCodeIsolationScan> {
  const findings: OpenCodeIsolationFinding[] = [];
  for (const root of roots) {
    const candidate = resolve(root, "AGENTS.md");
    try {
      await access(candidate);
      findings.push({ code: "UNTRUSTED_OPENCODE_INSTRUCTION", kind: "instruction", path: candidate, detail: "Global OpenCode AGENTS.md is present." , blocking: true });
    } catch { /* A missing global rule is safe. */ }
  }
  findings.sort((a, b) => a.path.localeCompare(b.path));
  return { projectRoot: "<global-opencode-config>", findings, blocked: findings.length > 0 };
}

/** Resolves conventional V1 config locations plus an explicit config directory. */
export function globalOpenCodeConfigRoots(environment: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  const candidates = [
    environment.OPENCODE_CONFIG_DIR,
    environment.XDG_CONFIG_HOME === undefined ? undefined : resolve(environment.XDG_CONFIG_HOME, "opencode"),
    resolve(home, ".config", "opencode"),
    environment.APPDATA === undefined ? undefined : resolve(environment.APPDATA, "opencode")
  ].filter((value): value is string => typeof value === "string" && value.trim() !== "");
  return [...new Set(candidates.map((root) => resolve(root)))];
}

const EXTENSION_DIRECTORIES: Readonly<Record<string, IsolationFindingKind>> = {
  plugins: "plugin", plugin: "plugin", tools: "custom_tool", "custom-tools": "custom_tool",
  agents: "agent", modes: "mode", commands: "command", skills: "skill"
};
const CONFIG_NAMES = new Set(["opencode.json", "opencode.jsonc"]);
const CLAUDE_NAMES = new Set(["claude.md", "claude.local.md"]);
const MAX_FILES = 20_000;
const MAX_DEPTH = 8;

/** Read-only preflight scan. It never follows symlinks and never changes project files. */
export async function scanProjectOpenCodeIsolation(projectRoot: string): Promise<OpenCodeIsolationScan> {
  const root = resolve(projectRoot);
  const findings: OpenCodeIsolationFinding[] = [];
  const add = (finding: Omit<OpenCodeIsolationFinding, "blocking">): void => { findings.push({ ...finding, blocking: true }); };
  const seen = new Set<string>();

  await scanTree(root, root, 0, seen, async (path, relativePath, entry) => {
    const parts = relativePath.split(/[\\/]/u).filter(Boolean);
    const lowerName = entry.name.toLowerCase();
    if (parts[0]?.toLowerCase() === ".opencode" && parts.length >= 3) {
      const kind = EXTENSION_DIRECTORIES[parts[1]?.toLowerCase() ?? ""];
      if (kind !== undefined) add({ code: "UNTRUSTED_OPENCODE_EXTENSION", kind, path: relativePath, detail: `Project-local OpenCode ${kind} path is present.` });
    }
    if (parts[0]?.toLowerCase() === ".claude" && (parts.length >= 2 || CLAUDE_NAMES.has(lowerName))) {
      add({ code: "UNTRUSTED_OPENCODE_INSTRUCTION", kind: "claude_rule", path: relativePath, detail: "Project-local Claude instruction or skill is present." });
    }
    if (CLAUDE_NAMES.has(lowerName)) {
      const kind = "claude_rule";
      add({ code: "UNTRUSTED_OPENCODE_INSTRUCTION", kind, path: relativePath, detail: `Project-local ${entry.name} instruction file is present.` });
    }
    if (entry.isFile() && CONFIG_NAMES.has(lowerName)) await scanConfig(path, relativePath, add);
  });
  findings.sort((a, b) => a.path.localeCompare(b.path) || a.code.localeCompare(b.code));
  return { projectRoot: root, findings, blocked: findings.length > 0 };
}

async function scanTree(root: string, current: string, depth: number, seen: Set<string>, visit: (path: string, relativePath: string, entry: import("node:fs").Dirent) => Promise<void>): Promise<void> {
  if (depth > MAX_DEPTH || seen.size >= MAX_FILES) return;
  let entries: import("node:fs").Dirent[];
  try { entries = await readdir(current, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (seen.size >= MAX_FILES) return;
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const path = resolve(current, entry.name);
    const relativePath = relative(root, path);
    if (entry.isSymbolicLink()) { await visit(path, relativePath, entry); continue; }
    seen.add(path);
    await visit(path, relativePath, entry);
    if (entry.isDirectory()) await scanTree(root, path, depth + 1, seen, visit);
  }
}

async function scanConfig(path: string, relativePath: string, add: (finding: Omit<OpenCodeIsolationFinding, "blocking">) => void): Promise<void> {
  let text: string;
  try { text = await readFile(path, "utf8"); } catch { return; }
  const normalized = text.replace(/\/\/.*$/gmu, "").replace(/\/\*[\s\S]*?\*\//gu, "");
  let value: unknown;
  try { value = JSON.parse(normalized) as unknown; } catch { return; }
  inspectConfig(value, relativePath, add, "");
}

function inspectConfig(value: unknown, path: string, add: (finding: Omit<OpenCodeIsolationFinding, "blocking">) => void, keyPath: string): void {
  if (Array.isArray(value)) { for (const item of value) inspectConfig(item, path, add, keyPath); return; }
  if (typeof value !== "object" || value === null) return;
  for (const [key, child] of Object.entries(value)) {
    const keyPathNext = keyPath ? `${keyPath}.${key}` : key;
    const lower = key.toLowerCase();
    if (["plugin", "plugins", "tool", "tools"].includes(lower) && hasConfiguredValue(child)) {
      const kind: IsolationFindingKind = lower.includes("plugin") ? "plugin" : "custom_tool";
      add({ code: "UNTRUSTED_OPENCODE_EXTENSION", kind, path, detail: `Config contains a non-empty ${keyPathNext} entry.` });
    } else if (["instructions", "instruction"].includes(lower) && hasConfiguredValue(child)) {
      add({ code: "UNTRUSTED_OPENCODE_INSTRUCTION", kind: "instruction", path, detail: `Config contains a non-empty ${keyPathNext} entry.` });
    } else if (["mcp", "mcpservers", "mcp-servers"].includes(lower) && hasEnabledMcp(child)) {
      add({ code: "ENABLED_MCP_DETECTED", kind: "mcp", path, detail: `Config contains an enabled ${keyPathNext} entry.` });
    }
    inspectConfig(child, path, add, keyPathNext);
  }
}

function hasConfiguredValue(value: unknown): boolean { return Array.isArray(value) ? value.length > 0 : typeof value === "object" && value !== null ? Object.keys(value).length > 0 : typeof value === "string" ? value.trim().length > 0 : value === true; }
function hasEnabledMcp(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value !== "object" || value === null) return value === true || typeof value === "string";
  if ((value as { enabled?: unknown }).enabled === false) return false;
  return Object.values(value).some((entry) => typeof entry !== "object" || entry === null || (entry as { enabled?: unknown }).enabled !== false);
}
