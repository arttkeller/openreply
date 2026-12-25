import { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import type { Scope } from "@/lib/revenue/report";

const { sql } = Prisma;
const COLUMN = {
  source: sql`x.source::text`,
  content: sql`x."contentId"`,
  page: sql`x.path`,
  site: sql`x."referrerHost"`,
};
const arrivalsOf = ({ funnelId, from, to }: Scope) => ({
  funnelId,
  date: { gte: new Date(from), lte: new Date(to) },
});

/** The arrivals on the site that public/visit.js told, the biggest group first. */
export const countArrivals = (scope: Scope, by: keyof typeof COLUMN, limit: number | null = null) =>
  prisma.$queryRaw<{ key: string | null; count: number }[]>`
    SELECT ${COLUMN[by]} AS key, COUNT(*)::int AS count FROM "Visit" x
    WHERE x."funnelId" = ${scope.funnelId} AND x.date BETWEEN ${scope.from}::date AND ${scope.to}::date
    GROUP BY 1 ORDER BY 2 DESC, 1 NULLS FIRST LIMIT ${limit}::int`;

/** From the first day with the script on: before it, zero would be a guess. */
export const reportArrivals = (scope: Scope) =>
  prisma.$queryRaw<{ date: string; arrivals: number }[]>`
    SELECT to_char(day, 'YYYY-MM-DD') AS date, COUNT(x.id)::int AS arrivals
    FROM generate_series(
      GREATEST(${scope.from}::date, (SELECT MIN(date) FROM "Visit" WHERE "funnelId" = ${scope.funnelId}))::timestamp,
      ${scope.to}::date::timestamp, interval '1 day'
    ) day
    LEFT JOIN "Visit" x ON x."funnelId" = ${scope.funnelId} AND x.date = day::date
    GROUP BY day ORDER BY day`;

/** The day the site began to count. Null for a period that ended before it. */
export async function countedSince({ funnelId, to }: Scope) {
  const { _min } = await prisma.visit.aggregate({ where: { funnelId }, _min: { date: true } });
  const since = _min.date?.toISOString().slice(0, 10);
  return since && since <= to ? since : null;
}

/** The ones that did not say where they came from. Null when nobody counted. */
export const countDirectArrivals = async (scope: Scope) =>
  (await countedSince(scope))
    ? prisma.visit.count({ where: { ...arrivalsOf(scope), source: "DIRECT" } })
    : null;

/** To run in one transaction. The arrivals still count, and are of nobody. */
export const forgetVisitor = (funnelId: string, visitorId: string) => [
  prisma.visit.updateMany({ where: { funnelId, visitorId }, data: { visitorId: null, arrivedAt: null } }),
  prisma.contact.updateMany({ where: { funnelId, visitorId }, data: { visitorId: null } }),
];
