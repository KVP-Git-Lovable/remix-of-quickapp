// Thin fetch wrapper: timeout, and transport failures turned into AgentErrors.
import { AgentError } from "./errors.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpRequest {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  timeoutMs: number;
  /** Prefix for error codes: "network" -> network_timeout / network_error. */
  errorPrefix: string;
  /** What the request talks to, for error messages ("QuickApp", "TallyPrime"). */
  target: string;
}

export interface HttpResult {
  status: number;
  headers: Headers;
  bytes: Uint8Array;
}

export async function httpRequest(fetchImpl: FetchLike, url: string, request: HttpRequest): Promise<HttpResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), request.timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: request.method ?? "POST",
      headers: request.headers,
      body: request.body as BodyInit | undefined,
      signal: controller.signal,
      redirect: "error", // never follow a redirect with a credential attached
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, bytes };
  } catch (error) {
    if (controller.signal.aborted) {
      throw new AgentError(`${request.errorPrefix}_timeout`, `${request.target} did not respond within ${Math.max(1, Math.round(request.timeoutMs / 1000))} seconds`, {
        retryable: true, cause: error,
      });
    }
    throw new AgentError(`${request.errorPrefix}_unreachable`, `${request.target} could not be reached`, { retryable: true, cause: error });
  } finally {
    clearTimeout(timer);
  }
}
