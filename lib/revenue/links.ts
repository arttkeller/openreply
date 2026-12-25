import { resolveOrigin, type Origin } from "@/lib/revenue/origin";

/** Their name is the utm_medium. */
export const INSTAGRAM_PLACES = ["bio", "story", "destaque"] as const;
export const OTHER_PLACES = ["YOUTUBE", "X", "FACEBOOK", "LINKEDIN", "OTHER"] as const;
export const PLACES = [...INSTAGRAM_PLACES, ...OTHER_PLACES] as const;
type Place = (typeof PLACES)[number];

const LINK = "link";
const MAX_NAME = 48;

const utmOf = (place: Place) => {
  if (INSTAGRAM_PLACES.some((name) => name === place)) return { source: "instagram", medium: place };
  return { source: place === "OTHER" ? LINK : place.toLowerCase(), medium: LINK };
};

type LinkFields = { page: string; siteUrl: string; place: Place; name: string };

/** The address of a page of the site, marked so that everything it brings goes to
 * the content of this link alone. */
export function markLink({ page, siteUrl, place, name }: LinkFields): { url: string; origin: Origin } {
  const url = new URL(page);
  // public/visit.js only counts the arrivals of this site.
  if (!url.href.startsWith(`${siteUrl}/`)) throw new Error("The page is not on the site.");
  const { source, medium } = utmOf(place);
  const readable = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, MAX_NAME);
  // The medium comes first: a name like "ad-…" or "ig-…" would mean an ad or a Direct.
  const content = `${medium}-${readable}-${crypto.randomUUID().slice(0, 6)}`.replace(/-+/g, "-");
  const utm = { source, medium, content };
  for (const [key, value] of Object.entries(utm)) url.searchParams.set(`utm_${key}`, value);
  return { url: url.href, origin: resolveOrigin(utm)! };
}
