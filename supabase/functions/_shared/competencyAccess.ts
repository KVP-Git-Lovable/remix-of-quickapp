// Shared access + AI helpers for the competency functions.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

type DB = SupabaseClient<any, any, any>;

/** Returns the signed-in caller's id, or null. */
export async function getCaller(db: DB, req: Request): Promise<string | null> {
  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data } = await db.auth.getUser(token);
  return data?.user?.id ?? null;
}

/** A person may see their own competency data; managers their team's; admins everyone's. */
export async function canViewCompetency(db: DB, callerId: string, targetUserId: string): Promise<boolean> {
  if (callerId === targetUserId) return true;
  const [sys, admin] = await Promise.all([
    db.rpc("is_system_admin", { _user_id: callerId }),
    db.rpc("has_role", { _user_id: callerId, _role: "admin" }),
  ]);
  if (sys.data === true || admin.data === true) return true;
  const { data } = await db.rpc("get_all_subordinates", { manager_user_id: callerId });
  return ((data ?? []) as any[]).some((s) => s.subordinate_user_id === targetUserId);
}

export class GatewayError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** Calls the Lovable AI Gateway with a strict JSON schema and returns the parsed object. */
export async function generateJson<T>(opts: {
  apiKey: string;
  system: string;
  user: string;
  name: string;
  schema: Record<string, unknown>;
  signal?: AbortSignal;
}): Promise<T> {
  const resp = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
    method: "POST",
    signal: opts.signal,
    headers: { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "openai/gpt-5-nano",
      reasoning_effort: "low",
      messages: [
        { role: "system", content: opts.system },
        { role: "user", content: opts.user },
      ],
      response_format: { type: "json_schema", json_schema: { name: opts.name, strict: true, schema: opts.schema } },
    }),
  });
  if (!resp.ok) {
    const text = await resp.text();
    console.error(`[competency-ai] gateway ${resp.status}`, text.slice(0, 500));
    let message = "AI is unavailable right now. Please try again later.";
    try { message = JSON.parse(text)?.message || JSON.parse(text)?.error?.message || message; } catch { /* keep default */ }
    if (resp.status === 429) message = "Too many AI requests right now. Please try again in a minute.";
    throw new GatewayError(resp.status, message);
  }
  const data = await resp.json();
  const content = String(data?.choices?.[0]?.message?.content ?? "");
  if (!content.trim()) throw new GatewayError(422, "The AI did not return an answer. Please try again later.");
  return JSON.parse(content) as T;
}
