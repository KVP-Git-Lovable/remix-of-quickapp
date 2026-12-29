// Non-secret pairing state (which agent/tenant this installation is). The
// device token is deliberately NOT part of this file: see tokenStore.ts.
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface AgentState {
  agentId: string;
  tenantId: string;
  pairedAt: string;
  heartbeatIntervalSeconds: number;
  syncConfig: unknown;
  /** "classic": the QuickApp cloud without a heartbeat function (see apiClient.ts). */
  contract?: "classic" | "current";
  /**
   * Classic contract only: the Tally company this installation works with.
   * The classic cloud does not bind an agent to a company, so the agent
   * remembers it here and refuses to sync when another company is open.
   */
  boundCompany?: { guid: string; name: string } | null;
}

export interface StateStore {
  load(): Promise<AgentState | null>;
  save(state: AgentState): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryStateStore implements StateStore {
  #state: AgentState | null = null;
  async load() { return this.#state; }
  async save(state: AgentState) { this.#state = state; }
  async clear() { this.#state = null; }
}

export class FileStateStore implements StateStore {
  #path: string;
  constructor(path: string) { this.#path = path; }

  async load(): Promise<AgentState | null> {
    try {
      const parsed = JSON.parse(await readFile(this.#path, "utf8"));
      if (parsed && typeof parsed.agentId === "string" && typeof parsed.tenantId === "string") return parsed as AgentState;
      return null;
    } catch {
      return null;
    }
  }

  async save(state: AgentState): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true });
    const temp = `${this.#path}.tmp`;
    await writeFile(temp, JSON.stringify(state, null, 2), "utf8");
    await rename(temp, this.#path);
  }

  async clear(): Promise<void> {
    await rm(this.#path, { force: true });
  }
}
