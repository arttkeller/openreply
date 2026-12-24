import type { RevenueSource } from "@/app/generated/prisma/client";

export type Utm = {
  source?: string | null;
  medium?: string | null;
  content?: string | null;
};
export type Origin = {
  source: RevenueSource;
  channel: string | null;
  /** Names the content inside its source: `ig-<post>`, `ad-<name>`, `instagram-bio`. */
  key: string;
};

const NETWORKS = new Map<string, RevenueSource>([
  ["instagram", "INSTAGRAM"],
  ["ig", "INSTAGRAM"],
  ["youtube", "YOUTUBE"],
  ["x", "X"],
  ["twitter", "X"],
  ["facebook", "FACEBOOK"],
  ["linkedin", "LINKEDIN"],
]);
const PAID = new Set(["anuncio", "cpc", "paid"]);
const MAX_KEY = 64;

/** Anyone can write a link, so an address someone put in it is never kept. */
function plain(value: string | null | undefined): string | null {
  if (!value || /@|%40/.test(value)) return null;
  const text = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .slice(0, MAX_KEY)
    .replace(/^-+|-+$/g, "");
  return text || null;
}

/** The first rule that fits wins. Null when the link does not say where it was. */
export function resolveOrigin(utm: Utm): Origin | null {
  const source = plain(utm.source);
  const medium = plain(utm.medium);
  const content = plain(utm.content);
  const key = content ?? (source && [source, medium].filter(Boolean).join("-").slice(0, MAX_KEY));
  if (!key) return null;

  if (content?.startsWith("ad-") || PAID.has(medium ?? ""))
    return { source: "META_ADS", channel: null, key };
  if (content?.startsWith("ig-")) return { source: "INSTAGRAM", channel: "dm", key };
  const network = NETWORKS.get(source ?? "");
  if (network) return { source: network, channel: medium, key };
  return { source: "OTHER", channel: source, key };
}
