import { json, rejectCrossSite } from "@/lib/http";
import { rememberNumber, storedNumbers } from "@/lib/numbers-store";
import { listOwnedNumbers, loadCompliance, messagingFor, purchaseCheapestNumber, twilioAuth, TwilioError } from "@/lib/twilio";
import { ownerKey, requireViewer } from "@/lib/viewer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const purchasing = new Set<string>();

export async function GET(request: Request) {
  const viewer = await requireViewer(request);
  if (viewer instanceof Response) return viewer;
  const auth = twilioAuth();
  if (!auth) return json({ connected: false, numbers: [] });
  try {
    const owner = ownerKey(viewer);
    const [owned, stored, compliance] = await Promise.all([
      listOwnedNumbers(fetch, auth),
      storedNumbers(owner),
      loadCompliance(fetch, auth),
    ]);
    const costs = new Map(stored.map((row) => [row.e164, row.monthly_cost]));
    const numbers = owned.map((number) => {
      const label = messagingFor(number.sid, compliance);
      return {
        e164: number.e164,
        sid: number.sid,
        monthlyCost: costs.get(number.e164) ?? null,
        messaging: label.messaging,
        messagingDetail: label.messagingDetail,
      };
    });
    return json({ connected: true, numbers });
  } catch (error) {
    return carrierFailure(error);
  }
}

export async function POST(request: Request) {
  const viewer = await requireViewer(request);
  if (viewer instanceof Response) return viewer;
  const crossSite = rejectCrossSite(request);
  if (crossSite) return crossSite;
  if (viewer.stage === "preview") return json({ error: "This preview cannot buy a number on your Twilio account." }, 403);
  const auth = twilioAuth();
  if (!auth) return json({ error: "Twilio credentials are not set." }, 409);
  const owner = ownerKey(viewer);
  if (purchasing.has(owner)) return json({ error: "A number purchase is already in progress." }, 409);
  purchasing.add(owner);
  try {
    const bought = await purchaseCheapestNumber(fetch, auth);
    await rememberNumber(owner, bought.phoneNumber, bought.sid, bought.monthlyCost);
    return json({
      connected: true,
      number: {
        e164: bought.phoneNumber,
        sid: bought.sid,
        monthlyCost: bought.monthlyCost,
        messaging: "off",
        messagingDetail: "Messaging stays off until A2P 10DLC is approved and this number is on that campaign.",
      },
    });
  } catch (error) {
    return carrierFailure(error);
  } finally {
    purchasing.delete(owner);
  }
}

function carrierFailure(error: unknown): Response {
  if (error instanceof TwilioError) return json({ error: error.message }, error.status);
  return json({ error: "The desk could not finish that request." }, 500);
}
