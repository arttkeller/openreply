import { Prisma, type Funnel } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { readAdAccount } from "@/lib/meta/client";
import { findOrCreateContent, joinContents } from "@/lib/revenue/content";
import { unitsOf } from "@/lib/revenue/format";
import { resolveOrigin, type Origin } from "@/lib/revenue/origin";
import { brasiliaDay } from "@/lib/revenue/period";

const DAY_MS = 86_400_000;
/** For this long Meta still corrects the numbers of a day. */
const WINDOW_DAYS = 28;

type Creative = {
  effective_instagram_media_id?: string;
  instagram_permalink_url?: string;
  /** Not sent for an ad made from a post that exists. */
  object_story_spec?: Record<string, unknown>;
  instagram_user_id?: string;
  /** The links of an ad with more than one video or text. */
  asset_feed_spec?: Record<string, unknown>;
  /** What Meta adds to the links of the ad. */
  url_tags?: string;
};
type Ad = { id: string; name: string; creative?: Creative };
type AdDay = {
  ad_id: string;
  date_start: string;
  account_currency: string;
  spend: string;
  impressions: string;
  /** Not sent when nobody clicked. */
  inline_link_clicks?: string;
};
type AdsFunnel = Pick<Funnel, "id" | "siteUrl" | "currency"> & {
  instagramAccount: { instagramId: string } | null;
};

/** The links to the site, wherever the kind of ad keeps them. */
const siteLinks = ({ object_story_spec, asset_feed_spec }: Creative, siteUrl: string) =>
  (JSON.stringify([object_story_spec, asset_feed_spec]).match(/https:\/\/[^"\\\s]+/g) ?? [])
    .filter((link) => URL.canParse(link))
    .map((link) => new URL(link))
    .filter(({ origin }) => origin === siteUrl);

/** What `utm_content` says on the site. Meta fills {{ad.id}} and {{ad.name}} in
 * only when it shows the ad. */
const markOf = ({ id, name }: Ad, queries: URLSearchParams[]) =>
  queries
    .map((query) => query.get("utm_content")?.replaceAll("{{ad.id}}", id).replaceAll("{{ad.name}}", () => name))
    .find((mark) => mark && !mark.includes("{{"));

/** The origin that the site tells for who came from the ad. Null for the ad of
 * another business: an ad account can serve more than one. */
function originOf(ad: Ad, { siteUrl, instagramAccount }: AdsFunnel): Origin | null {
  const { creative = {} } = ad;
  const links = siteLinks(creative, siteUrl);
  const profiles = [creative.instagram_user_id, creative.object_story_spec?.instagram_user_id];
  if (!links.length && !(instagramAccount && profiles.includes(instagramAccount.instagramId))) return null;
  const mark = markOf(ad, [new URLSearchParams(creative.url_tags), ...links.map(({ searchParams }) => searchParams)]);
  return (
    resolveOrigin({ medium: "anuncio", content: mark ?? ad.name }) ?? { source: "META_ADS", channel: null, key: `ad-${ad.id}` }
  );
}

/** The post that Meta made for the ad and that the profile does not show. Who
 * comments on it came from the ad. An ad made from a post of the profile has no
 * `video_data`, `link_data` and the like. */
async function findOwnPost(funnelId: string, contentId: string, { creative }: Ad) {
  const postId = creative?.effective_instagram_media_id;
  if (!postId || !Object.keys(creative.object_story_spec ?? {}).some((key) => key.endsWith("_data"))) return null;
  const known = await prisma.content.findMany({
    where: { funnelId, externalIds: { has: postId }, NOT: { id: contentId } },
    select: { id: true, source: true, publishedAt: true },
  });
  // Another ad has it, or the profile: only a post of the profile has a date.
  return known.some(({ source, publishedAt }) => source === "META_ADS" || publishedAt) ? null : { postId, copies: known.map(({ id }) => id) };
}

async function saveAd(funnelId: string, origin: Origin, ad: Ad): Promise<string> {
  const { id, source } = await findOrCreateContent(funnelId, origin);
  const post = await findOwnPost(funnelId, id, ad);
  // Who arrived by the number of the ad before the first reading: see findContent.
  const numbered = await prisma.content.findMany({ where: { funnelId, key: ad.id, NOT: { id } }, select: { id: true } });
  const copies = [...(post?.copies ?? []), ...numbered.map((copy) => copy.id)];
  const { externalIds } = await prisma.content.findUniqueOrThrow({ where: { id }, select: { externalIds: true } });
  await prisma.$transaction([
    ...copies.flatMap((copy) => joinContents({ id, source }, copy)),
    prisma.content.update({
      where: { id },
      data: {
        title: ad.name,
        permalink: ad.creative?.instagram_permalink_url,
        externalIds: [...new Set([...externalIds, ...(post ? [post.postId] : [])])],
      },
    }),
  ]);
  return id;
}

/** A day stays with the content it was first read for, whatever the ad is called
 * today: who came on that day carries the mark of then. */
const saveDays = (funnelId: string, contentId: string, days: AdDay[], units: number) =>
  prisma.$executeRaw`
    INSERT INTO "AdMetric" ("funnelId", "adId", date, "contentId", "spendCents", impressions, clicks)
    VALUES ${Prisma.join(
      days.map(
        ({ ad_id, date_start, spend, impressions, inline_link_clicks = 0 }) =>
          Prisma.sql`(${funnelId}, ${ad_id}, ${date_start}::date, ${contentId},
            ${Math.round(Number(spend) * units)}, ${Number(impressions)}, ${Number(inline_link_clicks)})`
      )
    )}
    ON CONFLICT ("funnelId", "adId", date) DO UPDATE SET
      "spendCents" = EXCLUDED."spendCents", impressions = EXCLUDED.impressions, clicks = EXCLUDED.clicks`;

/** Reads what each ad of the business spent on each closed day, and answers how
 * many ads it found.
 * shortcut: Meta leaves a deleted or archived ad out, so what it spent on its
 * last day is lost. Read it by the id of the ad if that starts to happen often. */
export async function collectAds(funnel: AdsFunnel, accountId: string, token: string): Promise<number> {
  const now = Date.now();
  const [adDays, ads] = await Promise.all([
    readAdAccount<AdDay>(token, `${accountId}/insights`, {
      level: "ad",
      time_increment: "1",
      limit: "500",
      fields: "ad_id,spend,impressions,inline_link_clicks,account_currency",
      time_range: JSON.stringify({ since: brasiliaDay(now - WINDOW_DAYS * DAY_MS), until: brasiliaDay(now - DAY_MS) }),
    }),
    readAdAccount<Ad>(token, `${accountId}/ads`, {
      limit: "100",
      fields:
        "id,name,creative{effective_instagram_media_id,instagram_permalink_url,instagram_user_id,object_story_spec,asset_feed_spec,url_tags}",
    }),
  ]);
  if (adDays.some(({ account_currency }) => account_currency !== funnel.currency))
    throw new Error("This ad account spends in another currency.");

  const units = unitsOf(funnel.currency);
  let count = 0;
  for (const ad of ads) {
    const days = adDays.filter(({ ad_id }) => ad_id === ad.id);
    const origin = days.length ? originOf(ad, funnel) : null;
    if (!origin) continue;
    await saveDays(funnel.id, await saveAd(funnel.id, origin, ad), days, units);
    count++;
  }
  await prisma.funnel.update({ where: { id: funnel.id }, data: { lastAdsReadAt: new Date(now) } });
  return count;
}
