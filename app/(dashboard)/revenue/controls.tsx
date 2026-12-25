"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { FormEvent } from "react";
import { useI18n } from "@/lib/i18n/provider";
import { PERIOD_PRESETS } from "@/lib/revenue/period";
import type { Touch } from "@/lib/revenue/report";

export const FIELD =
  "rounded border border-border bg-background px-3 py-1.5 text-sm text-foreground outline-none focus:border-accent/40";
export const BUTTON =
  "rounded border border-border px-3 py-1.5 text-sm font-medium text-muted hover:border-border-hover hover:text-foreground disabled:opacity-50";

type Segment = { value: string; label: string };
type SegmentsProps = {
  label: string;
  options: Segment[];
  value: string | null;
  onSelect: (value: string) => void;
};

export function Segments({ label, options, value, onSelect }: SegmentsProps) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex w-fit max-w-full overflow-x-auto rounded border border-border bg-surface p-1"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onSelect(option.value)}
          className={`shrink-0 rounded px-3 py-1 text-sm ${
            option.value === value
              ? "bg-background font-medium text-foreground shadow-sm"
              : "text-muted hover:text-foreground"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** The state of the screens lives in the address, so a link opens the same view. */
function useSetQuery() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(changes))
      if (value) next.set(name, value);
      else next.delete(name);
    router.push(`${pathname}?${next}`, { scroll: false });
  };
}

function QuerySegments({ name, ...segments }: Omit<SegmentsProps, "onSelect"> & { name: string }) {
  const setQuery = useSetQuery();
  return <Segments {...segments} onSelect={(value) => setQuery({ [name]: value })} />;
}

export const ALL_SOURCES = "all";

export function SourceTabs({ sources, value }: { sources: string[]; value: string }) {
  const { t, label } = useI18n();
  return (
    <QuerySegments
      name="source"
      label={t("Source")}
      options={[ALL_SOURCES, ...sources].map((source) => ({ value: source, label: label(source) }))}
      value={value}
    />
  );
}

type BusinessProps = { funnels: { id: string; name: string }[]; funnelId: string };

export function BusinessSelect({ funnels, funnelId }: BusinessProps) {
  const { t } = useI18n();
  const setQuery = useSetQuery();
  if (funnels.length < 2) return null;
  return (
    <select
      aria-label={t("Business")}
      value={funnelId}
      onChange={(event) => setQuery({ funnel: event.target.value })}
      className={FIELD}
    >
      {funnels.map(({ id, name }) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </select>
  );
}

type HeaderProps = BusinessProps & {
  days: number | null;
  from: string;
  to: string;
  /** Null on a screen that it does not change. */
  touch: Touch | null;
};

export function RevenueHeader({ days, from, to, touch, ...business }: HeaderProps) {
  const { t } = useI18n();
  const setQuery = useSetQuery();
  function applyDates(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const dates = new FormData(event.currentTarget);
    setQuery({ from: String(dates.get("from")), to: String(dates.get("to")), days: null });
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <BusinessSelect {...business} />
        <Segments
          label={t("Period")}
          options={PERIOD_PRESETS.map((count) => ({ value: String(count), label: t("{count} days", { count }) }))}
          value={days === null ? null : String(days)}
          onSelect={(value) => setQuery({ days: value, from: null, to: null })}
        />
        <form key={from + to} onSubmit={applyDates} className="flex flex-wrap items-center gap-2">
          <input type="date" name="from" aria-label={t("First day")} defaultValue={from} required className={FIELD} />
          <input type="date" name="to" aria-label={t("Last day")} defaultValue={to} required className={FIELD} />
          <button className={BUTTON}>{t("Apply")}</button>
        </form>
        {touch && (
          <QuerySegments
            name="touch"
            label={t("Which visit gets the credit")}
            options={[
              { value: "last", label: t("Last touch") },
              { value: "first", label: t("First touch") },
            ]}
            value={touch}
          />
        )}
      </div>
      {touch && (
        <p className="text-xs text-muted">
          {touch === "last"
            ? t("Each signup and sale counts for the last visit that said where it came from.")
            : t("Each signup and sale counts for the first visit that said where it came from.")}
        </p>
      )}
    </div>
  );
}
