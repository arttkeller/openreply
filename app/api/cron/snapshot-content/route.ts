import { NextRequest, NextResponse } from "next/server";
import { isCronRequest } from "@/lib/cron-auth";
import { prisma } from "@/lib/db/client";
import { recordAccountFailure } from "@/lib/ops/account-failure";
import { collectPostMetrics } from "@/lib/revenue/post-metrics";

/** Records, once a day, the numbers of the posts of every funnel. */
export async function GET(request: NextRequest) {
  if (!isCronRequest(request)) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const funnels = await prisma.funnel.findMany({
    select: { id: true, instagramAccount: true },
  });
  let posts = 0;
  const failures: Array<{ username: string; reason: string }> = [];
  for (const { id, instagramAccount: account } of funnels) {
    if (!account) continue;
    try {
      posts += await collectPostMetrics(id, account);
    } catch (err) {
      failures.push({
        username: account.username,
        reason: await recordAccountFailure(account, err, "Post metrics failed"),
      });
    }
  }
  return NextResponse.json({ success: true, data: { posts, failures } });
}
