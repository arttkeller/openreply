import type { InstagramAccount } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import {
  createInstagramContext,
  getAllUserMedia,
  getMediaInsights,
  TokenExpiredError,
  type InstagramMedia,
  type InstagramMediaInsights,
} from "@/lib/instagram/provider";
import { recordAccountFailure } from "@/lib/ops/account-failure";
import { findOrCreateContent } from "@/lib/revenue/content";
import { brasiliaDay } from "@/lib/revenue/period";
import { mapWithConcurrency } from "@/lib/utils/map-with-concurrency";

const DAY_MS = 86_400_000;
const RECENT_DAYS = 90;
const MAX_POSTS = 200;
const CONCURRENCY = 4;
const METRICS = ["views", "reach", "likes", "comments", "saved", "shares"];

/** The last day that ended in Brasilia, as the database stores a day. */
const closedDay = (now: Date) =>
  new Date(`${brasiliaDay(now.getTime() - DAY_MS)}T00:00:00Z`);

/** Posts that brought a click or a sale lately, whatever their age. */
async function findActivePosts(funnelId: string, instagramAccountId: string, since: Date) {
  const sold = { some: { occurredAt: { gte: since } } };
  const [clicks, contents] = await Promise.all([
    prisma.linkClick.findMany({
      where: { instagramAccountId, isBot: false, mediaId: { not: null }, createdAt: { gte: since } },
      distinct: ["mediaId"],
      select: { mediaId: true },
    }),
    prisma.content.findMany({
      where: { funnelId, source: "INSTAGRAM", OR: [{ firstConversions: sold }, { lastConversions: sold }] },
      select: { externalIds: true },
    }),
  ]);
  return new Set([
    ...clicks.map(({ mediaId }) => mediaId),
    ...contents.flatMap(({ externalIds }) => externalIds),
  ]);
}

/** Moves everything that points to `copy` and deletes it. */
function joinContents(kept: string, copy: string) {
  return [
    // A sale arriving now waits for this lock, fails and is sent again.
    prisma.$queryRaw`SELECT 1 FROM "Content" WHERE id = ${copy} FOR UPDATE`,
    prisma.contact.updateMany({ where: { firstContentId: copy }, data: { firstContentId: kept } }),
    prisma.contact.updateMany({ where: { lastContentId: copy }, data: { lastContentId: kept } }),
    prisma.conversion.updateMany({ where: { firstContentId: copy }, data: { firstContentId: kept } }),
    prisma.conversion.updateMany({ where: { lastContentId: copy }, data: { lastContentId: kept } }),
    prisma.visit.updateMany({ where: { contentId: copy }, data: { contentId: kept } }),
    // GREATEST ignores nulls: only a number replaces "not reported".
    prisma.$executeRaw`
      INSERT INTO "ContentMetric" AS kept
        ("contentId", date, views, reach, likes, comments, saved, shares, clicks, "spendCents")
      SELECT ${kept}, date, views, reach, likes, comments, saved, shares, clicks, "spendCents"
        FROM "ContentMetric" WHERE "contentId" = ${copy}
      ON CONFLICT ("contentId", date) DO UPDATE SET
        views = GREATEST(kept.views, EXCLUDED.views),
        reach = GREATEST(kept.reach, EXCLUDED.reach),
        likes = GREATEST(kept.likes, EXCLUDED.likes),
        comments = GREATEST(kept.comments, EXCLUDED.comments),
        saved = GREATEST(kept.saved, EXCLUDED.saved),
        shares = GREATEST(kept.shares, EXCLUDED.shares),
        clicks = GREATEST(kept.clicks, EXCLUDED.clicks),
        "spendCents" = GREATEST(kept."spendCents", EXCLUDED."spendCents")`,
    prisma.content.delete({ where: { id: copy } }),
  ];
}

/** The content of a post, up to date. The address tells a post whose id changed. */
async function saveContent(funnelId: string, post: InstagramMedia): Promise<string> {
  const { id: postId, permalink } = post;
  const same = await prisma.content.findMany({
    where: {
      funnelId,
      source: "INSTAGRAM",
      OR: [{ externalIds: { has: postId } }, ...(permalink ? [{ permalink }] : [])],
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, externalIds: true },
  });
  const [kept, ...copies] = same.length
    ? same.map(({ id }) => id)
    : [await findOrCreateContent(funnelId, { source: "INSTAGRAM", channel: "dm", key: `ig-${postId}` })];
  await prisma.$transaction([
    ...copies.flatMap((copy) => joinContents(kept, copy)),
    prisma.content.update({
      where: { id: kept },
      data: {
        externalIds: [...new Set([...same.flatMap(({ externalIds }) => externalIds), postId])],
        title: post.caption?.trim().split("\n")[0].slice(0, 120) || undefined,
        thumbnailUrl: post.thumbnail_url ?? post.media_url,
        permalink,
        publishedAt: post.timestamp ? new Date(post.timestamp) : undefined,
      },
    }),
  ]);
  return kept;
}

/** One reading a day of what each post of the funnel's account had so far.
 * Instagram does not tell the numbers of a past day, so a lost day stays lost. */
export async function collectPostMetrics(funnelId: string, account: InstagramAccount) {
  const now = new Date();
  const since = new Date(now.getTime() - RECENT_DAYS * DAY_MS);
  const context = await createInstagramContext(account);
  const [media, active] = await Promise.all([
    getAllUserMedia({ context }),
    findActivePosts(funnelId, account.id, since),
  ]);
  const posts = [
    ...media.filter(({ id }) => active.has(id)),
    ...media.filter(({ id, timestamp }) => !active.has(id) && new Date(timestamp) >= since),
  ].slice(0, MAX_POSTS);

  const refusals: unknown[] = [];
  const readings = await mapWithConcurrency(posts, CONCURRENCY, async (post) => {
    try {
      return await getMediaInsights({ context, media: post, metrics: METRICS });
    } catch (err) {
      if (err instanceof TokenExpiredError) throw err;
      refusals.push(err);
      return {} as InstagramMediaInsights;
    }
  });
  if (refusals.length)
    await recordAccountFailure(account, refusals[0], "Post metrics refused", { posts: refusals.length });

  const date = closedDay(now);
  for (const [index, post] of posts.entries()) {
    const contentId = await saveContent(funnelId, post);
    const { views, reach, saved, shares, likes = post.like_count, comments = post.comments_count } = readings[index];
    await prisma.contentMetric.createMany({
      data: { contentId, date, views, reach, likes, comments, saved, shares },
      // The first reading is the closest to the end of the day.
      skipDuplicates: true,
    });
  }
  return posts.length;
}
