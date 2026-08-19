import { describe, expect, it } from "vitest";
import { verifyManagedOpenCodeBaseline } from "../../src/opencode/verify.js";
import { type OpenCodeGateway } from "../../src/opencode/types.js";

function gateway(config: Record<string, unknown>): OpenCodeGateway {
  return {
    health: async () => true, projectPath: async () => "/project", listProviders: async () => [],
    effectiveState: async () => ({ config, mcp: {}, lsp: [], formatter: [], toolIds: ["read", "bash"] }),
    completionCapabilities: async () => ({ structuredOutput: false }),
    createSession: async () => ({ id: "session", title: "session" }), getSession: async () => null,
    getSessionMessages: async () => [], getSessionRuntimeStatus: async () => "idle",
    prompt: async () => undefined, abort: async () => undefined, close: async () => undefined
  };
}

const safeConfig = { autoupdate: false, formatter: false, lsp: false, share: "disabled", instructions: [], plugin: [] };

describe("managed OpenCode verification", () => {
  it("accepts a fully disabled managed configuration", async () => {
    await expect(verifyManagedOpenCodeBaseline(gateway(safeConfig), "/project")).resolves.toBeUndefined();
  });

  it("blocks a server with effective plugins", async () => {
    await expect(verifyManagedOpenCodeBaseline(gateway({ ...safeConfig, plugin: ["untrusted"] }), "/project")).rejects.toThrow(/plugins must be disabled/);
  });
});
