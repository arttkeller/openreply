import * as meta from "@/lib/meta/client";
import { connectRequest } from "@/lib/connect/client";
import { zernioRequest } from "@/lib/zernio/client";
import { firstNameFrom } from "@/lib/tracking/message";
import type {
  ConnectContext,
  InstagramContext,
  ZernioContext,
} from "./context";

// Null when Connect does not answer, like the direct Meta lookups: an unknown
// name or follow status must not fail the message.
async function getConnectPerson(context: ConnectContext, recipientId: string) {
  return connectRequest<{
    name: string | null;
    followsBusiness: boolean | null;
  }>({
    apiKey: context.apiKey,
    path: `/users/${encodeURIComponent(recipientId)}?accountId=${encodeURIComponent(context.accountId)}`,
  }).catch(() => null);
}

export async function getUserFollowStatus({
  context,
  recipientId,
}: {
  context: InstagramContext;
  recipientId: string;
}): Promise<boolean | null> {
  if (context.provider === "META")
    return meta.getUserFollowStatus(context.accessToken, recipientId);
  if (context.provider === "CONNECT")
    return (
      (await getConnectPerson(context, recipientId))?.followsBusiness ?? null
    );
  try {
    const result = await zernioRequest<{ isFollower: boolean | null }>({
      apiKey: context.apiKey,
      path: `/accounts/${encodeURIComponent(context.accountId)}/follow-status/${encodeURIComponent(recipientId)}?refresh=true`,
    });
    return typeof result.isFollower === "boolean" ? result.isFollower : null;
  } catch {
    return null;
  }
}

// ponytail: Zernio has no profile-name endpoint wired here, so {first_name}
// falls back to no greeting on that provider.
export async function getUserFirstName({
  context,
  recipientId,
}: {
  context: InstagramContext;
  recipientId: string;
}): Promise<string | null> {
  if (context.provider === "ZERNIO") return null;
  if (context.provider === "CONNECT")
    return firstNameFrom(
      (await getConnectPerson(context, recipientId))?.name ?? null
    );
  return firstNameFrom(await meta.getUserName(context.accessToken, recipientId));
}

type InsightsMedia = Pick<
  meta.InstagramMedia,
  "id" | "media_type" | "media_product_type"
>;

export function isVideoLike(media: InsightsMedia): boolean {
  return media.media_product_type === "REELS" || media.media_type === "VIDEO";
}

async function getConnectInsights(
  context: ConnectContext,
  media: InsightsMedia,
  metrics: string[]
): Promise<meta.InstagramMediaInsights> {
  // Reels have their own metric set, and Meta refuses the other one for them.
  const query = new URLSearchParams({
    accountId: context.accountId,
    ...(isVideoLike(media) ? { kind: "reels" } : {}),
  });
  const values = await connectRequest<Record<string, number | null>>({
    apiKey: context.apiKey,
    path: `/media/${encodeURIComponent(media.id)}/insights?${query}`,
  });
  return Object.fromEntries(
    metrics
      .filter((metric) => typeof values[metric] === "number")
      .map((metric) => [metric, values[metric]])
  );
}

export async function getMediaInsights({
  context,
  media,
  metrics,
}: {
  context: InstagramContext;
  media: InsightsMedia;
  metrics: string[];
}): Promise<meta.InstagramMediaInsights> {
  if (context.provider === "META")
    return meta.getMediaInsights(context.accessToken, media.id, metrics);
  if (context.provider === "CONNECT")
    return getConnectInsights(context, media, metrics);
  const result = await zernioRequest<{
    platformAnalytics?: {
      platformPostId: string;
      accountId: string;
      analytics?: Record<string, unknown>;
    }[];
  }>({
    apiKey: context.apiKey,
    path: `/analytics?postId=${encodeURIComponent(media.id)}&accountId=${encodeURIComponent(context.accountId)}&platform=instagram`,
  });
  const analytics = result.platformAnalytics?.find(
    (p) => p.accountId === context.accountId && p.platformPostId === media.id
  )?.analytics;
  if (!analytics?.lastUpdated)
    throw new meta.PermissionError(
      "Zernio analytics have not synced for this post"
    );
  const values: meta.InstagramMediaInsights = {};
  const mapping = {
    views: "views",
    reach: "reach",
    likes: "likes",
    comments: "comments",
    saved: "saves",
    shares: "shares",
  } as const;
  for (const [metric, source] of Object.entries(mapping)) {
    const value = analytics[source];
    if (metrics.includes(metric) && typeof value === "number")
      values[metric as keyof meta.InstagramMediaInsights] = value;
  }
  return values;
}

export async function getFollowerCountSeries({
  context,
  igUserId,
}: {
  context: InstagramContext;
  igUserId: string;
}): Promise<meta.FollowerCountPoint[] | null> {
  if (context.provider === "META")
    return meta.getFollowerCountSeries(context.accessToken, igUserId);
  return null;
}

export async function getZernioFollowerSnapshots(context: ZernioContext) {
  const until = new Date().toISOString().slice(0, 10);
  const since = new Date(Date.now() - 90 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const query = new URLSearchParams({
    accountId: context.accountId,
    metrics: "follower_count",
    metricType: "time_series",
    since,
    until,
  });
  const result = await zernioRequest<{
    accountId: string;
    metrics: {
      follower_count?: { values?: { date: string; value: number }[] };
    };
  }>({
    apiKey: context.apiKey,
    path: `/analytics/instagram/follower-history?${query}`,
  });
  if (result.accountId !== context.accountId)
    throw new Error("Unexpected Zernio follower account");
  return (result.metrics.follower_count?.values ?? []).map((p) => ({
    date: p.date,
    followers: p.value,
  }));
}
