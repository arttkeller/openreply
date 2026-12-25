const DAY_MS = 86_400_000;
export const PERIOD_PRESETS = [7, 30, 90];
const DEFAULT_DAYS = 30;
const MAX_DAYS = 730;

export type Period = {
  /** Which shortcut it is, or null for free dates. */
  days: number | null;
  from: string;
  to: string;
};

/** The day of an instant in Brasilia, as YYYY-MM-DD. */
export const brasiliaDay = (at: Date | number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(at);

const minusDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10);

function readDay(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value)) return null;
  // February 31st turns into March when it is parsed.
  return !Number.isNaN(Date.parse(value)) && minusDays(value, 0) === value ? value : null;
}

/** The period written in the address. Anything else is the last 30 days. */
export function readPeriod(query: Record<string, unknown>, now = new Date()): Period {
  const [from, to] = [readDay(query.from), readDay(query.to)].sort();
  if (from && to) {
    const oldest = minusDays(to, MAX_DAYS);
    return { days: null, from: from < oldest ? oldest : from, to };
  }
  const days = PERIOD_PRESETS.find((preset) => String(preset) === query.days) ?? DEFAULT_DAYS;
  const today = brasiliaDay(now);
  return { days, from: minusDays(today, days - 1), to: today };
}

export const daysIn = ({ from, to }: Pick<Period, "from" | "to">) =>
  (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;

/** The same number of days, right before. */
export const periodBefore = (period: Pick<Period, "from" | "to">) => ({
  from: minusDays(period.from, daysIn(period)),
  to: minusDays(period.from, 1),
});
