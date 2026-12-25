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
  kind: ConversionType | "FIRST_TOUCH" | "LAST_TOUCH";
  /** Null when the notice did not bring the date of the visit. */
  at: Date | null;
  source: RevenueSource | null;
  content: string | null;
  amountCents: number | null;
  currency: string | null;
};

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
  const events: JourneyEvent[] = [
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
  return {
    contact,
    touchCount: touches.length,
    daysToBuy: purchase && firstTouchAt ? (purchase.occurredAt.getTime() - firstTouchAt.getTime()) / DAY_MS : null,
    events,
  };
}
