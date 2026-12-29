// Pure port of src/lib/whatsappVariables.ts's friendly-variable transform — edge functions
// can't import frontend TS, so this duplicates that exact logic (extractFriendlyVariables /
// transformFriendlyToTwilio / buildStoredBody) rather than reaching across the Deno/Vite
// boundary. Keep in sync with the frontend file if that logic ever changes.

/** Friendly variable names ("retailer_name") in order of first appearance. Numeric {{1}} placeholders are ignored. */
export function extractFriendlyVariables(body: string): string[] {
  const matches = body.matchAll(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g);
  const seen: string[] = [];
  for (const m of matches) {
    if (!seen.includes(m[1])) seen.push(m[1]);
  }
  return seen;
}

/** Converts a friendly body to Twilio numeric placeholders and returns the {{N}}->name mapping. */
export function transformFriendlyToTwilio(body: string): { twilioBody: string; mapping: Record<string, string> } {
  const vars = extractFriendlyVariables(body);
  const mapping: Record<string, string> = {};
  let twilioBody = body;
  vars.forEach((name, idx) => {
    const num = String(idx + 1);
    mapping[num] = name;
    twilioBody = twilioBody.split(`{{${name}}}`).join(`{{${num}}}`);
  });
  return { twilioBody, mapping };
}

/** Numeric Twilio body + a hidden <!--vars:{...}--> marker — the exact shape whatsapp_templates.body stores. */
export function buildStoredBody(friendlyBody: string): { storedBody: string; twilioBody: string; mapping: Record<string, string> } {
  const { twilioBody, mapping } = transformFriendlyToTwilio(friendlyBody);
  const hasMapping = Object.keys(mapping).length > 0;
  const storedBody = hasMapping ? `${twilioBody}\n<!--vars:${JSON.stringify(mapping)}-->` : twilioBody;
  return { storedBody, twilioBody, mapping };
}

// Fallback sample values for an agent-drafted template's variables — purely to satisfy
// Twilio's "every variable needs a sample" requirement at draft time, same as a human
// typing a throwaway sample today. Mirrors the friendly-variable labels catalogued in
// src/lib/whatsappVariables.ts's VARIABLE_REGISTRY.
const KNOWN_SAMPLES: Record<string, string> = {
  retailer_name: "Sample Retailer", retailer_phone: "9999999999", retailer_category: "Pharmacy",
  order_id: "Sample Order ID", order_total: "1000", order_status: "Delivered", order_date: "1 Jan 2026",
  company_name: "Sample Company", rep_name: "Sample Rep",
  distributor_name: "Sample Distributor", distributor_phone: "9999999999", distributor_state: "Karnataka",
  event_lead_name: "Sample Event Lead", event_lead_phone: "9999999999",
  lead_name: "Sample Lead", lead_company_name: "Sample Company", lead_phone: "9999999999", lead_status: "New",
};

export function defaultSampleForVariable(name: string): string {
  return KNOWN_SAMPLES[name] ?? "Sample Value";
}
