// Pure helpers for the Agentic Marketing planner — generalized over an object's
// field list instead of being Patients-only. No database/network access, mirrors
// staging-of-skin-clinic's comms-agent-tools.ts in shape, with the Meta-ads tool
// dropped (WhatsApp journeys only, per explicit decision) and the template/canvas
// shape adapted to this project's actual schema (whatsapp_templates/journey_schedules).
import type { AgentCondition, AgentFieldDef, AgentObjectKey } from "./agentic-marketing-objects.ts";
import { OBJECT_LABELS } from "./agentic-marketing-objects.ts";

export interface AgentSettings {
  audience_cap: number;
  send_window_start: number;
  send_window_end: number;
  ad_spend_cap: number;
  cost_per_message: number;
}
export const DEFAULT_SETTINGS: AgentSettings = { audience_cap: 1000, send_window_start: 9, send_window_end: 21, ad_spend_cap: 1500, cost_per_message: 0.85 };

export type CheckLevel = "ok" | "warn" | "bad" | "info";
export interface Check { level: CheckLevel; message: string }

export interface TemplateInfo {
  id: string;
  name: string;
  status: string;
  category: string;
  body: string;
  twilioContentSid: string | null;
  requiredVariables: string[];
}

export interface IstStart { date: string; time: string; hour: number; minute: number; utc: Date }

/** Parses "YYYY-MM-DDTHH:MM" as IST wall-clock time. Throws if malformed. */
export function parseIstStart(iso: unknown): IstStart {
  const m = String(iso ?? "").match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) throw new Error("start_iso must look like 2026-11-23T10:00 (IST)");
  const [y, mo, d, h, mi] = [+m[1], +m[2], +m[3], +m[4], +m[5]];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) throw new Error("start_iso is not a real date and time");
  const utc = new Date(Date.UTC(y, mo - 1, d, h, mi) - 330 * 60_000);
  return { date: `${m[1]}-${m[2]}-${m[3]}`, time: `${m[4]}:${m[5]}`, hour: h, minute: mi, utc };
}

export function istDateParts(now: Date): { iso: string; weekday: string; next14: string } {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const wd = (d: Date) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()];
  const full = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const days: string[] = [];
  for (let i = 1; i <= 14; i++) { const d = new Date(ist.getTime() + i * 86_400_000); days.push(`${wd(d)} ${d.toISOString().slice(0, 10)}`); }
  return { iso: ist.toISOString().slice(0, 10), weekday: full[ist.getUTCDay()], next14: days.join(", ") };
}

export interface JourneyPlanInput {
  template: TemplateInfo | null;
  templateName: string;
  start: IstStart;
  now: Date;
  matching: number;
  settings: AgentSettings;
}

/** All server-side checks for a journey proposal. `blocked` means it cannot be approved as is. */
export function checkJourneyPlan(i: JourneyPlanInput): { checks: Check[]; blocked: boolean; needsSecondConfirmation: boolean } {
  const checks: Check[] = [];
  let blocked = false;
  if (!i.template) {
    blocked = true;
    checks.push({ level: "bad", message: `Template "${i.templateName}" was not found among the synced templates.` });
  } else if (i.template.status.toLowerCase() !== "approved") {
    blocked = true;
    checks.push({ level: "bad", message: `Template ${i.template.name} is ${i.template.status.toLowerCase()} and cannot be used yet.` });
  } else if (!i.template.twilioContentSid) {
    blocked = true;
    checks.push({ level: "bad", message: `Template ${i.template.name} is approved but not yet synced to Twilio, so it cannot be sent yet.` });
  } else {
    checks.push({ level: "ok", message: `Template ${i.template.name} is approved and synced (${i.template.category.toLowerCase()}).` });
    if (i.template.requiredVariables.length) {
      checks.push({ level: "info", message: `This template needs ${i.template.requiredVariables.length} variable${i.template.requiredVariables.length === 1 ? "" : "s"} filled in — set them on the message step in Journey Builder before publishing.` });
    }
  }
  if (i.matching === 0) { blocked = true; checks.push({ level: "bad", message: "No records match these filters." }); }
  const over = i.matching > i.settings.audience_cap;
  if (over) checks.push({ level: "warn", message: `Audience of ${i.matching} is above your cap of ${i.settings.audience_cap}. A second confirmation is required.` });
  else if (i.matching > 0) checks.push({ level: "ok", message: `Audience of ${i.matching} is within your cap of ${i.settings.audience_cap}.` });
  if (i.start.utc.getTime() <= i.now.getTime()) { blocked = true; checks.push({ level: "bad", message: "The start time is in the past." }); }
  if (i.start.hour < i.settings.send_window_start || i.start.hour >= i.settings.send_window_end) {
    blocked = true;
    checks.push({ level: "bad", message: `The start time is outside your send window (${i.settings.send_window_start}:00–${i.settings.send_window_end}:00 IST).` });
  } else {
    checks.push({ level: "ok", message: `The start time is inside your send window (${i.settings.send_window_start}:00–${i.settings.send_window_end}:00 IST).` });
  }
  checks.push({ level: "info", message: "There is no WhatsApp opt-out list for this audience yet, so no one is excluded on that basis." });
  checks.push({ level: "info", message: "Created as a draft. It still needs Submit for Approval, Approve, and Publish in Journey Builder before anything sends." });
  return { checks, blocked, needsSecondConfirmation: over };
}

export interface TemplatePlanInput {
  nameTaken: boolean;
  category: string;
  body: string;
  contentType: "text" | "media";
  hasMedia: boolean;
}

/** All server-side checks for a drafted WhatsApp template. `blocked` means it cannot be approved as is. */
export function checkTemplatePlan(i: TemplatePlanInput): { checks: Check[]; blocked: boolean } {
  const checks: Check[] = [];
  let blocked = false;
  if (i.nameTaken) {
    blocked = true;
    checks.push({ level: "bad", message: "A template with this name already exists — pick a different name." });
  } else {
    checks.push({ level: "ok", message: "This template name is available." });
  }
  if (!["UTILITY", "MARKETING", "AUTHENTICATION"].includes(i.category)) {
    blocked = true;
    checks.push({ level: "bad", message: `"${i.category}" is not a valid category.` });
  } else {
    checks.push({ level: "ok", message: `Category: ${i.category.charAt(0) + i.category.slice(1).toLowerCase()}.` });
  }
  if (!i.body.trim()) {
    blocked = true;
    checks.push({ level: "bad", message: "The message body is empty." });
  } else if (i.body.length > 1024) {
    blocked = true;
    checks.push({ level: "bad", message: `The message body is ${i.body.length} characters — WhatsApp templates allow at most 1024.` });
  }
  if (i.contentType === "media" && !i.hasMedia) {
    blocked = true;
    checks.push({ level: "bad", message: "The prompt implies an attached image/video, but none was actually attached. Attach a file, then plan again." });
  } else if (i.contentType === "media") {
    checks.push({ level: "ok", message: "The attached file will be used as the template's header media." });
  }
  checks.push({ level: "info", message: "Any {{variable}} in the body gets a placeholder sample value here, only to satisfy Twilio's requirement — real values are set wherever this template is actually used." });
  checks.push({ level: "info", message: "Approving this creates the template and immediately submits it to Twilio for WhatsApp's own approval — the same as Create & Submit on the WhatsApp tab. That external review still has to complete before it can be sent." });
  return { checks, blocked };
}

const templateVariableNumbers = (body: string): string[] => Array.from(new Set(Array.from(body.matchAll(/\{\{(\d+)\}\}/g)).map((m) => m[1])));

/** Entry -> WhatsApp message -> exit canvas, the exact {nodes,edges} shape journey-actions.ts / process-journeys.ts already read. */
export function buildJourneyCanvas(t: TemplateInfo) {
  return {
    nodes: [
      { id: "entry", type: "entry", position: { x: 0, y: 0 }, data: { label: "Audience" } },
      { id: "msg1", type: "message", position: { x: 0, y: 140 }, data: { label: t.name, template_id: t.id, template_name: t.name, template_category: t.category, template_body: t.body, variables: {} } },
      { id: "exit", type: "exit", position: { x: 0, y: 280 }, data: { label: "End" } },
    ],
    edges: [
      { id: "e-entry-msg1", source: "entry", target: "msg1" },
      { id: "e-msg1-exit", source: "msg1", target: "exit" },
    ],
  };
}

/** Tool definitions in the OpenAI-compatible shape the Lovable AI gateway accepts. No Meta-ads tool — WhatsApp journeys only. */
export function toolDefinitions(fields: AgentFieldDef[]) {
  const cond = {
    type: "object",
    properties: {
      field: { type: "string", enum: fields.map((f) => f.key) },
      operator: { type: "string", enum: Array.from(new Set(fields.flatMap((f) => f.operators))) },
      value: { type: "string", description: "Dates as YYYY-MM-DD. Numbers as plain digits." },
      value2: { type: "string", description: "Second value for between." },
      values: { type: "array", items: { type: "string" }, description: "For operator is_any_of." },
    },
    required: ["field", "operator"],
  };
  const fn = (name: string, description: string, parameters: Record<string, unknown>) => ({ type: "function", function: { name, description, parameters } });
  return [
    fn("build_filter", "Set the extra filter conditions for the audience, on top of the filters already applied in the table. Returns how many records then match. Call once with every condition.", { type: "object", properties: { conditions: { type: "array", items: cond } }, required: ["conditions"] }),
    fn("get_template", "Look up a synced WhatsApp template by exact name. Returns status, category and required variables, or an error listing valid names.", { type: "object", properties: { name: { type: "string" } }, required: ["name"] }),
    fn("propose_journey", "Propose a WhatsApp journey: send the template to the audience at start_iso. Call after get_template.", { type: "object", properties: { template: { type: "string" }, start_iso: { type: "string", description: "YYYY-MM-DDTHH:MM in IST, 24-hour" }, label: { type: "string", description: "How the user phrased the start, e.g. next Monday" } }, required: ["template", "start_iso", "label"] }),
    fn("ask_user", "Ask the user one short clarifying question when the template, start day, audience object, or intent is missing or ambiguous (including any request for Meta/Facebook ads, which this agent does not support yet). Stop after calling this.", { type: "object", properties: { question: { type: "string" } }, required: ["question"] }),
    fn("draft_whatsapp_template", "Draft a brand-new WhatsApp template to create and submit for WhatsApp approval. Call this instead of build_filter/get_template/propose_journey when the user asks to create, draft or make a new template (not to send an existing one to an audience). Pick the category yourself.", {
      type: "object",
      properties: {
        name: { type: "string", description: "Lowercase letters, digits and underscores only, e.g. staging_quickapp_welcome. No prefix." },
        category: { type: "string", enum: ["UTILITY", "MARKETING", "AUTHENTICATION"], description: "UTILITY for account/order/service/transactional info; MARKETING for promotions, offers, re-engagement; AUTHENTICATION for one-time passcodes/verification codes only." },
        language: { type: "string", description: "BCP-47 code, 'en' or 'hi'. Default 'en' if not specified." },
        body: { type: "string", description: "The exact message text the recipient will see. Use {{variable_name}} only if the user explicitly asks for personalization; otherwise plain text." },
      },
      required: ["name", "category", "body"],
    }),
    fn("note_followup", "Record a short, plain-language follow-up step for something the prompt also asked for but that cannot be done as part of this same plan yet (most commonly: a journey that would send a template this same prompt just drafted, which still needs WhatsApp's own approval first). Call this alongside the tool for whatever you CAN complete now, in the same turn. Do not call it for anything you can already fully plan and validate yourself.", {
      type: "object",
      properties: {
        description: { type: "string", description: "One plain sentence describing the deferred step and why it's deferred, e.g. 'Create a journey to Retailers with revenue above ₹50,000, sending this template, once WhatsApp approves it.'" },
      },
      required: ["description"],
    }),
  ];
}

export function buildPlannerPrompt(opts: { object: AgentObjectKey; fields: AgentFieldDef[]; prompt: string; currentFilters: string[]; templates: string[]; now: Date; settings: AgentSettings; hasAttachment: boolean }): string {
  const { iso, weekday, next14 } = istDateParts(opts.now);
  const fieldsText = opts.fields.map((f) => `${f.key} (${f.label}, ${f.type}${f.picklistValues ? `: ${f.picklistValues.join("|")}` : ""})`).join("; ");
  return [
    "You plan WhatsApp marketing journeys for a field-sales/distribution company, and can also draft brand-new WhatsApp templates for later use. You act ONLY by calling the provided tools; never describe a plan in prose. You cannot create Meta/Facebook ad campaigns — if asked, call ask_user to say so.",
    `Today is ${weekday} ${iso} (IST). The next 14 days: ${next14}.`,
    `The object is ${OBJECT_LABELS[opts.object]}. Fields: ${fieldsText}.`,
    `Filters already applied in the table (do not repeat them): ${opts.currentFilters.length ? opts.currentFilters.join("; ") : "none"}.`,
    `Synced WhatsApp templates: ${opts.templates.length ? opts.templates.join(", ") : "none"}.`,
    `Send window is ${opts.settings.send_window_start}:00 to ${opts.settings.send_window_end}:00 IST.`,
    opts.hasAttachment
      ? "A media file is attached and will be used as the template's header automatically — don't reference it as text in the body."
      : "No media file is attached.",
    "Rules: (1) If the request is to create/draft a brand-new WhatsApp template (not to send an existing one), call draft_whatsapp_template instead of build_filter/get_template/propose_journey. (2) Otherwise call build_filter once with every extra condition the request implies; skip it if there are none. (3) Call get_template with the exact template name, then propose_journey with start_iso as YYYY-MM-DDTHH:MM in IST on 24-hour time (10:00 if no time is given). (4) If the request also implies a next step that cannot be completed yet — most commonly sending the template you were just asked to draft, which isn't approved yet — call note_followup with one plain sentence describing it, in the SAME turn as draft_whatsapp_template, instead of trying to call build_filter/get_template/propose_journey for it. (5) If the template name, start day, or new-template details are missing or unclear, call ask_user with one short question. (6) If a tool returns an error, fix the call. Never invent template names or field names. After the tools, reply with one short sentence.",
    `Request: ${JSON.stringify(opts.prompt)}`,
  ].join("\n");
}
