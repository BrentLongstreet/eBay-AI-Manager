import { json } from "@/lib/http";
import { twilioAuth } from "@/lib/twilio";
import { requireViewer } from "@/lib/viewer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const viewer = await requireViewer(request);
  if (viewer instanceof Response) return viewer;
  return json({
    connected: twilioAuth() !== null,
    simulated: viewer.simulated,
    viewerName: viewer.kind === "person" ? viewer.name : "",
    stage: viewer.stage,
  });
}
