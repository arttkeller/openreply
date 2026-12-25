import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { getRedisConnection } from "@/lib/queue/client";
import { findContent, findOrCreateContent, isTestVisit } from "@/lib/revenue/content";
import { resolveOrigin, type Origin } from "@/lib/revenue/origin";
import { brasiliaDay } from "@/lib/revenue/period";
import { hashClickIp } from "@/lib/tracking/server";
import { withinTimeout } from "@/lib/utils/within-timeout";

const DAY_MS = 86_400_000;
const LIMIT_SECONDS = 60;
const MAX_OF_ADDRESS = 60;
const MAX_OF_SITE = 600;
const MAX_PATH = 200;
const MAX_NEW_CONTENTS_A_DAY = 500;

const COUNT_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
if count == 1 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end
return count`;

/** What public/visit.js sends. Anyone can send it too. */
const visitSchema = z.object({
  id: z.uuid().optional(),
  // Only of who accepted it.
  visitor: z.uuid().optional(),
  /** How many seconds ago the person arrived. */
  ago: z.number().min(0).max(DAY_MS / 1000).catch(0),
  path: z
    .string()
    .startsWith("/")
    // Anyone can write a link, so an address someone put in it is never kept.
    .transform((path) => path.split(/[?#]/)[0].replace(/(?<![^/])[^/]*(?:@|%40)[^/]*/g, "…").slice(0, MAX_PATH)),
  source: z.string().nullish(),
  medium: z.string().nullish(),
  content: z.string().nullish(),
  referrer: z.string().regex(/^[a-z0-9.-]{1,100}$/).nullish().catch(null),
});

async function isWithinLimit(key: string, max: number) {
  const count = await withinTimeout(getRedisConnection().eval(COUNT_SCRIPT, 1, `rate:visit:${key}`, LIMIT_SECONDS));
  return Number(count) <= max;
}

/** A new campaign becomes a content on its first visit. Anyone can make one up,
 * so a day only takes so many. */
async function contentOf(funnelId: string, origin: Origin) {
  const known = await findContent(funnelId, origin);
  if (known) return known;
  const added = await prisma.content.count({
    where: { funnelId, createdAt: { gte: new Date(Date.now() - DAY_MS) } },
  });
  return added < MAX_NEW_CONTENTS_A_DAY ? findOrCreateContent(funnelId, origin) : null;
}

type Sender = { funnelId: string; site: string | null; ip: string | null };

export async function recordVisit({ funnelId, site, ip }: Sender, rawBody: string) {
  // The address is only in Redis, coded, and only for this minute.
  if (!(await isWithinLimit(`${hashClickIp(ip)}`, MAX_OF_ADDRESS))) return;
  const funnel = await prisma.funnel.findUnique({ where: { id: funnelId }, select: { siteUrl: true } });
  if (!funnel || funnel.siteUrl !== site) return;
  // Someone with many addresses, or who makes them up, stops here.
  if (!(await isWithinLimit(`funnel:${funnelId}`, MAX_OF_SITE))) return;

  const { id, visitor, ago, path, referrer, ...utm } = visitSchema.parse(JSON.parse(rawBody));
  // Coming back from paying is not an arrival.
  if (isTestVisit(utm) || /(^|\.)stripe\.com$/.test(referrer ?? "")) return;
  const origin = resolveOrigin(utm);
  const content = origin && (await contentOf(funnelId, origin));
  await prisma.visit.createMany({
    data: {
      id,
      funnelId,
      date: new Date(`${brasiliaDay(Date.now())}T00:00:00Z`),
      path,
      source: content?.source ?? origin?.source ?? "DIRECT",
      contentId: content?.id,
      referrerHost: referrer,
    },
    // Told again to be tied to the person, or the two notices crossed.
    skipDuplicates: true,
  });
  if (id && visitor)
    await prisma.visit.updateMany({
      where: { id, funnelId },
      data: { visitorId: visitor, arrivedAt: new Date(Date.now() - ago * 1000) },
    });
}
