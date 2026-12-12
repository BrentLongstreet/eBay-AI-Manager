const TOLL_FREE_NPA = new Set(["800", "833", "844", "855", "866", "877", "888", "822"]);
export const LOCAL_NUMBER_USD = "1.15";

export type AvailableNumber = {
  phoneNumber: string;
  sms: boolean;
  addressRequirements: string;
};

export function chooseLocalNumber(
  candidates: AvailableNumber[],
): { ok: true; number: { phoneNumber: string; monthlyCost: string } } | { ok: false; reason: string } {
  const eligible = candidates.filter((candidate) => candidate.sms && isUsLocal(candidate.phoneNumber));
  if (eligible.length === 0) {
    return { ok: false, reason: "Twilio returned no US local number that can send and receive SMS." };
  }
  eligible.sort((a, b) => addressRank(a) - addressRank(b) || a.phoneNumber.localeCompare(b.phoneNumber));
  return { ok: true, number: { phoneNumber: eligible[0].phoneNumber, monthlyCost: LOCAL_NUMBER_USD } };
}

export function parseAvailable(body: unknown): AvailableNumber[] {
  if (!body || typeof body !== "object") return [];
  const rows = (body as { available_phone_numbers?: unknown }).available_phone_numbers;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const record = row as Record<string, unknown>;
    const phoneNumber = typeof record.phone_number === "string" ? record.phone_number : "";
    if (!phoneNumber) return [];
    const capabilities = record.capabilities;
    const sms = capabilities && typeof capabilities === "object"
      ? (capabilities as { sms?: unknown; SMS?: unknown }).sms === true || (capabilities as { SMS?: unknown }).SMS === true
      : false;
    const addressRequirements = typeof record.address_requirements === "string" ? record.address_requirements : "";
    return [{ phoneNumber, sms, addressRequirements }];
  });
}

function isUsLocal(phoneNumber: string): boolean {
  if (!/^\+1[2-9]\d{9}$/.test(phoneNumber)) return false;
  return !TOLL_FREE_NPA.has(phoneNumber.slice(2, 5));
}

function addressRank(candidate: AvailableNumber): number {
  return candidate.addressRequirements === "none" || candidate.addressRequirements === "" ? 0 : 1;
}
