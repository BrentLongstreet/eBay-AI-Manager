import { chooseCheapest, parseAvailable, recordsOf, type ChosenNumber } from "./choose-number";
import {
  parseAssignments,
  parseBrands,
  parseCampaigns,
  type AssignmentRecord,
  type BrandRecord,
  type CampaignRecord,
  type ComplianceSnapshot,
} from "./compliance";

export const TELNYX_ORIGIN = "https://api.telnyx.com/v2";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class TelnyxError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "TelnyxError";
    this.status = status;
  }
}

export function telnyxKey(): string | null {
  const key = process.env.TELNYX_API_KEY?.trim() ?? "";
  return key === "" ? null : key;
}

export function scrub(value: string): string {
  return value.replace(/Bearer\s+\S+/gi, "Bearer [redacted]").slice(0, 400);
}

export function telnyxMessage(body: unknown, fallback: string): string {
  if (!body || typeof body !== "object") return fallback;
  const errors = (body as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return fallback;
  const parts = errors.slice(0, 3).flatMap((error) => {
    if (!error || typeof error !== "object") return [];
    const record = error as { title?: unknown; detail?: unknown; code?: unknown };
    const title = typeof record.title === "string" ? record.title : "";
    const detail = typeof record.detail === "string" ? record.detail : "";
    const code = typeof record.code === "string" || typeof record.code === "number" ? String(record.code) : "";
    const line = [code, title, detail].filter(Boolean).join(" ");
    return line ? [line] : [];
  });
  return scrub(parts.join(" ") || fallback);
}

type CallResult = { ok: true; body: unknown } | { ok: false; status: number; message: string };

async function callTelnyx(
  fetchImpl: FetchLike,
  key: string,
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<CallResult> {
  let response: Response;
  try {
    response = await fetchImpl(`${TELNYX_ORIGIN}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    return { ok: false, status: 502, message: "Telnyx could not be reached." };
  }
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = null;
    }
  }
  if (!response.ok) {
    return { ok: false, status: response.status, message: telnyxMessage(body, `Telnyx returned ${response.status}.`) };
  }
  return { ok: true, body };
}

export type OwnedNumber = {
  e164: string;
  telnyxId: string;
};

export async function listOwnedNumbers(fetchImpl: FetchLike, key: string): Promise<OwnedNumber[]> {
  const owned: OwnedNumber[] = [];
  for (let page = 1; page <= 2; page += 1) {
    const result = await callTelnyx(
      fetchImpl,
      key,
      `/phone_numbers?page[size]=50&page[number]=${page}`,
    );
    if (!result.ok) throw new TelnyxError(result.status, result.message);
    const batch = recordsOf(result.body).flatMap((row) => {
      if (!row || typeof row !== "object") return [];
      const record = row as Record<string, unknown>;
      const e164 = typeof record.phone_number === "string" ? record.phone_number : "";
      const telnyxId = typeof record.id === "string" ? record.id : "";
      if (!e164 || !telnyxId) return [];
      return [{ e164, telnyxId }];
    });
    owned.push(...batch);
    if (batch.length < 50) break;
  }
  return owned;
}

export async function loadCompliance(fetchImpl: FetchLike, key: string): Promise<ComplianceSnapshot> {
  const brandResult = await callTelnyx(
    fetchImpl,
    key,
    "/10dlc/brand?entityType=SOLE_PROPRIETOR&recordsPerPage=20&page=1",
  );
  if (!brandResult.ok) throw new TelnyxError(brandResult.status, brandResult.message);
  const brands: BrandRecord[] = parseBrands(brandResult.body);
  const campaigns: CampaignRecord[] = [];
  for (const brand of brands.slice(0, 5)) {
    const campaignResult = await callTelnyx(
      fetchImpl,
      key,
      `/10dlc/campaign?brandId=${encodeURIComponent(brand.brandId)}&recordsPerPage=20&page=1`,
    );
    if (!campaignResult.ok) throw new TelnyxError(campaignResult.status, campaignResult.message);
    campaigns.push(...parseCampaigns(campaignResult.body));
  }
  const assignments: AssignmentRecord[] = [];
  for (let page = 1; page <= 2; page += 1) {
    const assignmentResult = await callTelnyx(
      fetchImpl,
      key,
      `/10dlc/phone_number_campaigns?recordsPerPage=50&page=${page}`,
    );
    if (!assignmentResult.ok) throw new TelnyxError(assignmentResult.status, assignmentResult.message);
    const batch = parseAssignments(assignmentResult.body);
    assignments.push(...batch);
    if (batch.length < 50) break;
  }
  return { brands, campaigns, assignments };
}

export async function purchaseCheapestNumber(
  fetchImpl: FetchLike,
  key: string,
): Promise<ChosenNumber & { telnyxId: string }> {
  const search = new URLSearchParams();
  search.append("filter[country_code]", "US");
  search.append("filter[phone_number_type]", "local");
  search.append("filter[features][]", "sms");
  search.append("filter[limit]", "40");
  search.append("filter[best_effort]", "false");
  const found = await callTelnyx(fetchImpl, key, `/available_phone_numbers?${search.toString()}`);
  if (!found.ok) throw new TelnyxError(found.status, found.message);
  const chosen = chooseCheapest(parseAvailable(found.body));
  if (!chosen.ok) throw new TelnyxError(409, chosen.reason);

  const orderBody = { phone_numbers: [{ phone_number: chosen.number.phoneNumber }] };
  const ordered = await callTelnyx(fetchImpl, key, "/number_orders", { method: "POST", body: orderBody });
  if (!ordered.ok) throw new TelnyxError(ordered.status, ordered.message);

  const telnyxId = await resolveNumberId(fetchImpl, key, chosen.number.phoneNumber, ordered.body);
  return { ...chosen.number, telnyxId };
}

async function resolveNumberId(
  fetchImpl: FetchLike,
  key: string,
  phoneNumber: string,
  orderBody: unknown,
): Promise<string> {
  const fromOrder = numberIdFromOrder(orderBody, phoneNumber);
  if (fromOrder) return fromOrder;
  const listed = await callTelnyx(
    fetchImpl,
    key,
    `/phone_numbers?filter[phone_number]=${encodeURIComponent(phoneNumber)}`,
  );
  if (listed.ok) {
    const match = recordsOf(listed.body).find((row) => {
      if (!row || typeof row !== "object") return false;
      return (row as { phone_number?: unknown }).phone_number === phoneNumber;
    }) as { id?: unknown } | undefined;
    if (match && typeof match.id === "string" && match.id) return match.id;
  }
  const orderId = orderRecordId(orderBody);
  if (orderId) return orderId;
  throw new TelnyxError(502, "Telnyx accepted the search but did not return a number id.");
}

function numberIdFromOrder(body: unknown, phoneNumber: string): string | null {
  if (!body || typeof body !== "object") return null;
  const data = (body as { data?: unknown }).data;
  if (!data || typeof data !== "object") return null;
  const numbers = (data as { phone_numbers?: unknown }).phone_numbers;
  if (!Array.isArray(numbers)) return null;
  for (const item of numbers) {
    if (!item || typeof item !== "object") continue;
    const record = item as { phone_number?: unknown; id?: unknown };
    if (record.phone_number === phoneNumber && typeof record.id === "string" && record.id) return record.id;
  }
  return null;
}

function orderRecordId(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const data = (body as { data?: unknown }).data;
  if (!data || typeof data !== "object") return null;
  const id = (data as { id?: unknown }).id;
  return typeof id === "string" && id ? id : null;
}

export type InboundHit = {
  id: string;
  sender: string;
  body: string;
  receivedAt: string;
};

export async function listInboundMessages(fetchImpl: FetchLike, key: string, e164: string): Promise<InboundHit[]> {
  const params = new URLSearchParams();
  params.append("filter[record_type]", "messaging");
  params.append("filter[direction]", "inbound");
  params.append("filter[cld]", e164);
  params.append("filter[date_range]", "last_30_days");
  params.append("page[size]", "20");
  params.append("sort", "-created_at");
  const listed = await callTelnyx(fetchImpl, key, `/detail_records?${params.toString()}`);
  if (!listed.ok) throw new TelnyxError(listed.status, listed.message);
  const hits = recordsOf(listed.body).flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const record = row as Record<string, unknown>;
    const id = typeof record.uuid === "string" ? record.uuid : typeof record.id === "string" ? record.id : "";
    const sender = typeof record.cli === "string" ? record.cli : "";
    const receivedAt = typeof record.created_at === "string" ? record.created_at : "";
    if (!id || !sender || !receivedAt) return [];
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(id)) return [];
    return [{ id, sender, receivedAt }];
  });
  const messages: InboundHit[] = [];
  for (const hit of hits.slice(0, 20)) {
    const detail = await callTelnyx(fetchImpl, key, `/messages/${encodeURIComponent(hit.id)}`);
    const body = detail.ok ? messageText(detail.body) : "";
    messages.push({ ...hit, body });
  }
  return messages;
}

function messageText(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const data = (body as { data?: unknown }).data;
  const source = data && typeof data === "object" ? (data as Record<string, unknown>) : (body as Record<string, unknown>);
  return typeof source.text === "string" ? source.text : "";
}

export type SendResult = { ok: true; id: string } | { ok: false; status: number; error: string };

export async function deliverSms(
  fetchImpl: FetchLike,
  key: string,
  from: string,
  to: string,
  text: string,
  allowed: boolean,
): Promise<SendResult> {
  if (!allowed) {
    return { ok: false, status: 409, error: "Sending is off until sole-proprietor 10DLC is approved and this number is assigned." };
  }
  const result = await callTelnyx(fetchImpl, key, "/messages", {
    method: "POST",
    body: { from, to, text, type: "SMS" },
  });
  if (!result.ok) return { ok: false, status: result.status, error: result.message };
  const data = result.body && typeof result.body === "object" ? (result.body as { data?: { id?: unknown } }).data : undefined;
  const id = data && typeof data.id === "string" ? data.id : "";
  return { ok: true, id };
}
