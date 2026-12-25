import type { Locale } from "@/lib/i18n";

const NONE = "—";
const TIME_ZONE = "America/Sao_Paulo";
type Value = number | null;

/** Stripe counts in the smallest unit, and some currencies have no cents. */
export function formatMoney(
  amount: Value,
  currency: string,
  locale: Locale,
  options: Intl.NumberFormatOptions = {}
) {
  if (amount === null) return NONE;
  const money = { style: "currency", currency } as const;
  const { maximumFractionDigits = 2 } = new Intl.NumberFormat(locale, money).resolvedOptions();
  return new Intl.NumberFormat(locale, { ...money, ...options }).format(amount / 10 ** maximumFractionDigits);
}

export const formatCount = (value: Value, locale: Locale) =>
  value === null
    ? NONE
    : new Intl.NumberFormat(
        locale,
        value >= 10_000 ? { notation: "compact", maximumFractionDigits: 1 } : {}
      ).format(value);

export const formatPercent = (value: Value, locale: Locale) =>
  value === null
    ? NONE
    : // 3 signups of 20,000 views are few, not 0%.
      new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: Math.abs(value) < 0.01 ? 2 : 1 }).format(value);

export const formatDecimal = (value: Value, locale: Locale) =>
  value === null ? NONE : new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);

/** A day written as YYYY-MM-DD. */
export const formatDay = (day: string, locale: Locale) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", timeZone: "UTC" });

export const formatDate = (date: Date, locale: Locale) =>
  date.toLocaleDateString(locale, { dateStyle: "medium", timeZone: TIME_ZONE });

export const formatDateTime = (date: Date, locale: Locale) =>
  date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone: TIME_ZONE });
