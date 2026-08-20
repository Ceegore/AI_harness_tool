import { describe, expect, it } from "vitest";
import { OPENCODE_V1_18_18_BUILTIN_TOOL_IDS, verifyManagedOpenCodeBaseline } from "../../src/opencode/verify.js";
import { type OpenCodeGateway } from "../../src/opencode/types.js";

function gateway(config: Record<string, unknown>): OpenCodeGateway {
  return {
    health: async () => true, projectPath: async () => "/project", listProviders: async () => [],
    effectiveState: async () => ({ config, mcp: {}, lsp: [], formatter: [], toolIds: [...OPENCODE_V1_18_18_BUILTIN_TOOL_IDS] }),
    completionCapabilities: async () => ({ structuredOutput: false }),
    createSession: async () => ({ id: "session", title: "session" }), getSession: async () => null,
    getSessionMessages: async () => [], getSessionRuntimeStatus: async () => "idle",
    prompt: async () => undefined, abort: async () => undefined, close: async () => undefined
  };
}

const safeConfig = {
  autoupdate: false, formatter: false, lsp: false, share: "disabled", instructions: [], plugin: [],
  agent: {
    build: { permission: { external_directory: "deny", webfetch: "deny", doom_loop: "deny" } },
    audit: { permission: { edit: "deny", bash: { "*": "deny" }, webfetch: "deny", external_directory: "deny", doom_loop: "deny" } }
  }
};

describe("managed OpenCode verification", () => {
  it("accepts a fully disabled managed configuration", async () => {
    await expect(verifyManagedOpenCodeBaseline(gateway(safeConfig), "/project")).resolves.toBeUndefined();
  });

  it("blocks a server with effective plugins", async () => {
    await expect(verifyManagedOpenCodeBaseline(gateway({ ...safeConfig, plugin: ["untrusted"] }), "/project")).rejects.toThrow(/plugins must be disabled/);
  });

  it("blocks when the audit agent can edit", async () => {
    const config = { ...safeConfig, agent: { ...safeConfig.agent, audit: { permission: { ...safeConfig.agent.audit.permission, edit: "allow" } } } };
    await expect(verifyManagedOpenCodeBaseline(gateway(config), "/project")).rejects.toThrow(/audit.*edit.*deny/);
  });

  it("blocks an unexpected post-server tool ID", async () => {
    const unsafeGateway = gateway(safeConfig);
    unsafeGateway.effectiveState = async () => ({ config: safeConfig, mcp: {}, lsp: [], formatter: [], toolIds: [...OPENCODE_V1_18_18_BUILTIN_TOOL_IDS, "custom-tool"] });
    await expect(verifyManagedOpenCodeBaseline(unsafeGateway, "/project")).rejects.toThrow(/EXTENSION_INVENTORY_UNVERIFIED/);
  });
});
