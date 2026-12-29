import { assertEquals, assertMatch, assertStrictEquals } from "jsr:@std/assert@1";
import { codeMessage, smsSender } from "./portalSms.ts";

const settings = (s: Record<string, string>) => (name: string) => s[name];
const never = () => { throw new Error("must not be called"); };

Deno.test("no sender while none is set up, or one is only half set up", () => {
  for (const s of [{}, { PORTAL_SMS_SENDER: "other" }, { PORTAL_SMS_SENDER: "msg91", MSG91_AUTHKEY: "k" }, { PORTAL_SMS_SENDER: "twilio", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t" }]) {
    assertStrictEquals(smsSender(settings(s), never), null);
  }
});

Deno.test("the pretend sender keeps the message and reaches no network", async () => {
  const kept: string[][] = [];
  const real = globalThis.fetch;
  globalThis.fetch = never as typeof fetch;
  try {
    const send = smsSender(settings({ PORTAL_SMS_SENDER: "pretend" }), (...m) => { kept.push(m); return Promise.resolve(null); })!;
    assertStrictEquals(await send("9000000001", "123456"), null);
  } finally { globalThis.fetch = real; }
  assertStrictEquals(kept[0][0], "9000000001");
  assertMatch(kept[0][1], /^123456 /);
});

Deno.test("MSG91 gets the number with 91 and the code; a refusal never names either", async () => {
  const real = globalThis.fetch;
  let asked: unknown;
  const answers = [{ type: "success" }, { type: "error", message: "bad number 9000000001" }];
  globalThis.fetch = ((_: string, o: RequestInit) => { asked = JSON.parse(String(o.body)); return Promise.resolve(Response.json(answers.shift())); }) as typeof fetch;
  try {
    const send = smsSender(settings({ PORTAL_SMS_SENDER: "msg91", MSG91_AUTHKEY: "k", PORTAL_SMS_TEMPLATE_ID: "t" }), never)!;
    assertStrictEquals(await send("9000000001", "123456"), null);
    assertEquals(asked, { template_id: "t", short_url: "0", recipients: [{ mobiles: "919000000001", otp: "123456" }] });
    assertStrictEquals(await send("9000000001", "123456"), "MSG91 answered 200 error");
  } finally { globalThis.fetch = real; }
});

Deno.test("the message fits in one SMS part", () => {
  assertMatch(codeMessage("123456"), /^[A-Za-z0-9 .,]{1,160}$/);
});

Deno.test("Twilio gets the number, the sender and the message; a refusal names only its error code", async () => {
  const real = globalThis.fetch;
  const asked: { url: string; auth: string | null; body: Record<string, string> }[] = [];
  const answers = [Response.json({ sid: "SM1", status: "queued" }, { status: 201 }), Response.json({ sid: "SM2" }, { status: 201 }),
    Response.json({ code: 21408, message: "Permission to send an SMS has not been enabled for the region indicated by the 'To' number: +919000000001" }, { status: 400 }), new Response("busy", { status: 503 })];
  globalThis.fetch = ((url: string, o: RequestInit) => {
    asked.push({ url, auth: new Headers(o.headers).get("authorization"), body: Object.fromEntries(o.body as URLSearchParams) });
    return Promise.resolve(answers.shift()!);
  }) as typeof fetch;
  const account = { PORTAL_SMS_SENDER: "twilio", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TWILIO_PHONE_NUMBER: "+14155550000" };
  const service = "MG" + "0a".repeat(16);
  try {
    const send = smsSender(settings(account), never)!;
    assertStrictEquals(await send("9000000001", "123456"), null);
    assertEquals(asked[0], {
      url: "https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json", auth: `Basic ${btoa("AC1:t")}`,
      body: { To: "+919000000001", From: "+14155550000", Body: codeMessage("123456"), ValidityPeriod: "300" },
    });
    await smsSender(settings({ ...account, PORTAL_SMS_FROM: service }), never)!("9000000001", "123456");
    assertEquals([asked[1].body.MessagingServiceSid, asked[1].body.From], [service, undefined]);
    assertStrictEquals(await send("9000000001", "123456"), "Twilio answered 400 21408");
    assertStrictEquals(await send("9000000001", "123456"), "Twilio answered 503");
  } finally { globalThis.fetch = real; }
});
