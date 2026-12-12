const TOLL_FREE_NPA = new Set(["800", "833", "844", "855", "866", "877", "888", "822"]);
const MAX_BASE_MONTHLY = 1;

export type AvailableNumber = {
  phoneNumber: string;
  monthlyCost: number;
  upfrontCost: number;
  features: string[];
};

export type ChosenNumber = {
  phoneNumber: string;
  monthlyCost: string;
  baseMonthly: number;
};

export function chooseCheapest(candidates: AvailableNumber[]): { ok: true; number: ChosenNumber } | { ok: false; reason: string } {
  const eligible = candidates.filter((candidate) => {
    if (!candidate.features.includes("sms")) return false;
    if (!isUsLocal(candidate.phoneNumber)) return false;
    return Number.isFinite(candidate.monthlyCost) && candidate.monthlyCost <= MAX_BASE_MONTHLY;
  });
  if (eligible.length === 0) {
    const priced = candidates
      .filter((candidate) => candidate.features.includes("sms") && isUsLocal(candidate.phoneNumber))
      .map((candidate) => candidate.monthlyCost)
      .filter((cost) => Number.isFinite(cost));
    if (priced.length === 0) {
      return { ok: false, reason: "Telnyx returned no US local number that can send and receive SMS." };
    }
    const cheapest = Math.min(...priced);
    return {
      ok: false,
      reason: `The cheapest US local SMS number Telnyx returned is $${cheapest.toFixed(2)} per month before the SMS add-on, above the $1.00 rental this desk will buy.`,
    };
  }
  eligible.sort((a, b) => a.monthlyCost - b.monthlyCost || a.upfrontCost - b.upfrontCost || a.phoneNumber.localeCompare(b.phoneNumber));
  const chosen = eligible[0];
  const allIn = chosen.monthlyCost + 0.1;
  return {
    ok: true,
    number: {
      phoneNumber: chosen.phoneNumber,
      monthlyCost: allIn.toFixed(2),
      baseMonthly: chosen.monthlyCost,
    },
  };
}

export function parseAvailable(body: unknown): AvailableNumber[] {
  const rows = recordsOf(body);
  const parsed: AvailableNumber[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const phoneNumber = stringField(record, "phone_number");
    const cost = record.cost_information;
    const monthlyCost = money(cost, "monthly_cost");
    const upfrontCost = money(cost, "upfront_cost") ?? 0;
    if (!phoneNumber || monthlyCost === null) continue;
    parsed.push({
      phoneNumber,
      monthlyCost,
      upfrontCost,
      features: featureNames(record.features),
    });
  }
  return parsed;
}

function isUsLocal(phoneNumber: string): boolean {
  if (!/^\+1[2-9]\d{9}$/.test(phoneNumber)) return false;
  return !TOLL_FREE_NPA.has(phoneNumber.slice(2, 5));
}

function featureNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === "string") return [item.toLowerCase()];
    if (item && typeof item === "object" && "name" in item) {
      const name = (item as { name: unknown }).name;
      return typeof name === "string" ? [name.toLowerCase()] : [];
    }
    return [];
  });
}

function money(source: unknown, field: string): number | null {
  if (!source || typeof source !== "object") return null;
  const value = (source as Record<string, unknown>)[field];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

export function recordsOf(body: unknown): unknown[] {
  if (!body || typeof body !== "object") return [];
  const record = body as Record<string, unknown>;
  if (Array.isArray(record.data)) return record.data;
  if (Array.isArray(record.records)) return record.records;
  return [];
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}
