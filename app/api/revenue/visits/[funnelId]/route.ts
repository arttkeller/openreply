import { after, NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { readText } from "@/lib/revenue/receive-notice";
import { recordVisit } from "@/lib/revenue/visits";
import { getRequestIp, isRobot } from "@/lib/tracking/server";

const MAX_BYTES = 4 * 1024;

function explain(error: unknown) {
  // Not from the script: there is nothing to look into.
  if (error instanceof SyntaxError || error instanceof ZodError) return;
  console.error("[Visits] Not recorded:", error instanceof Error ? error.name : "unknown");
}

/** Always the same answer, right away: the page does not wait and nobody learns
 * what was refused. */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ funnelId: string }> }
) {
  const { headers } = request;
  const [{ funnelId }, rawBody] = await Promise.all([params, readText(request, MAX_BYTES)]);
  if (rawBody !== null && !isRobot(headers.get("user-agent"))) {
    // Cloudflare writes its own header. The visitor can write the other one.
    const ip = headers.get("cf-connecting-ip") ?? getRequestIp(request);
    after(() => recordVisit({ funnelId, site: headers.get("origin"), ip }, rawBody).catch(explain));
  }
  return new NextResponse(null, { status: 204 });
}
