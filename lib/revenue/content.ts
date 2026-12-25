import type { Contact } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { resolveOrigin, type Origin, type Utm } from "@/lib/revenue/origin";

const postIdOf = (key: string) => /^ig-(\d+)$/.exec(key)?.[1];

export async function findContent(funnelId: string, { source, key }: Origin): Promise<string | null> {
  const postId = postIdOf(key);
  const known = await prisma.content.findFirst({
    where: { funnelId, source, ...(postId ? { externalIds: { has: postId } } : { key }) },
    select: { id: true },
  });
  return known?.id ?? null;
}

/** The content behind an origin. A new one is named after its key until the
 * daily collection brings the title and the cover. */
export async function findOrCreateContent(funnelId: string, origin: Origin): Promise<string> {
  const known = await findContent(funnelId, origin);
  if (known) return known;
  const { source, channel, key } = origin;
  const postId = postIdOf(key);
  const { id } = await prisma.content.upsert({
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
    select: { id: true },
  });
  return id;
}

export type Origins = Pick<
  Contact,
  "firstSource" | "firstContentId" | "lastSource" | "lastContentId"
>;

async function findVisit(funnelId: string, utm: Utm) {
  const origin = resolveOrigin(utm);
  return (
    origin && {
      source: origin.source,
      contentId: await findOrCreateContent(funnelId, origin),
    }
  );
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
