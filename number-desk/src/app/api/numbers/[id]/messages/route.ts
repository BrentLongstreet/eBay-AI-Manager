import { json } from "@/lib/http";
import { rememberInbound, storedInbound } from "@/lib/numbers-store";
import { listInboundMessages, listOwnedNumbers, telnyxKey, TelnyxError } from "@/lib/telnyx";
import { ownerKey, requireViewer } from "@/lib/viewer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  const viewer = await requireViewer(request);
  if (viewer instanceof Response) return viewer;
  if (!telnyxKey()) return json({ connected: false, messages: [] });
  const { id } = await context.params;
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) return json({ error: "Unknown number." }, 404);
  const key = telnyxKey();
  if (!key) return json({ connected: false, messages: [] });
  const owner = ownerKey(viewer);
  let e164 = "";
  try {
    const owned = await listOwnedNumbers(fetch, key);
    const number = owned.find((item) => item.telnyxId === id);
    if (!number) return json({ error: "That number is not on this Telnyx account." }, 404);
    e164 = number.e164;
    const live = await listInboundMessages(fetch, key, number.e164);
    for (const message of live) await rememberInbound(owner, number.e164, message);
    const messages = live
      .map((message) => ({
        id: message.id,
        sender: message.sender,
        body: message.body,
        receivedAt: message.receivedAt,
      }))
      .sort((left, right) => right.receivedAt.localeCompare(left.receivedAt));
    return json({ connected: true, messages });
  } catch (error) {
    const detail = error instanceof TelnyxError ? error.message : "The desk could not load inbound messages.";
    const status = error instanceof TelnyxError ? error.status : 502;
    const cached = e164 ? await storedInbound(owner, e164).catch(() => []) : [];
    return json(
      {
        connected: true,
        error: detail,
        messages: cached.map((row) => ({
          id: row.message_id,
          sender: row.sender,
          body: row.body,
          receivedAt: typeof row.received_at === "string" ? row.received_at : new Date(row.received_at).toISOString(),
        })),
      },
      status,
    );
  }
}
