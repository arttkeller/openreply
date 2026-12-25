import { Prisma, type ConversionType, type RevenueSource } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { inPeriod, PAID_PURCHASE, TOUCH, type Scope } from "@/lib/revenue/report";

const { sql } = Prisma;
const DAY_MS = 86_400_000;
/** shortcut: the screen filters this list in the browser. Past it, filter in the database. */
export const MAX_CONTACTS = 5000;

export type ContactRow = {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  isTest: boolean;
  source: RevenueSource;
  contentId: string | null;
  content: string | null;
  /** The furthest step in the period. Other is only a refund or a dispute. */
  stage: "PURCHASE" | "RENEWAL" | "CALL" | "LEAD" | "OTHER";
  /** The last thing the contact did in the period. */
  at: Date;
};

/** Who did anything in the period, tests included. The origin is the one of the
 * purchase, or of the last step without one, so it agrees with the sums. */
export function listContacts(scope: Scope) {
  const { source, contentId } = TOUCH[scope.touch];
  const main = (column: Prisma.Sql) =>
    sql`(array_agg(${column} ORDER BY (${PAID_PURCHASE}) DESC, v."occurredAt" DESC, v.id))[1]`;
  return prisma.$queryRaw<ContactRow[]>`
    SELECT k.id, k.name, k.email, k.phone, k."isTest", moves.source, c.id AS "contentId", c.title AS content, moves.stage, moves.at
    FROM (
      SELECT v."contactId", ${main(source)} AS source, ${main(contentId)} AS "contentId",
        CASE WHEN bool_or(${PAID_PURCHASE}) THEN 'PURCHASE'
          WHEN bool_or(v."amountCents" > 0) THEN 'RENEWAL'
          WHEN bool_or(v.type = 'CALL') THEN 'CALL'
          WHEN bool_or(v.type IN ('LEAD', 'PURCHASE')) THEN 'LEAD' ELSE 'OTHER' END AS stage,
        MAX(v."occurredAt") AS at
      FROM "Conversion" v
      JOIN "Contact" k ON k.id = v."contactId"
      WHERE v."funnelId" = ${scope.funnelId} AND ${inPeriod(sql`v."occurredAt"`, scope)}
        -- A test sale of a real contact, and a refund that failed.
        AND (k."isTest" OR NOT v."isTest") AND NOT (v.type = 'REFUND' AND v."amountCents" = 0)
      GROUP BY 1
    ) moves
    JOIN "Contact" k ON k.id = moves."contactId"
    LEFT JOIN "Content" c ON c.id = moves."contentId"
    ORDER BY moves.at DESC
    LIMIT ${MAX_CONTACTS}`;
}

export type JourneyEvent = {
  kind: ConversionType | "FIRST_TOUCH" | "LAST_TOUCH" | "VISIT";
  /** Null when the notice did not bring the date of the visit. */
  at: Date | null;
  source: RevenueSource | null;
  content: string | null;
  amountCents: number | null;
  currency: string | null;
};

/** The browser dates the touches and the server dates the arrivals. */
const SAME_VISIT_MS = 10 * 60_000;
const MAX_ARRIVALS = 500;

type Arrival = Awaited<ReturnType<typeof readArrivals>>[number];

/** Of who accepted being recognized, the last ones first. */
const readArrivals = async (funnelId: string, visitorId: string) =>
  (
    await prisma.visit.findMany({
      where: { funnelId, visitorId },
      orderBy: { arrivedAt: "desc" },
      take: MAX_ARRIVALS,
      select: { arrivedAt: true, source: true, contentId: true, path: true, content: { select: { title: true } } },
    })
  ).map(({ arrivedAt, ...arrival }) => ({ at: arrivedAt, ...arrival }));

/** The steps keep their order: not all of them have a date. */
function insertByDate(steps: JourneyEvent[], visit: JourneyEvent) {
  const next = steps.findIndex(({ at }) => at && visit.at && at > visit.at);
  return next < 0 ? [...steps, visit] : steps.toSpliced(next, 0, visit);
}

/** What is known of one contact, in order. Null when it is not of the workspace. */
export async function readJourney(workspaceId: string, id: string) {
  const contact = await prisma.contact.findFirst({
    where: { id, funnel: { workspaceId } },
    include: {
      firstContent: { select: { title: true } },
      lastContent: { select: { title: true } },
      conversions: {
        // Without money these did not happen: a free invoice, a refund that failed.
        where: { NOT: { type: { in: ["PURCHASE", "REFUND"] }, amountCents: 0 } },
        orderBy: { occurredAt: "asc" },
        include: { lastContent: { select: { title: true } } },
      },
    },
  });
  if (!contact) return null;
  const { firstTouchAt, lastTouchAt } = contact;
  const conversions = contact.conversions.filter(({ isTest }) => contact.isTest || !isTest);

  const arrivals = contact.visitorId ? await readArrivals(contact.funnelId, contact.visitorId) : [];

  const isOneVisit =
    contact.firstSource === contact.lastSource &&
    contact.firstContentId === contact.lastContentId &&
    (!firstTouchAt || !lastTouchAt || firstTouchAt.getTime() === lastTouchAt.getTime());
  const visit = (kind: JourneyEvent["kind"], at: Date | null, source: RevenueSource, content?: string) => ({
    kind, at, source, content: content ?? null, amountCents: null, currency: null,
  });
  const touches = [
    visit("FIRST_TOUCH", firstTouchAt ?? (isOneVisit ? lastTouchAt : null), contact.firstSource, contact.firstContent?.title),
    ...(isOneVisit ? [] : [visit("LAST_TOUCH", lastTouchAt, contact.lastSource, contact.lastContent?.title)]),
  ].filter(({ at, source }) => at || source !== "DIRECT");

  const purchase = conversions.find(({ type }) => type === "PURCHASE");
  // Both visits came before the site or Stripe told anything, dated or not.
  const steps: JourneyEvent[] = [
    ...touches,
    ...conversions.map(({ type, occurredAt, amountCents, currency, lastSource, lastContentId, lastContent }) => {
      // The person came back by another link between the signup and the purchase.
      const isNewVisit =
        type === "PURCHASE" && (lastSource !== contact.lastSource || lastContentId !== contact.lastContentId);
      return {
        kind: type, at: occurredAt, amountCents, currency,
        source: isNewVisit ? lastSource : null,
        content: (isNewVisit && lastContent?.title) || null,
      };
    }),
  ];
  // The first and the last touch are arrivals too.
  const isTouch = ({ at, source, contentId }: Arrival) =>
    [
      { at: firstTouchAt, source: contact.firstSource, contentId: contact.firstContentId },
      { at: lastTouchAt, source: contact.lastSource, contentId: contact.lastContentId },
    ].some(
      (touch) =>
        touch.source === source &&
        touch.contentId === contentId &&
        Math.abs(Number(touch.at) - Number(at)) < SAME_VISIT_MS
    );
  const visits = arrivals
    .filter((arrival) => !isTouch(arrival))
    .map(({ at, source, content, path }) =>
      visit("VISIT", at, source, [content?.title, path].filter(Boolean).join(" · "))
    );
  return {
    contact,
    touchCount: touches.length + visits.length,
    daysToBuy: purchase && firstTouchAt ? (purchase.occurredAt.getTime() - firstTouchAt.getTime()) / DAY_MS : null,
    events: visits.reduce(insertByDate, steps),
  };
}
