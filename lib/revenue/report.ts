import { Prisma, type Content } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { countArrivals, countedSince } from "@/lib/revenue/arrivals";

export type Touch = "last" | "first";
export type Scope = {
  funnelId: string;
  currency: string;
  /** The Instagram account whose Directs and clicks count. */
  accountId: string | null;
  /** First and last day, both included, as YYYY-MM-DD in Brasilia. */
  from: string;
  to: string;
  touch: Touch;
};
export type Sums = {
  revenueCents: number;
  leads: number;
  /** Null while the funnel has never received a meeting. */
  calls: number | null;
  customers: number;
};
/** Null is what nobody measured, never the same as 0. */
export type Activity = Record<"views" | "comments" | "directs" | "clicks", number | null> & {
  /** Only ads have it. Their views are the impressions. */
  spendCents: number | null;
};
export type ContentRow = Sums &
  Activity & {
    /** Null for everything that arrived without a content. */
    content: Pick<Content, "id" | "source" | "channel" | "title" | "thumbnailUrl" | "permalink"> | null;
  };

const { sql } = Prisma;
/** Follows a click on a link of a campaign whose post is not known. */
const NO_POST_KEY = "instagram-dm";
export const NO_SUMS: Sums = { revenueCents: 0, leads: 0, calls: null, customers: 0 };

/** Dates are stored in UTC, and the day turns in Brasilia. */
const dayStart = (day: string, plus = 0) =>
  sql`((${day}::date + ${plus}::int)::timestamp AT TIME ZONE 'America/Sao_Paulo' AT TIME ZONE 'UTC')`;
export const inPeriod = (column: Prisma.Sql, { from, to }: Scope) =>
  sql`${column} >= ${dayStart(from)} AND ${column} < ${dayStart(to, 1)}`;

const conversionsOf = (scope: Scope) =>
  sql`v."funnelId" = ${scope.funnelId} AND NOT v."isTest" AND ${inPeriod(sql`v."occurredAt"`, scope)}`;
export const PAID_PURCHASE = sql`v.type = 'PURCHASE' AND v."amountCents" > 0`;

export const TOUCH = {
  last: { source: sql`v."lastSource"`, contentId: sql`v."lastContentId"` },
  first: { source: sql`v."firstSource"`, contentId: sql`v."firstContentId"` },
};

/** The money and the people of the period. The key is the source, the source and
 * the channel (`INSTAGRAM:bio`) or the content, null when there is none. */
export async function sumConversions(
  scope: Scope,
  by: "total" | "source" | "channel" | "content"
) {
  const { source, contentId } = TOUCH[scope.touch];
  const key = {
    total: sql`NULL`,
    source: sql`${source}::text`,
    channel: sql`${source} || ':' || COALESCE(c.channel, '')`,
    content: contentId,
  }[by];
  return prisma.$queryRaw<(Sums & { key: string | null })[]>`
    SELECT ${key} AS key,
      COALESCE(SUM(v."amountCents") FILTER (WHERE v.currency = ${scope.currency}), 0)::float8 AS "revenueCents",
      COUNT(*) FILTER (WHERE v.type = 'LEAD')::int AS leads,
      CASE WHEN EXISTS (SELECT 1 FROM "Conversion" WHERE "funnelId" = ${scope.funnelId} AND type = 'CALL')
        THEN COUNT(*) FILTER (WHERE v.type = 'CALL')::int END AS calls,
      -- Without the contact, which can be deleted, the subscription tells the buyer.
      COUNT(DISTINCT COALESCE(v."contactId", v."subscriptionId", v.id)) FILTER (WHERE ${PAID_PURCHASE})::int AS customers
    FROM "Conversion" v
    LEFT JOIN "Content" c ON c.id = ${contentId}
    WHERE ${conversionsOf(scope)}
    ${by === "total" ? Prisma.empty : sql`GROUP BY 1`}`;
}

/** What came in the period of a number that Instagram gives as a running total. */
const growth = (metric: Prisma.Sql, { from }: Scope) => sql`
  CASE WHEN COUNT(${metric}) FILTER (WHERE m.date >= ${from}::date) > 0
    THEN MAX(${metric}) - CASE WHEN c."publishedAt" >= ${dayStart(from)} THEN 0
      ELSE MAX(${metric}) FILTER (WHERE m.date < ${from}::date) END
  END`;

const readMetrics = (scope: Scope) =>
  prisma.$queryRaw<{ id: string; views: number | null; comments: number | null }[]>`
    SELECT c.id, ${growth(sql`m.views`, scope)} AS views, ${growth(sql`m.comments`, scope)} AS comments
    FROM "Content" c JOIN "ContentMetric" m ON m."contentId" = c.id
    WHERE c."funnelId" = ${scope.funnelId} AND m.date <= ${scope.to}::date
    GROUP BY c.id
    HAVING MAX(m.date) >= ${scope.from}::date`;

const readAds = ({ funnelId, from, to }: Scope) =>
  prisma.$queryRaw<{ id: string; views: number; spendCents: number }[]>`
    SELECT "contentId" AS id, SUM(impressions)::float8 AS views, SUM("spendCents")::float8 AS "spendCents"
    FROM "AdMetric" WHERE "funnelId" = ${funnelId} AND date BETWEEN ${from}::date AND ${to}::date
    GROUP BY 1`;

/** Rows of "DmLog" or "LinkClick" by content. Null is a post not in the list. */
const countByPost = (scope: Scope, count: Prisma.Sql, table: Prisma.Sql, where: Prisma.Sql) =>
  prisma.$queryRaw<{ id: string | null; count: number }[]>`
    SELECT c.id, ${count}::int AS count
    FROM ${table} x
    LEFT JOIN "Content" c ON c."funnelId" = ${scope.funnelId} AND (x."mediaId" = ANY(c."externalIds")
      OR (x."mediaId" IS NULL AND c.source = 'INSTAGRAM' AND c.key = ${NO_POST_KEY}))
    WHERE x."instagramAccountId" = ${scope.accountId} AND ${where} AND ${inPeriod(sql`x."createdAt"`, scope)}
    GROUP BY 1`;

/** Every content that moved in the period, and one more row for what arrived
 * without a content. The rows add up to the totals of `sumConversions`. */
export async function reportContents(scope: Scope): Promise<ContentRow[]> {
  const [sums, [total], metrics, ads, directs, clicks, arrivals, since] = await Promise.all([
    sumConversions(scope, "content"),
    sumConversions(scope, "total"),
    readMetrics(scope),
    readAds(scope),
    // The button of the opening message logs a second row for the same Direct.
    countByPost(scope, sql`COUNT(*)`, sql`"DmLog"`, sql`x.status = 'SENT' AND x."commentId" NOT LIKE 'reveal:%'`),
    // The same person of countUniqueClicks (lib/tracking/analytics.ts).
    countByPost(
      scope,
      sql`COUNT(DISTINCT x."automationId" || ':' || COALESCE('r:' || x."recipientHash", 'ip:' || x."ipHash", 'click:' || x.id))`,
      sql`"LinkClick"`,
      sql`NOT x."isBot"`
    ),
    countArrivals(scope, "content"),
    countedSince(scope),
  ]);
  const byId = {
    sums: new Map(sums.map(({ key, ...row }) => [key, row])),
    metrics: new Map<string | null, Partial<Activity>>([...metrics, ...ads].map((row) => [row.id, row])),
    directs: new Map(directs.map(({ id, count }) => [id, count])),
    clicks: new Map(clicks.map(({ id, count }) => [id, count])),
    // Without a content nobody clicked a link: see countDirectArrivals.
    arrivals: new Map(arrivals.filter(({ key }) => key !== null).map(({ key, count }) => [key, count])),
  };
  const ids = new Set(Object.values(byId).flatMap((map) => [...map.keys()]));
  const contents = await prisma.content.findMany({
    where: { id: { in: [...ids].filter((id) => id !== null) } },
    select: { id: true, source: true, channel: true, key: true, externalIds: true, title: true, thumbnailUrl: true, permalink: true },
  });
  const calls = total.calls === null ? null : 0;
  // The link of a Direct counts its own clicks. Added to the arrivals, each
  // person would count twice.
  const arrivalsOf = (id: string | null, content: ContentRow["content"]) =>
    since && !(content?.source === "INSTAGRAM" && content.channel === "dm") ? (byId.arrivals.get(id) ?? 0) : null;
  const rowOf = (id: string | null, content: ContentRow["content"], isDirect: boolean) => ({
    ...NO_SUMS,
    calls,
    ...byId.sums.get(id),
    ...{ views: null, comments: null, spendCents: null, ...byId.metrics.get(id) },
    directs: isDirect ? (byId.directs.get(id) ?? 0) : null,
    // Few people of an ad comment. All of them arrive on the site.
    clicks: isDirect && content?.source !== "META_ADS" ? (byId.clicks.get(id) ?? 0) : arrivalsOf(id, content),
    content,
  });
  return [
    ...contents.map(({ key, externalIds, ...content }) =>
      rowOf(content.id, content, externalIds.length > 0 || key === NO_POST_KEY)
    ),
    ...(ids.has(null) ? [rowOf(null, null, true)] : []),
  ];
}

export const reportDays = (scope: Scope) =>
  prisma.$queryRaw<{ date: string; revenueCents: number; leads: number }[]>`
    SELECT to_char(day, 'YYYY-MM-DD') AS date,
      COALESCE(SUM(v."amountCents") FILTER (WHERE v.currency = ${scope.currency}), 0)::float8 AS "revenueCents",
      COUNT(*) FILTER (WHERE v.type = 'LEAD')::int AS leads
    FROM generate_series(${scope.from}::date::timestamp, ${scope.to}::date::timestamp, interval '1 day') day
    LEFT JOIN "Conversion" v ON ${conversionsOf(scope)}
      AND (v."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date = day::date
    GROUP BY day ORDER BY day`;

/** Of who bought for the first time in the period. */
export async function medianDaysToBuy(scope: Scope): Promise<number | null> {
  const [{ days }] = await prisma.$queryRaw<{ days: number | null }[]>`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM first.at - k."firstTouchAt") / 86400)::float8 AS days
    FROM (
      SELECT v."contactId", MIN(v."occurredAt") AS at FROM "Conversion" v
      WHERE v."funnelId" = ${scope.funnelId} AND NOT v."isTest" AND ${PAID_PURCHASE}
      GROUP BY 1
    ) first
    JOIN "Contact" k ON k.id = first."contactId"
    WHERE k."firstTouchAt" IS NOT NULL AND ${inPeriod(sql`first.at`, scope)}`;
  return days;
}

/** What was paid in a currency that does not enter the sums. */
export const otherCurrencies = (scope: Scope) =>
  prisma.$queryRaw<{ currency: string; amountCents: number }[]>`
    SELECT v.currency, SUM(v."amountCents")::float8 AS "amountCents" FROM "Conversion" v
    WHERE ${conversionsOf(scope)} AND v.currency <> ${scope.currency}
    GROUP BY 1 HAVING SUM(v."amountCents") <> 0 ORDER BY 1`;

/** Null when none of the rows was measured. */
export function addActivity(rows: Activity[]): Activity {
  const add = (key: keyof Activity) => {
    const known = rows.map((row) => row[key]).filter((value) => value !== null);
    return known.length ? known.reduce((sum, value) => sum + value, 0) : null;
  };
  return {
    views: add("views"),
    comments: add("comments"),
    directs: add("directs"),
    clicks: add("clicks"),
    spendCents: add("spendCents"),
  };
}
