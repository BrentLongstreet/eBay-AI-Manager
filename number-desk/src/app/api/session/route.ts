import { json } from "@/lib/http";
import { telnyxKey } from "@/lib/telnyx";
import { requireViewer } from "@/lib/viewer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const viewer = await requireViewer(request);
  if (viewer instanceof Response) return viewer;
  return json({
    connected: telnyxKey() !== null,
    simulated: viewer.simulated,
    viewerName: viewer.kind === "person" ? viewer.name : "",
    stage: viewer.stage,
  });
}
