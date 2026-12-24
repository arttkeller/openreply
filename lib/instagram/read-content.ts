import * as meta from "@/lib/meta/client";
import { connectRequest } from "@/lib/connect/client";
import { zernioRequest } from "@/lib/zernio/client";
import {
  toProfessionalId,
  type ConnectContext,
  type InstagramContext,
} from "./context";

type Comment = {
  id: string;
  message: string;
  createdTime: string;
  from?: { id: string; username?: string };
  replies?: Comment[];
};

async function getConnectComments(
  context: ConnectContext,
  mediaId: string,
  sinceMs: number
): Promise<meta.InstagramComment[]> {
  const query = new URLSearchParams({
    accountId: context.accountId,
    since: new Date(sinceMs).toISOString(),
  });
  const { data } = await connectRequest<{
    data: {
      id: string;
      text: string;
      timestamp: string;
      fromId: string | null;
      fromUsername: string | null;
      repliedByAccount: boolean;
    }[];
  }>({
    apiKey: context.apiKey,
    path: `/media/${encodeURIComponent(mediaId)}/comments?${query}`,
  });
  return data.map((c) => ({
    id: c.id,
    text: c.text,
    timestamp: c.timestamp,
    from: c.fromId
      ? {
          id: toProfessionalId(context, c.fromId),
          username: c.fromUsername ?? undefined,
        }
      : undefined,
    // Connect only says that the account answered; the sweep looks for a reply
    // written by the account.
    ...(c.repliedByAccount
      ? { replies: { data: [{ id: c.id, from: { id: context.instagramId } }] } }
      : {}),
  }));
}

export async function getRecentMediaComments({
  context,
  mediaId,
  sinceMs,
  max = 800,
}: {
  context: InstagramContext;
  mediaId: string;
  sinceMs: number;
  max?: number;
}): Promise<meta.InstagramComment[]> {
  if (context.provider === "META")
    return meta.getRecentMediaComments(
      context.accessToken,
      mediaId,
      sinceMs,
      max
    );
  if (context.provider === "CONNECT")
    return (await getConnectComments(context, mediaId, sinceMs)).slice(0, max);
  const results: meta.InstagramComment[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const query = new URLSearchParams({
      accountId: context.accountId,
      limit: "100",
      ...(cursor ? { cursor } : {}),
    });
    const page = await zernioRequest<{
      comments: Comment[];
      pagination?: { hasMore: boolean; cursor?: string };
    }>({
      apiKey: context.apiKey,
      path: `/inbox/comments/${encodeURIComponent(mediaId)}?${query}`,
    });
    results.push(
      ...page.comments.map((c) => ({
        id: c.id,
        text: c.message,
        timestamp: c.createdTime,
        from: c.from,
        replies: { data: c.replies?.map((r) => ({ id: r.id, from: r.from })) },
      }))
    );
    cursor = page.pagination?.hasMore ? page.pagination.cursor : undefined;
    if (!cursor || seen.has(cursor)) break;
    seen.add(cursor);
  } while (results.length < max);
  return results
    .filter((c) => !c.timestamp || Date.parse(c.timestamp) >= sinceMs)
    .slice(0, max);
}

// Connect serves up to 50 posts a page.
const CONNECT_MEDIA_PAGE = 50;

async function getConnectMedia(
  context: ConnectContext,
  max: number
): Promise<meta.InstagramMedia[]> {
  const results: meta.InstagramMedia[] = [];
  let after: string | null = null;
  do {
    const query = new URLSearchParams({
      accountId: context.accountId,
      limit: String(Math.min(CONNECT_MEDIA_PAGE, max - results.length)),
      ...(after ? { after } : {}),
    });
    const page: {
      data: {
        id: string;
        mediaType: string | null;
        productType: string | null;
        caption: string | null;
        thumbnailUrl: string | null;
        permalink: string | null;
        timestamp: string | null;
        likeCount: number | null;
        commentsCount: number | null;
      }[];
      nextCursor: string | null;
    } = await connectRequest({
      apiKey: context.apiKey,
      path: `/media?${query}`,
    });
    results.push(
      ...page.data.map((m) => ({
        id: m.id,
        media_type: m.mediaType ?? "",
        media_product_type: m.productType ?? undefined,
        caption: m.caption ?? undefined,
        thumbnail_url: m.thumbnailUrl ?? undefined,
        permalink: m.permalink ?? undefined,
        timestamp: m.timestamp ?? "",
        like_count: m.likeCount ?? undefined,
        comments_count: m.commentsCount ?? undefined,
      }))
    );
    after = page.data.length ? page.nextCursor : null;
  } while (after && results.length < max);
  return results.slice(0, max);
}

export async function getUserMedia({
  context,
  limit = 25,
}: {
  context: InstagramContext;
  limit?: number;
}): Promise<meta.InstagramMedia[]> {
  if (context.provider === "META")
    return meta.getUserMedia(context.accessToken, limit);
  if (context.provider === "CONNECT") return getConnectMedia(context, limit);
  const result = await zernioRequest<{
    posts: {
      id: string;
      message: string;
      createdTime: string;
      picture?: string;
      permalink?: string;
      mediaType: string;
      likeCount?: number;
      commentCount?: number;
    }[];
  }>({
    apiKey: context.apiKey,
    path: `/accounts/${encodeURIComponent(context.accountId)}/posts`,
  });
  return result.posts.slice(0, limit).map((p) => ({
    id: p.id,
    caption: p.message,
    timestamp: p.createdTime,
    thumbnail_url: p.picture,
    permalink: p.permalink,
    media_type:
      p.mediaType === "video"
        ? "VIDEO"
        : p.mediaType === "carousel"
          ? "CAROUSEL_ALBUM"
          : "IMAGE",
    media_product_type:
      p.permalink &&
      /^https:\/\/(?:www\.)?instagram\.com\/reel\//.test(p.permalink)
        ? "REELS"
        : undefined,
    like_count: p.likeCount,
    comments_count: p.commentCount,
  }));
}

export async function getAllUserMedia({
  context,
  max = 500,
}: {
  context: InstagramContext;
  max?: number;
}) {
  return context.provider === "META"
    ? meta.getAllUserMedia(context.accessToken, max)
    : getUserMedia({ context, limit: max });
}

export async function getUserInfo({
  context,
}: {
  context: InstagramContext;
}): Promise<meta.InstagramUser> {
  if (context.provider === "META") return meta.getUserInfo(context.accessToken);
  if (context.provider === "CONNECT") {
    const profile = await connectRequest<{
      followersCount: number | null;
      username: string | null;
      name: string | null;
      profilePictureUrl: string | null;
    }>({
      apiKey: context.apiKey,
      path: `/profile?accountId=${encodeURIComponent(context.accountId)}`,
    });
    return {
      id: context.instagramId,
      user_id: context.instagramId,
      username: profile.username ?? "",
      name: profile.name ?? undefined,
      profile_picture_url: profile.profilePictureUrl ?? undefined,
      followers_count: profile.followersCount ?? undefined,
    };
  }
  const result = await zernioRequest<{
    accounts: {
      _id: string;
      platformUserId: string;
      username: string;
      displayName?: string;
      profilePicture?: string;
      followersCount?: number | null;
    }[];
  }>({ apiKey: context.apiKey, path: "/accounts?platform=instagram" });
  const account = result.accounts.find((a) => a._id === context.accountId);
  if (!account)
    throw new Error("Connected Instagram account is unavailable in Zernio");
  return {
    id: account.platformUserId,
    user_id: account.platformUserId,
    username: account.username,
    name: account.displayName,
    profile_picture_url: account.profilePicture,
    ...(typeof account.followersCount === "number"
      ? { followers_count: account.followersCount }
      : {}),
  };
}
