export interface ModelRef { providerId: string; modelId: string }
export interface SessionRef { id: string; title: string }
export type SessionRuntimeStatus = "busy" | "idle" | "retry" | "unknown";
export interface SessionMessage { readonly raw: unknown }
export interface EffectiveOpenCodeState { config: unknown; mcp: unknown; lsp: unknown; formatter: unknown; toolIds: unknown }

export interface OpenCodeGateway {
  health(): Promise<boolean>;
  projectPath(): Promise<string>;
  listProviders(): Promise<unknown>;
  effectiveState(): Promise<EffectiveOpenCodeState>;
  completionCapabilities(): Promise<{ structuredOutput: boolean }>;
  createSession(title: string): Promise<SessionRef>;
  getSession(id: string): Promise<SessionRef | null>;
  getSessionMessages(id: string): Promise<SessionMessage[]>;
  getSessionRuntimeStatus(id: string): Promise<SessionRuntimeStatus>;
  prompt(input: { sessionId: string; model: ModelRef; agent: string; text: string }): Promise<void>;
  abort(sessionId: string): Promise<void>;
  close(): Promise<void>;
}
