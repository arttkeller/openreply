import { NextRequest, NextResponse } from "next/server";
import type { Funnel } from "@/app/generated/prisma/client";
import { isCronRequest } from "@/lib/cron-auth";
import { prisma } from "@/lib/db/client";
import { decryptToken } from "@/lib/meta/oauth";
import { recordAccountFailure } from "@/lib/ops/account-failure";
import { collectAds } from "@/lib/revenue/ads";
import { collectPostMetrics } from "@/lib/revenue/post-metrics";

/** Records, once a day, the numbers of the posts and of the ads of every funnel. */
export async function GET(request: NextRequest) {
  if (!isCronRequest(request)) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const funnels = await prisma.funnel.findMany({ include: { instagramAccount: true } });
  const data = { posts: 0, ads: 0, failures: [] as Array<{ username: string; reason: string }> };
  for (const funnel of funnels) {
    const { instagramAccount: account, adsAccountId, adsToken } = funnel;
    if (account)
      try {
        data.posts += await collectPostMetrics(funnel.id, account);
      } catch (err) {
        const reason = await recordAccountFailure(account, err, "Post metrics failed");
        data.failures.push({ username: account.username, reason });
      }
    // After the posts: it tells the ones of the profile from the ones of an ad.
    if (adsAccountId && adsToken)
      try {
        data.ads += await collectAds(funnel, adsAccountId, decryptToken(adsToken));
      } catch (err) {
        data.failures.push({ username: funnel.name, reason: await recordAdsFailure(funnel, err) });
      }
  }
  return NextResponse.json({ success: true, data });
}

/** Not recordAccountFailure: it would tell people to connect Instagram again. */
async function recordAdsFailure({ workspaceId, name }: Funnel, err: unknown) {
  const reason = err instanceof Error ? err.message : "Unknown error";
  await prisma.operationalEvent
    .create({
      data: {
        source: "SYSTEM",
        level: "WARNING",
        workspaceId,
        message: "Could not read the spend of the Meta ads",
        payload: { funnel: name, reason },
      },
    })
    .catch(() => {});
  return reason;
}
