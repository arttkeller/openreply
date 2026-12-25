import { getI18n } from "@/lib/i18n/server";
import { countedSince } from "@/lib/revenue/arrivals";
import { formatDay } from "@/lib/revenue/format";
import type { Scope } from "@/lib/revenue/report";

/** With days that nobody counted, the clicks are too few and the rates too high. */
export async function CountedSince({ scope }: { scope: Scope }) {
  const [{ t, locale }, since] = await Promise.all([getI18n(), countedSince(scope)]);
  if (!since || since <= scope.from) return null;
  return (
    <p className="text-xs text-muted">
      {t("The arrivals on the site are counted since {date}. The clicks of the days before are incomplete.", {
        date: formatDay(since, locale),
      })}
    </p>
  );
}
