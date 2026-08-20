import { createOpencodeClient, type OpencodeClient } from "@opencode-ai/sdk";
import { HarnessError } from "../errors.js";
import { type EffectiveOpenCodeState, type ModelRef, type OpenCodeGateway, type SessionMessage, type SessionRef, type SessionRuntimeStatus } from "./types.js";

export class SdkOpenCodeGateway implements OpenCodeGateway {
  private readonly client: OpencodeClient;
  public constructor(baseUrl: string, private readonly directory: string) { this.client = createOpencodeClient({ baseUrl, directory }); }
  public async health(): Promise<boolean> { try { await this.projectPath(); return true; } catch { return false; } }
  public async projectPath(): Promise<string> {
    const result = requireData(await this.client.path.get({ query: { directory: this.directory } }), "OpenCode path query");
    return projectDirectory(result);
  }
  public async listProviders(): Promise<unknown> { return requireData(await this.client.provider.list({}), "OpenCode provider listing"); }
  public async effectiveState(): Promise<EffectiveOpenCodeState> {
    const query = { directory: this.directory };
    const [config, mcp, lsp, formatter, toolIds] = await Promise.all([
      this.client.config.get({ query }), this.client.mcp.status({ query }), this.client.lsp.status({ query }), this.client.formatter.status({ query }), this.client.tool.ids({ query })
    ]);
    return { config: requireData(config, "OpenCode effective config"), mcp: requireData(mcp, "OpenCode MCP status"), lsp: requireData(lsp, "OpenCode LSP status"), formatter: requireData(formatter, "OpenCode formatter status"), toolIds: requireData(toolIds, "OpenCode tool inventory") };
  }
  /** SDK 1.18.18 prompt types expose no structured-output field; do not guess an undocumented payload. */
  public async completionCapabilities(): Promise<{ structuredOutput: boolean }> { return { structuredOutput: false }; }
  public async createSession(title: string): Promise<SessionRef> { return asSession(requireData(await this.client.session.create({ body: { title }, query: { directory: this.directory } }), "OpenCode session creation")); }
  public async getSession(id: string): Promise<SessionRef | null> {
    const result = await this.client.session.get({ path: { id }, query: { directory: this.directory } });
    if (result.error !== undefined) return null;
    return asSession(result.data);
  }
  public async getSessionMessages(id: string): Promise<SessionMessage[]> { return (requireData(await this.client.session.messages({ path: { id }, query: { directory: this.directory } }), "OpenCode messages") as unknown[]).map((raw) => ({ raw })); }
  public async getSessionRuntimeStatus(id: string): Promise<SessionRuntimeStatus> {
    const statuses = requireData(await this.client.session.status({ query: { directory: this.directory } }), "OpenCode session status") as Record<string, unknown>;
    const status = statuses[id];
    if (status === "busy") return "busy";
    if (status === "idle") return "idle";
    if (status === "retry") return "retry";
    return "unknown";
  }
  public async prompt(input: { sessionId: string; model: ModelRef; agent: string; text: string }): Promise<void> {
    requireData(await this.client.session.prompt({ path: { id: input.sessionId }, query: { directory: this.directory }, body: { agent: input.agent, model: { providerID: input.model.providerId, modelID: input.model.modelId }, parts: [{ type: "text", text: input.text }] } }), "OpenCode prompt");
  }
  public async abort(sessionId: string): Promise<void> { requireData(await this.client.session.abort({ path: { id: sessionId }, query: { directory: this.directory } }), "OpenCode abort"); }
  public async close(): Promise<void> { await this.client.instance.dispose({}); }
}

function projectDirectory(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null && typeof (value as { directory?: unknown }).directory === "string") {
    return (value as { directory: string }).directory;
  }
  throw new HarnessError("BLOCKED", "fatal", "OpenCode path query returned no project directory.");
}

function requireData(result: { data: unknown; error: unknown }, action: string): unknown {
  if (result.error !== undefined || result.data === undefined) throw new HarnessError("BLOCKED", "retryable", `${action} failed.`, result.error);
  return result.data;
}
function asSession(value: unknown): SessionRef {
  if (typeof value !== "object" || value === null || typeof (value as { id?: unknown }).id !== "string") throw new HarnessError("BLOCKED", "fatal", "OpenCode returned an invalid session payload.");
  const session = value as { id: string; title?: unknown };
  return { id: session.id, title: typeof session.title === "string" ? session.title : "Untitled" };
}
