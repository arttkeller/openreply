import type { Locale } from "@/lib/i18n";

const NONE = "—";
const TIME_ZONE = "America/Sao_Paulo";
type Value = number | null;

/** How many of the smallest unit make one: some currencies have no cents. */
export const unitsOf = (currency: string) =>
  10 ** (new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2);

/** Every amount is in the smallest unit of the currency, as Stripe counts. */
export function formatMoney(
  amount: Value,
  currency: string,
  locale: Locale,
  options: Intl.NumberFormatOptions = {}
) {
  if (amount === null) return NONE;
  return new Intl.NumberFormat(locale, { style: "currency", currency, ...options }).format(amount / unitsOf(currency));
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

/** How many times the money came back. */
export const formatRatio = (value: Value, locale: Locale) =>
  value === null ? NONE : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value)}x`;

/** A day written as YYYY-MM-DD. */
export const formatDay = (day: string, locale: Locale) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", timeZone: "UTC" });

export const formatDate = (date: Date, locale: Locale) =>
  date.toLocaleDateString(locale, { dateStyle: "medium", timeZone: TIME_ZONE });

export const formatDateTime = (date: Date, locale: Locale) =>
  date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone: TIME_ZONE });
