// Sends the login codes of the customer portal.
//
// Who sends is the secret PORTAL_SMS_SENDER:
//   msg91    a real SMS through MSG91. Needs MSG91_AUTHKEY and
//            PORTAL_SMS_TEMPLATE_ID, a template with the variable ##otp##.
//   twilio   a real SMS through Twilio, with the account the app already uses for
//            WhatsApp (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN). Needs a sender in
//            PORTAL_SMS_FROM: a Twilio number that can send SMS, a sender name,
//            or a messaging service (MG...). Without it, the number of the
//            password reset SMS is used (TWILIO_FROM_NUMBER, TWILIO_PHONE_NUMBER).
//   pretend  nothing is sent. The message goes into a database table that
//            only the project's owners can read, for ten minutes. For tests:
//            the code is never part of an answer and never in the log, so
//            leaving this on in a live project lets nobody in.
//   (empty)  codes are switched off and the login says so.
//
// To add another service, write a sender and give it a name here.

/** Returns the reason when the message could not be handed over, never the number or the code. */
export type SmsSender = (mobile: string, code: string) => Promise<string | null>;

/** One SMS part: at most 160 characters, plain letters only. Longer or with other signs, each SMS costs double. */
export const codeMessage = (code: string) => `${code} is your login code for the shop portal. It works for 5 minutes. Do not share it.`;

type Settings = (name: string) => string | undefined;
type KeepPretendSms = (mobile: string, message: string) => Promise<string | null>;

function msg91(authkey: string, template: string): SmsSender {
  return async (mobile, code) => {
    const res = await fetch("https://control.msg91.com/api/v5/flow", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", authkey },
      body: JSON.stringify({ template_id: template, short_url: "0", recipients: [{ mobiles: `91${mobile}`, otp: code }] }),
      signal: AbortSignal.timeout(10_000),
    });
    const answer = await res.json().catch(() => null);
    return res.ok && answer?.type === "success" ? null : `MSG91 answered ${res.status} ${answer?.type ?? ""}`.trim();
  };
}

function twilio(account: string, token: string, from: string): SmsSender {
  return async (mobile, code) => {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${account}/Messages.json`, {
      method: "POST",
      headers: { authorization: `Basic ${btoa(`${account}:${token}`)}` },
      body: new URLSearchParams({
        To: `+91${mobile}`,
        [/^MG[0-9a-f]{32}$/i.test(from) ? "MessagingServiceSid" : "From"]: from,
        Body: codeMessage(code),
        ValidityPeriod: "300", // not sent late: the code works for 5 minutes
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return null;
    // Twilio's own text can name the number, so only its error code is passed on.
    const problem = Number((await res.json().catch(() => null))?.code) || "";
    return `Twilio answered ${res.status} ${problem}`.trim();
  };
}

/** The sender that is set up, or null while there is none. */
export function smsSender(get: Settings, keepPretendSms: KeepPretendSms): SmsSender | null {
  const setting = (name: string) => (get(name) ?? "").trim();
  switch (setting("PORTAL_SMS_SENDER").toLowerCase()) {
    case "msg91": {
      const [authkey, template] = [setting("MSG91_AUTHKEY"), setting("PORTAL_SMS_TEMPLATE_ID")];
      return authkey && template ? msg91(authkey, template) : null;
    }
    case "twilio": {
      const [account, token] = [setting("TWILIO_ACCOUNT_SID"), setting("TWILIO_AUTH_TOKEN")];
      const from = setting("PORTAL_SMS_FROM") || setting("TWILIO_FROM_NUMBER") || setting("TWILIO_PHONE_NUMBER");
      return account && token && from ? twilio(account, token, from) : null;
    }
    case "pretend":
      return (mobile, code) => keepPretendSms(mobile, codeMessage(code));
    default:
      return null;
  }
}
