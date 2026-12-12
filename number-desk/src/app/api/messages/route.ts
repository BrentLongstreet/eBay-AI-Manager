import { evaluateSend } from "@/lib/compliance";
import { json, rejectCrossSite } from "@/lib/http";
import { countSegments, partCost, SMS_PART_USD } from "@/lib/segments";
import { deliverSms, listOwnedNumbers, loadCompliance, twilioAuth, TwilioError } from "@/lib/twilio";
import { requireViewer } from "@/lib/viewer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const E164 = /^\+[1-9]\d{7,14}$/;
const PART = SMS_PART_USD.toFixed(4);

export async function POST(request: Request) {
  const viewer = await requireViewer(request);
  if (viewer instanceof Response) return viewer;
  const crossSite = rejectCrossSite(request);
  if (crossSite) return crossSite;
  if (viewer.stage === "preview") return json({ error: "This preview cannot send SMS on your Twilio account." }, 403);
  const auth = twilioAuth();
  if (!auth) return json({ error: "Twilio credentials are not set." }, 409);

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "Send a JSON body with from, to, and text." }, 400);
  }
  if (!payload || typeof payload !== "object") return json({ error: "Send a JSON body with from, to, and text." }, 400);
  const record = payload as { from?: unknown; to?: unknown; text?: unknown };
  const from = typeof record.from === "string" ? record.from.trim() : "";
  const to = typeof record.to === "string" ? record.to.trim() : "";
  const text = typeof record.text === "string" ? record.text : "";
  if (!E164.test(from) || !E164.test(to)) return json({ error: "Use E.164 numbers, like +12025550123." }, 400);
  if (text.trim() === "") return json({ error: "Write a message before sending." }, 400);
  if (Array.from(text).length > 1000) return json({ error: "Keep the message to 1000 characters." }, 400);
  const segments = countSegments(text);

  try {
    const [owned, compliance] = await Promise.all([listOwnedNumbers(fetch, auth), loadCompliance(fetch, auth)]);
    const sender = owned.find((number) => number.e164 === from);
    if (!sender) return json({ error: "That sender is not a number on this Twilio account." }, 404);
    const decision = evaluateSend(sender.sid, compliance);
    const sent = await deliverSms(fetch, auth, from, to, text, decision);
    if (!sent.ok) return json({ error: sent.error, segments: segments.segments, partUsd: PART }, sent.status);
    return json({
      id: sent.id,
      segments: segments.segments,
      encoding: segments.encoding,
      partUsd: PART,
      estimateUsd: partCost(segments.segments),
    });
  } catch (error) {
    if (error instanceof TwilioError) return json({ error: error.message, segments: segments.segments, partUsd: PART }, error.status);
    return json({ error: "The desk could not finish that request." }, 500);
  }
}
