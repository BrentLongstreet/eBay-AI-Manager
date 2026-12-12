import { evaluateSend, messagingLabel, phonesEqual } from "@/lib/compliance";
import { json, rejectCrossSite } from "@/lib/http";
import { rememberNumber, storedNumbers } from "@/lib/numbers-store";
import {
  listOwnedNumbers,
  loadCompliance,
  purchaseCheapestNumber,
  telnyxKey,
  TelnyxError,
} from "@/lib/telnyx";
import { ownerKey, requireViewer } from "@/lib/viewer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const purchasing = new Set<string>();

export async function GET(request: Request) {
  const viewer = await requireViewer(request);
  if (viewer instanceof Response) return viewer;
  const key = telnyxKey();
  if (!key) return json({ connected: false, numbers: [] });
  try {
    const owner = ownerKey(viewer);
    const [owned, stored, compliance] = await Promise.all([
      listOwnedNumbers(fetch, key),
      storedNumbers(owner),
      loadCompliance(fetch, key),
    ]);
    const costs = new Map(stored.map((row) => [row.e164, row.monthly_cost]));
    const ids = new Map(stored.map((row) => [row.e164, row.telnyx_id]));
    const numbers = owned.map((number) => {
      const decision = evaluateSend(number.e164, compliance);
      const label = messagingLabel(decision);
      return {
        e164: number.e164,
        telnyxId: number.telnyxId || ids.get(number.e164) || "",
        monthlyCost: costs.get(number.e164) ?? null,
        messaging: label.messaging,
        messagingDetail: label.messagingDetail,
      };
    });
    for (const row of stored) {
      if (numbers.some((number) => phonesEqual(number.e164, row.e164))) continue;
      const decision = evaluateSend(row.e164, compliance);
      const label = messagingLabel(decision);
      numbers.push({
        e164: row.e164,
        telnyxId: row.telnyx_id,
        monthlyCost: row.monthly_cost,
        messaging: label.messaging,
        messagingDetail: label.messagingDetail,
      });
    }
    return json({ connected: true, numbers });
  } catch (error) {
    return telnyxFailure(error);
  }
}

export async function POST(request: Request) {
  const viewer = await requireViewer(request);
  if (viewer instanceof Response) return viewer;
  const crossSite = rejectCrossSite(request);
  if (crossSite) return crossSite;
  if (viewer.stage === "preview") {
    return json({ error: "This preview cannot buy a number on your Telnyx account." }, 403);
  }
  const key = telnyxKey();
  if (!key) return json({ error: "Telnyx API key is not connected." }, 409);
  const owner = ownerKey(viewer);
  if (purchasing.has(owner)) return json({ error: "A number purchase is already in progress." }, 409);
  purchasing.add(owner);
  try {
    const bought = await purchaseCheapestNumber(fetch, key);
    await rememberNumber(owner, bought.phoneNumber, bought.telnyxId, bought.monthlyCost);
    return json({
      connected: true,
      number: {
        e164: bought.phoneNumber,
        telnyxId: bought.telnyxId,
        monthlyCost: bought.monthlyCost,
        messaging: "off",
        messagingDetail: "Messaging stays off until the sole-proprietor campaign is approved and this number is assigned.",
      },
    });
  } catch (error) {
    return telnyxFailure(error);
  } finally {
    purchasing.delete(owner);
  }
}

function telnyxFailure(error: unknown): Response {
  if (error instanceof TelnyxError) return json({ error: error.message }, error.status);
  return json({ error: "The desk could not finish that request." }, 500);
}
