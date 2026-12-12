import { chooseLocalNumber, parseAvailable } from "./choose-number";
import { evaluateSend, type SendDecision, type TwilioCompliance } from "./compliance";

const API_ORIGIN = "https://api.twilio.com";
const MESSAGING_ORIGIN = "https://messaging.twilio.com";
const MESSAGING_SERVICE_SID = /^MG[0-9a-fA-F]{32}$/;

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type TwilioAuth = {
  accountSid: string;
  authToken: string;
};

export class TwilioError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "TwilioError";
    this.status = status;
  }
}

export function twilioAuth(): TwilioAuth | null {
  const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim() ?? "";
  const authToken = process.env.TWILIO_AUTH_TOKEN?.trim() ?? "";
  if (!/^AC[0-9a-fA-F]{32}$/.test(accountSid) || authToken === "") return null;
  return { accountSid, authToken };
}

export function scrub(value: string, secret = ""): string {
  const hidden = secret === "" ? value : value.split(secret).join("[redacted]");
  return hidden.replace(/Basic\s+\S+/gi, "Basic [redacted]").replace(/Bearer\s+\S+/gi, "Bearer [redacted]").slice(0, 400);
}

type CallResult = { ok: true; body: unknown } | { ok: false; status: number; message: string };

async function callTwilio(
  fetchImpl: FetchLike,
  auth: TwilioAuth,
  url: string,
  init?: { method?: string; form?: Record<string, string> },
): Promise<CallResult> {
  const headers: Record<string, string> = {
    Authorization: `Basic ${Buffer.from(`${auth.accountSid}:${auth.authToken}`).toString("base64")}`,
    Accept: "application/json",
  };
  let body: string | undefined;
  if (init?.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(init.form).toString();
  }
  let response: Response;
  try {
    response = await fetchImpl(url, { method: init?.method ?? "GET", headers, body });
  } catch {
    return { ok: false, status: 502, message: "Twilio could not be reached." };
  }
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    return { ok: false, status: response.status, message: twilioMessage(parsed, auth.authToken, response.status) };
  }
  return { ok: true, body: parsed };
}

function twilioMessage(body: unknown, secret: string, status: number): string {
  if (!body || typeof body !== "object") return `Twilio returned ${status}.`;
  const record = body as { message?: unknown; code?: unknown };
  const code = typeof record.code === "number" || typeof record.code === "string" ? String(record.code) : "";
  const message = typeof record.message === "string" ? record.message : "";
  return scrub([code, message].filter(Boolean).join(" ") || `Twilio returned ${status}.`, secret);
}

function accountUrl(auth: TwilioAuth, path: string): string {
  return `${API_ORIGIN}/2010-04-01/Accounts/${auth.accountSid}${path}`;
}

export type OwnedNumber = { e164: string; sid: string };

export async function listOwnedNumbers(fetchImpl: FetchLike, auth: TwilioAuth): Promise<OwnedNumber[]> {
  const owned: OwnedNumber[] = [];
  for (let page = 0; page < 2; page += 1) {
    const result = await callTwilio(
      fetchImpl,
      auth,
      `${accountUrl(auth, "/IncomingPhoneNumbers.json")}?PageSize=50&Page=${page}`,
    );
    if (!result.ok) throw new TwilioError(result.status, result.message);
    const batch = arrayField(result.body, "incoming_phone_numbers").flatMap(readOwned);
    owned.push(...batch);
    if (batch.length < 50) break;
  }
  return owned;
}

export async function loadCompliance(fetchImpl: FetchLike, auth: TwilioAuth): Promise<TwilioCompliance> {
  const brands = await callTwilio(fetchImpl, auth, `${MESSAGING_ORIGIN}/v1/a2p/BrandRegistrations?PageSize=20`);
  if (!brands.ok) throw new TwilioError(brands.status, brands.message);
  const approvedBrandSids = arrayField(brands.body, "data")
    .map((row) => ({ sid: text(row, "sid"), status: text(row, "status") }))
    .filter((row) => row.sid && row.status === "APPROVED")
    .map((row) => row.sid);
  const approved = new Set(approvedBrandSids);

  const services = await callTwilio(fetchImpl, auth, `${MESSAGING_ORIGIN}/v1/Services?PageSize=20`);
  if (!services.ok) throw new TwilioError(services.status, services.message);
  const serviceSids = arrayField(services.body, "services")
    .concat(arrayField(services.body, "data"))
    .map((row) => text(row, "sid"))
    .filter((sid) => MESSAGING_SERVICE_SID.test(sid))
    .slice(0, 5);

  const ready = new Set<string>();
  let verifiedCampaignCount = 0;
  for (const serviceSid of serviceSids) {
    const campaigns = await callTwilio(
      fetchImpl,
      auth,
      `${MESSAGING_ORIGIN}/v1/Services/${serviceSid}/Compliance/Usa2p?PageSize=20`,
    );
    if (!campaigns.ok) {
      if (campaigns.status === 404) continue;
      throw new TwilioError(campaigns.status, campaigns.message);
    }
    const verified = arrayField(campaigns.body, "data")
      .concat(arrayField(campaigns.body, "compliance"))
      .concat(arrayField(campaigns.body, "us_app_to_person"))
      .some((row) => text(row, "campaign_status") === "VERIFIED" && approved.has(text(row, "brand_registration_sid")));
    if (!verified) continue;
    verifiedCampaignCount += 1;
    const numbers = await callTwilio(
      fetchImpl,
      auth,
      `${MESSAGING_ORIGIN}/v1/Services/${serviceSid}/PhoneNumbers?PageSize=50`,
    );
    if (!numbers.ok) {
      if (numbers.status === 404) continue;
      throw new TwilioError(numbers.status, numbers.message);
    }
    for (const row of arrayField(numbers.body, "phone_numbers").concat(arrayField(numbers.body, "data"))) {
      const sid = text(row, "sid") || text(row, "phone_number_sid");
      if (sid.startsWith("PN")) ready.add(sid);
    }
  }
  return { approvedBrandSids, verifiedCampaignCount, readyNumberSids: [...ready] };
}

export function messagingFor(sid: string, compliance: TwilioCompliance): { messaging: "off" | "ready"; messagingDetail: string } {
  const decision = evaluateSend(sid, compliance);
  if (decision.ok) {
    return { messaging: "ready", messagingDetail: "A2P 10DLC is approved and this number is on that campaign's messaging service." };
  }
  return { messaging: "off", messagingDetail: decision.reason };
}

export async function purchaseCheapestNumber(
  fetchImpl: FetchLike,
  auth: TwilioAuth,
): Promise<{ phoneNumber: string; sid: string; monthlyCost: string }> {
  const found = await callTwilio(
    fetchImpl,
    auth,
    `${accountUrl(auth, "/AvailablePhoneNumbers/US/Local.json")}?SmsEnabled=true&PageSize=20`,
  );
  if (!found.ok) throw new TwilioError(found.status, found.message);
  const chosen = chooseLocalNumber(parseAvailable(found.body));
  if (!chosen.ok) throw new TwilioError(409, chosen.reason);
  const ordered = await callTwilio(fetchImpl, auth, accountUrl(auth, "/IncomingPhoneNumbers.json"), {
    method: "POST",
    form: { PhoneNumber: chosen.number.phoneNumber },
  });
  if (!ordered.ok) throw new TwilioError(ordered.status, ordered.message);
  const sid = text(recordData(ordered.body), "sid");
  const phone = text(recordData(ordered.body), "phone_number") || chosen.number.phoneNumber;
  if (!sid.startsWith("PN")) throw new TwilioError(502, "Twilio accepted the purchase but did not return a number id.");
  return { phoneNumber: phone, sid, monthlyCost: chosen.number.monthlyCost };
}

export type InboundHit = { id: string; sender: string; body: string; receivedAt: string };

export async function listInboundMessages(fetchImpl: FetchLike, auth: TwilioAuth, e164: string): Promise<InboundHit[]> {
  const listed = await callTwilio(
    fetchImpl,
    auth,
    `${accountUrl(auth, "/Messages.json")}?To=${encodeURIComponent(e164)}&PageSize=20`,
  );
  if (!listed.ok) throw new TwilioError(listed.status, listed.message);
  return arrayField(listed.body, "messages")
    .flatMap((row) => {
      const direction = text(row, "direction");
      if (direction !== "inbound") return [];
      const id = text(row, "sid");
      const sender = text(row, "from");
      const receivedAt = text(row, "date_sent") || text(row, "date_created");
      if (!id.startsWith("SM") && !id.startsWith("MM")) return [];
      if (!sender || !receivedAt) return [];
      return [{ id, sender, body: text(row, "body"), receivedAt }];
    })
    .slice(0, 20);
}

export type SendResult = { ok: true; id: string } | { ok: false; status: number; error: string };

export async function deliverSms(
  fetchImpl: FetchLike,
  auth: TwilioAuth,
  from: string,
  to: string,
  text: string,
  decision: SendDecision,
): Promise<SendResult> {
  if (!decision.ok) return { ok: false, status: 409, error: decision.reason };
  const result = await callTwilio(fetchImpl, auth, accountUrl(auth, "/Messages.json"), {
    method: "POST",
    form: { From: from, To: to, Body: text },
  });
  if (!result.ok) return { ok: false, status: result.status, error: result.message };
  return { ok: true, id: textField(recordData(result.body), "sid") };
}

function readOwned(row: unknown): OwnedNumber[] {
  const e164 = text(row, "phone_number");
  const sid = text(row, "sid");
  if (!e164 || !sid.startsWith("PN")) return [];
  return [{ e164, sid }];
}

function arrayField(body: unknown, key: string): unknown[] {
  if (!body || typeof body !== "object") return [];
  const value = (body as Record<string, unknown>)[key];
  return Array.isArray(value) ? value : [];
}

function recordData(body: unknown): unknown {
  return body;
}

function text(row: unknown, key: string): string {
  if (!row || typeof row !== "object") return "";
  const value = (row as Record<string, unknown>)[key];
  return typeof value === "string" ? value.trim() : "";
}

function textField(row: unknown, key: string): string {
  return text(row, key);
}
