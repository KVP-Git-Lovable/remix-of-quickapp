import { assertEquals, assertMatch, assertStrictEquals } from "jsr:@std/assert@1";
import { smsSender } from "./portalSms.ts";

const settings = (s: Record<string, string>) => (name: string) => s[name];
const never = () => { throw new Error("must not be called"); };

Deno.test("no sender while none is set up, or MSG91 is only half set up", () => {
  for (const s of [{}, { PORTAL_SMS_SENDER: "other" }, { PORTAL_SMS_SENDER: "msg91", MSG91_AUTHKEY: "k" }]) {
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
