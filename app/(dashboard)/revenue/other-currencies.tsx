import { getI18n } from "@/lib/i18n/server";
import { formatMoney } from "@/lib/revenue/format";
import { otherCurrencies, type Scope } from "@/lib/revenue/report";

export async function OtherCurrencies({ scope }: { scope: Scope }) {
  const [{ t, locale }, others] = await Promise.all([getI18n(), otherCurrencies(scope)]);
  if (!others.length) return null;
  const amounts = others
    .map(({ amountCents, currency }) => formatMoney(amountCents, currency, locale))
    .join(", ");
  return <p className="text-sm text-muted">{t("Received in other currencies, out of the sums: {amounts}", { amounts })}</p>;
}
