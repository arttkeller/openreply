import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { createInstagramContext } from "@/lib/instagram/provider";
import { getUserInfo, TokenExpiredError } from "@/lib/instagram/provider";
import {
  backfillFollowerHistory,
  recordFollowerSnapshot,
} from "@/lib/reports/follower-history";

/**
 * Records one follower total per connected account per day.
 *
 * Instagram retains only ~30 days of account insights, so this job is the only
 * source of longer-range follower history. Missing a run loses that day
 * permanently — there is no way to backfill beyond the insights window.
 */
export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET || process.env.NEXTAUTH_SECRET;

  if (authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const accounts = await prisma.instagramAccount.findMany({
    where: {
      OR: [
        { provider: "META", accessToken: { not: "" } },
        { provider: "ZERNIO", zernioAccountId: { not: null } },
        { provider: "CONNECT", connectAccountId: { not: null } },
      ],
    },
    select: {
      id: true,
      workspaceId: true,
      username: true,
      instagramId: true,
      accessToken: true,
      provider: true,
      zernioAccountId: true,
      connectAccountId: true,
    },
  });

  let recorded = 0;
  let backfilled = 0;
  const failures: Array<{ username: string; reason: string }> = [];

  for (const account of accounts) {
    try {
      const token = await createInstagramContext(account);
      if (token.provider === "ZERNIO") {
        const imported = await backfillFollowerHistory({
          instagramAccountId: account.id,
          accessToken: token,
          instagramId: account.instagramId,
          currentFollowers: 0,
        });
        backfilled += imported;
        if (imported === 0)
          failures.push({
            username: account.username,
            reason:
              "Zernio follower history is unavailable or already stored (Analytics add-on required)",
          });
        continue;
      }
      const info = await getUserInfo({ context: token });

      if (typeof info.followers_count !== "number") {
        failures.push({
          username: account.username,
          reason: "followers_count not returned",
        });
        continue;
      }

      await recordFollowerSnapshot(account.id, info.followers_count);
      recorded += 1;

      // First time we see this account, try to recover the last 30 days.
      const existing = await prisma.followerSnapshot.count({
        where: { instagramAccountId: account.id },
      });
      if (existing <= 1) {
        backfilled += await backfillFollowerHistory({
          instagramAccountId: account.id,
          accessToken: token,
          instagramId: account.instagramId,
          currentFollowers: info.followers_count,
        });
      }
    } catch (err) {
      failures.push({
        username: account.username,
        reason: await recordFailure(account, err),
      });
    }
  }

  return NextResponse.json({
    success: true,
    data: {
      accounts: accounts.length,
      recorded,
      backfilled,
      failures,
    },
  });
}

async function recordFailure(
  { username, workspaceId }: { username: string; workspaceId: string },
  err: unknown
): Promise<string> {
  const reason = err instanceof Error ? err.message : "Unknown error";
  // The diagnostics list the errors of this source. Without this, an account that
  // lost access just stops answering people. A revoked Connect key looks the same
  // from here, so the message names both ways out.
  const lostAccess = err instanceof TokenExpiredError;
  await prisma.operationalEvent
    .create({
      data: {
        source: lostAccess ? "TOKEN_REFRESH" : "SYSTEM",
        level: lostAccess ? "ERROR" : "WARNING",
        workspaceId,
        message: lostAccess
          ? `Instagram access lost for @${username}. Open Settings to reconnect it or to replace the Connect key.`
          : "Follower snapshot failed",
        payload: { username, reason },
      },
    })
    .catch(() => {});
  return reason;
}
