import StatCard from "@/components/stat-card";
import { getI18n } from "@/lib/i18n/server";
import { listContacts, MAX_CONTACTS } from "@/lib/revenue/contacts";
import { formatCount, formatDecimal, formatMoney } from "@/lib/revenue/format";
import { medianDaysToBuy, sumConversions } from "@/lib/revenue/report";
import { readView, type Query } from "@/lib/revenue/view";
import { RevenueHeader } from "../controls";
import { NoFunnel } from "../no-funnel";
import { ContactTable } from "./contact-table";
import { ExcludeAccount } from "./exclude-account";
import { OnlyManagers } from "./only-managers";

export default async function ContactsPage({ searchParams }: { searchParams: Query }) {
  const view = await readView(searchParams);
  if (!view) return <NoFunnel />;
  if (!view.canManage) return <OnlyManagers />;
  const { scope, header } = view;
  const [{ t, label, locale }, contacts, daysToBuy, [total], sources] = await Promise.all([
    getI18n(),
    listContacts(scope),
    medianDaysToBuy(scope),
    sumConversions(scope, "total"),
    sumConversions(scope, "source"),
  ]);
  const best = sources
    .filter(({ revenueCents }) => revenueCents > 0)
    .sort((a, b) => b.revenueCents - a.revenueCents)[0]?.key;

  return (
    <div className="space-y-6">
      <RevenueHeader {...header} />
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label={t("Contacts")} value={formatCount(contacts.filter(({ isTest }) => !isTest).length, locale)} />
        <StatCard label={t("Days until buying (median)")} value={formatDecimal(daysToBuy, locale)} />
        <StatCard label={t("Net revenue")} value={formatMoney(total.revenueCents, scope.currency, locale)} />
        <StatCard label={t("Source with most revenue")} value={best ? label(best) : "—"} />
      </div>
      {contacts.length === MAX_CONTACTS && (
        <p className="text-sm text-muted">
          {t("Showing the last {count} contacts. Choose a shorter period to see the others.", { count: MAX_CONTACTS })}
        </p>
      )}
      <ContactTable contacts={contacts} fileName={`contacts-${scope.from}-${scope.to}.csv`} />
      <ExcludeAccount funnelId={scope.funnelId} />
    </div>
  );
}
