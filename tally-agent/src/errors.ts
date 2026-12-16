// One error type for the whole agent. `code` is stable and machine-readable;
// `retryable` tells callers (and the backend) whether trying again can help.
// Messages must never contain credentials: they are logged and sent to the backend.

export interface AgentErrorOptions {
  retryable?: boolean;
  status?: number;
  cause?: unknown;
}

export class AgentError extends Error {
  code: string;
  retryable: boolean;
  status?: number;

  constructor(code: string, message: string, options: AgentErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "AgentError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.status = options.status;
  }
}

export function toAgentError(error: unknown, fallbackCode = "unexpected_error"): AgentError {
  if (error instanceof AgentError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new AgentError(fallbackCode, message, { cause: error });
}

/** The request or its answer was lost on the way: the other side may or may not have handled it. */
export function isLostRequest(error: unknown): boolean {
  return error instanceof AgentError && (error.code === "network_timeout" || error.code === "network_unreachable");
}

/** The device credential is unknown, revoked or replaced: the agent must be paired again. */
export function isAuthError(error: unknown): boolean {
  return error instanceof AgentError && error.code === "invalid_agent_token";
}
