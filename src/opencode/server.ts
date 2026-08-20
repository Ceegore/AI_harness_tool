import { execa } from "execa";
import { createServer } from "node:net";
import { type HarnessConfig } from "../config/schema.js";
import { HarnessError } from "../errors.js";

export interface ManagedServer { url: string; stop(): Promise<void> }

export async function startManagedServer(projectRoot: string, config: HarnessConfig): Promise<ManagedServer> {
  if (config.server.mode !== "managed") throw new HarnessError("BLOCKED", "fatal", "Attach mode is not yet supported for unattended runs.");
  const port = config.server.port === "auto" ? await selectFreePort() : config.server.port;
  const child = execa("opencode", ["--pure", "serve", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: projectRoot,
    reject: false,
    all: true,
    extendEnv: true,
    env: { OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DISABLE_LSP_DOWNLOAD: "1", OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_AUTO_SHARE: "false", OPENCODE_CONFIG_CONTENT: runtimeOverride() }
  });
  const url = `http://127.0.0.1:${port}`;
  await waitForServer(url, projectRoot, child, config.timeouts.serverStartSeconds * 1000);
  return { url, stop: async () => { child.kill("SIGTERM"); await child.catch(() => undefined); } };
}

interface ManagedChild { exitCode?: number | null; kill(signal?: NodeJS.Signals): boolean }
async function waitForServer(url: string, projectRoot: string, child: ManagedChild, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== undefined && child.exitCode !== null) throw new HarnessError("BLOCKED", "fatal", "OpenCode server exited before becoming ready.");
    try { if ((await fetch(`${url}/path?directory=${encodeURIComponent(projectRoot)}`)).ok) return; } catch { /* Server is still starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  child.kill("SIGTERM");
  throw new HarnessError("BLOCKED", "retryable", "OpenCode server did not become ready before its startup timeout.");
}

function runtimeOverride(): string {
  return JSON.stringify({
    autoupdate: false, formatter: false, lsp: false, instructions: [], plugin: [], share: "disabled",
    agent: {
      build: { mode: "primary", permission: { edit: "allow", bash: { "*": "allow" }, external_directory: "deny", webfetch: "deny", doom_loop: "deny" } },
      audit: { mode: "primary", permission: { edit: "deny", bash: { "*": "deny" }, webfetch: "deny", external_directory: "deny", doom_loop: "deny" } }
    }
  });
}

async function selectFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (typeof address !== "object" || address === null) { probe.close(); reject(new Error("Could not allocate a local port.")); return; }
      probe.close((error) => error === undefined ? resolve(address.port) : reject(error));
    });
  });
}
