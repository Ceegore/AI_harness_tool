import path from "node:path";
import { HarnessError } from "../errors.js";
import { type OpenCodeGateway } from "./types.js";

/** Verifies only values that the pinned SDK can retrieve from the effective server state. */
export async function verifyManagedOpenCodeBaseline(gateway: OpenCodeGateway, expectedProjectRoot: string): Promise<void> {
  const [serverPath, effective] = await Promise.all([gateway.projectPath(), gateway.effectiveState()]);
  if (path.resolve(serverPath) !== path.resolve(expectedProjectRoot)) fail("OpenCode server project root does not match the requested project.");
  const config = record(effective.config, "effective config");
  if (config.autoupdate !== false || config.formatter !== false || config.lsp !== false || config.share !== "disabled") fail("Effective OpenCode safety configuration is not active.");
  if (!Array.isArray(config.instructions) || config.instructions.length > 0) fail("Effective OpenCode instructions must be an empty array.");
  if (!Array.isArray(config.plugin) || config.plugin.length > 0) fail("Effective OpenCode plugins must be disabled for an unattended run.");
  assertAgentPermission(config, "build", "external_directory", "deny");
  assertAgentPermission(config, "build", "webfetch", "deny");
  assertAgentPermission(config, "build", "doom_loop", "deny");
  assertAgentPermission(config, "audit", "edit", "deny");
  assertAgentBashCatchAllDenied(config, "audit");
  assertAgentPermission(config, "audit", "webfetch", "deny");
  assertAgentPermission(config, "audit", "external_directory", "deny");
  assertAgentPermission(config, "audit", "doom_loop", "deny");
  if (!Array.isArray(effective.lsp) || effective.lsp.length > 0) fail("OpenCode LSP must be disabled for an unattended run.");
  if (!Array.isArray(effective.formatter) || effective.formatter.some((item) => record(item, "formatter status").enabled === true)) fail("OpenCode formatters must be disabled for an unattended run.");
  const mcp = record(effective.mcp, "MCP status");
  if (Object.values(mcp).some((entry) => record(entry, "MCP status entry").status !== "disabled")) fail("No OpenCode MCP server may be enabled for an unattended run.");
  if (!Array.isArray(effective.toolIds) || effective.toolIds.some((tool) => typeof tool !== "string")) fail("OpenCode tool inventory could not be verified.");
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(`OpenCode ${label} returned an invalid payload.`);
  return value as Record<string, unknown>;
}
function assertAgentPermission(config: Record<string, unknown>, agentId: string, key: string, expected: "deny"): void {
  const agents = record(config.agent, "agent configuration");
  const agent = record(agents[agentId], `agent '${agentId}' configuration`);
  const permissions = record(agent.permission, `agent '${agentId}' permissions`);
  if (permissions[key] !== expected) fail(`Agent '${agentId}' permission '${key}' must be ${expected}.`);
}
function assertAgentBashCatchAllDenied(config: Record<string, unknown>, agentId: string): void {
  const agents = record(config.agent, "agent configuration");
  const agent = record(agents[agentId], `agent '${agentId}' configuration`);
  const permissions = record(agent.permission, `agent '${agentId}' permissions`);
  const bash = record(permissions.bash, `agent '${agentId}' bash permissions`);
  if (bash["*"] !== "deny") fail(`Agent '${agentId}' bash catch-all must be deny.`);
}
function fail(message: string): never { throw new HarnessError("BLOCKED", "fatal", `OPENCODE_EFFECTIVE_CONFIG_UNVERIFIED: ${message}`); }
