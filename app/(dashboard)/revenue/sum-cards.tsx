import StatCard from "@/components/stat-card";
import { getI18n } from "@/lib/i18n/server";
import { formatCount, formatMoney } from "@/lib/revenue/format";
import type { Sums } from "@/lib/revenue/report";

export async function SumCards({ sums, currency }: { sums: Sums; currency: string }) {
  const { t, locale } = await getI18n();
  return (
    <>
      <StatCard label={t("Net revenue")} value={formatMoney(sums.revenueCents, currency, locale)} />
      <StatCard label={t("Customers")} value={formatCount(sums.customers, locale)} />
      <StatCard label={t("Meetings")} value={formatCount(sums.calls, locale)} />
      <StatCard label={t("Signups")} value={formatCount(sums.leads, locale)} />
    </>
  );
}
