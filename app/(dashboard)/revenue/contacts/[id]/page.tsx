import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import StatCard from "@/components/stat-card";
import { getI18n } from "@/lib/i18n/server";
import type { StaticMessageKey } from "@/lib/i18n";
import { readJourney, type JourneyEvent } from "@/lib/revenue/contacts";
import { formatDate, formatDateTime, formatDecimal, formatMoney } from "@/lib/revenue/format";
import { canManageWorkspace, getCurrentWorkspaceContext } from "@/lib/workspace-access";
import { OnlyManagers } from "../only-managers";
import { ContactButtons } from "./contact-buttons";

const EVENT: Record<JourneyEvent["kind"], StaticMessageKey> = {
  FIRST_TOUCH: "First touch",
  LAST_TOUCH: "Last touch",
  VISIT: "Arrived on the site",
  LEAD: "Signed up",
  CALL: "Booked a meeting",
  PURCHASE: "Bought",
  RENEWAL: "Renewed",
  UPGRADE: "Changed plan",
  REFUND: "Got a refund",
  DISPUTE: "Disputed the charge",
};

type ContactPageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string>>;
};

export default async function ContactPage({ params, searchParams }: ContactPageProps) {
  const context = await getCurrentWorkspaceContext();
  if (!context) redirect("/login");
  if (!canManageWorkspace(context.role)) return <OnlyManagers />;
  const [{ t, locale }, journey] = await Promise.all([
    getI18n(),
    params.then(({ id }) => readJourney(context.workspaceId, id)),
  ]);
  if (!journey) notFound();
  const { contact, touchCount, daysToBuy, events } = journey;
  const { id, funnelId, externalId, isTest, name, email, phone, firstTouchAt } = contact;
  const listHref = `/revenue/contacts?${new URLSearchParams(await searchParams)}`;

  return (
    <div className="space-y-6">
      <Link href={listHref} className="text-sm text-muted hover:text-foreground">
        ← {t("All contacts")}
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="break-words text-lg font-semibold">
            {name ?? email ?? t("No name")}
            {isTest && (
              <span className="ml-2 rounded border border-border px-1.5 py-0.5 align-middle text-xs font-medium text-muted">
                {t("Test")}
              </span>
            )}
          </h2>
          <p className="break-words text-sm text-muted">{[name && email, phone].filter(Boolean).join(" · ")}</p>
        </div>
        <ContactButtons contact={{ id, funnelId, externalId, isTest }} listHref={listHref} />
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
        <StatCard label={t("Known visits")} value={touchCount} />
        <StatCard label={t("First touch")} value={firstTouchAt ? formatDate(firstTouchAt, locale) : "—"} />
        <StatCard label={t("Days until buying")} value={formatDecimal(daysToBuy, locale)} />
      </div>
      <Journey events={events} touchCount={touchCount} />
    </div>
  );
}

async function Journey({ events, touchCount }: { events: JourneyEvent[]; touchCount: number }) {
  const { t, label, locale } = await getI18n();
  return (
    <section className="panel rounded p-4 sm:p-6">
      <h3 className="text-sm font-semibold">{t("Journey")}</h3>
      <ol className="mt-4 space-y-5 border-l border-border pl-5">
        {events.map(({ kind, at, source, content, amountCents, currency }, index) => (
          <li key={index} className="relative text-sm">
            <span
              aria-hidden="true"
              className="absolute -left-[25px] top-1.5 h-2 w-2 rounded-full bg-accent-hover ring-2 ring-surface"
            />
            <p className="font-medium">
              {t(EVENT[kind])}
              {currency && amountCents !== 0 && (
                <span className="ml-2 font-normal tabular-nums">{formatMoney(amountCents, currency, locale)}</span>
              )}
            </p>
            {source && <p className="break-words">{[label(source), content].filter(Boolean).join(" · ")}</p>}
            <p className="text-muted">{at ? formatDateTime(at, locale) : t("Date not known")}</p>
          </li>
        ))}
      </ol>
      {touchCount === 0 && (
        <p className="mt-4 text-sm text-muted">{t("The first visit did not say where it came from.")}</p>
      )}
    </section>
  );
}
