import type { Contact, Content } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { resolveOrigin, type Origin, type Utm } from "@/lib/revenue/origin";

type Found = Pick<Content, "id" | "source">;

const postIdOf = ({ source, key }: Origin) =>
  source === "INSTAGRAM" ? /^ig-(\d+)$/.exec(key)?.[1] : undefined;

/** The post of an ad belongs to the ad, so the source can be another one. So does
 * its number, which Meta writes in a link without a mark, like the one of the bio. */
export async function findContent(funnelId: string, origin: Origin): Promise<Found | null> {
  const { source, key } = origin;
  if (/^\d+$/.test(key)) {
    const ad = await prisma.adMetric.findFirst({
      where: { funnelId, adId: key },
      orderBy: { date: "desc" },
      select: { content: { select: { id: true, source: true } } },
    });
    if (ad) return ad.content;
  }
  const postId = postIdOf(origin);
  return prisma.content.findFirst({
    where: { funnelId, ...(postId ? { externalIds: { has: postId } } : { source, key }) },
    select: { id: true, source: true },
  });
}

/** The content behind an origin. A new one is named after its key until the
 * daily collection brings the title and the cover. */
export async function findOrCreateContent(funnelId: string, origin: Origin): Promise<Found> {
  const known = await findContent(funnelId, origin);
  if (known) return known;
  const { source, channel, key } = origin;
  const postId = postIdOf(origin);
  return prisma.content.upsert({
    where: { funnelId_source_key: { funnelId, source, key } },
    create: {
      funnelId,
      source,
      channel,
      key,
      title: key,
      externalIds: postId ? [postId] : [],
    },
    // Not empty: only then Prisma writes it as one ON CONFLICT statement.
    update: { key },
    select: { id: true, source: true },
  });
}

/** Moves everything that points to `copy` and deletes it. */
export function joinContents({ id: kept, source }: Found, copy: string) {
  const first = { where: { firstContentId: copy }, data: { firstContentId: kept, firstSource: source } };
  const last = { where: { lastContentId: copy }, data: { lastContentId: kept, lastSource: source } };
  return [
    // A sale arriving now waits for this lock, fails and is sent again.
    prisma.$queryRaw`SELECT 1 FROM "Content" WHERE id = ${copy} FOR UPDATE`,
    prisma.contact.updateMany(first),
    prisma.contact.updateMany(last),
    prisma.conversion.updateMany(first),
    prisma.conversion.updateMany(last),
    prisma.visit.updateMany({ where: { contentId: copy }, data: { contentId: kept, source } }),
    prisma.adMetric.updateMany({ where: { contentId: copy }, data: { contentId: kept } }),
    // GREATEST ignores nulls: only a number replaces "not reported".
    prisma.$executeRaw`
      INSERT INTO "ContentMetric" AS kept
        ("contentId", date, views, reach, likes, comments, saved, shares)
      SELECT ${kept}, date, views, reach, likes, comments, saved, shares
        FROM "ContentMetric" WHERE "contentId" = ${copy}
      ON CONFLICT ("contentId", date) DO UPDATE SET
        views = GREATEST(kept.views, EXCLUDED.views),
        reach = GREATEST(kept.reach, EXCLUDED.reach),
        likes = GREATEST(kept.likes, EXCLUDED.likes),
        comments = GREATEST(kept.comments, EXCLUDED.comments),
        saved = GREATEST(kept.saved, EXCLUDED.saved),
        shares = GREATEST(kept.shares, EXCLUDED.shares)`,
    prisma.content.delete({ where: { id: copy } }),
  ];
}

export type Origins = Pick<
  Contact,
  "firstSource" | "firstContentId" | "lastSource" | "lastContentId"
>;

async function findVisit(funnelId: string, utm: Utm) {
  const origin = resolveOrigin(utm);
  if (!origin) return null;
  const { id: contentId, source } = await findOrCreateContent(funnelId, origin);
  return { source, contentId };
}

/** The columns that tell where a contact or a conversion came from. What the
 * notice does not say comes from the contact, and then from the other visit. */
export async function findOrigins(
  funnelId: string,
  { first, last }: { first: Utm; last: Utm },
  contact?: Origins | null
): Promise<Origins> {
  const known = contact && contact.lastSource !== "DIRECT" ? contact : null;
  const firstVisit =
    (await findVisit(funnelId, first)) ??
    (known && { source: known.firstSource, contentId: known.firstContentId });
  const lastVisit =
    (await findVisit(funnelId, last)) ??
    (known && { source: known.lastSource, contentId: known.lastContentId });
  const from = firstVisit ?? lastVisit;
  const to = lastVisit ?? firstVisit;
  return {
    firstSource: from?.source ?? "DIRECT",
    firstContentId: from?.contentId ?? null,
    lastSource: to?.source ?? "DIRECT",
    lastContentId: to?.contentId ?? null,
  };
}

/** The links used to test the site carry utm_source=teste. */
export const isTestVisit = (...visits: Utm[]) =>
  visits.some(({ source }) => source?.trim().toLowerCase() === "teste");
