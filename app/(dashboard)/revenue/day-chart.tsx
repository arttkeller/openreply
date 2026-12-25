"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useI18n } from "@/lib/i18n/provider";
import { formatCount, formatDay, formatMoney } from "@/lib/revenue/format";
import { BUTTON, Segments } from "./controls";

// --color-accent-hover, --color-border and --color-muted in globals.css.
const BAR = "#ea580c";
const GRID = "#e4e4e7";
const TICK = { fill: "#71717a", fontSize: 12 };

const NAMES = { revenueCents: "Net revenue", leads: "Signups", arrivals: "Arrivals" } as const;
type Metric = keyof typeof NAMES;
type DayChartProps = {
  /** The first one opens the chart. */
  metrics: Metric[];
  days: ({ date: string } & Partial<Record<Metric, number>>)[];
  currency: string;
};

export function DayChart({ metrics, days, currency }: DayChartProps) {
  const { t, locale } = useI18n();
  const [metric, setMetric] = useState(metrics[0]);
  const [isTable, setIsTable] = useState(false);
  const isMoney = metric === "revenueCents";
  const name = t(NAMES[metric]);
  const show = (value: number) => (isMoney ? formatMoney(value, currency, locale) : formatCount(value, locale));
  const tick = (value: number) =>
    isMoney
      ? formatMoney(value, currency, locale, { notation: "compact", minimumFractionDigits: 0, maximumFractionDigits: 1 })
      : formatCount(value, locale);

  return (
    <section className="panel rounded p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {metrics.length > 1 ? (
          <Segments
            label={t("What the chart shows")}
            options={metrics.map((value) => ({ value, label: t(NAMES[value]) }))}
            value={metric}
            onSelect={(value) => setMetric(value as Metric)}
          />
        ) : (
          <h2 className="text-sm font-semibold">{name}</h2>
        )}
        <button type="button" onClick={() => setIsTable(!isTable)} className={BUTTON}>
          {isTable ? t("Show chart") : t("Show table")}
        </button>
      </div>
      {isTable ? (
        <div className="mt-4 max-h-72 overflow-y-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-xs text-muted">
                <th scope="col" className="py-2 text-left font-medium">{t("Date")}</th>
                <th scope="col" className="py-2 text-right font-medium">{name}</th>
              </tr>
            </thead>
            <tbody>
              {days.toReversed().map((day) => (
                <tr key={day.date} className="border-b border-border last:border-0">
                  <td className="py-2">{formatDay(day.date, locale)}</td>
                  <td className="py-2 text-right tabular-nums">{show(day[metric] ?? 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : days.every((day) => !day[metric]) ? (
        <p className="py-16 text-center text-sm text-muted">{t("Nothing happened in this period.")}</p>
      ) : (
        <div className="mt-6 h-56 sm:h-64">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={days} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} accessibilityLayer>
              <CartesianGrid vertical={false} stroke={GRID} />
              <XAxis
                dataKey="date"
                tickFormatter={(day) => formatDay(day, locale)}
                tick={TICK}
                stroke={GRID}
                tickLine={false}
                minTickGap={24}
              />
              <YAxis tickFormatter={tick} tick={TICK} stroke={GRID} tickLine={false} width={64} allowDecimals={isMoney} />
              <Tooltip
                cursor={{ fill: GRID, opacity: 0.5 }}
                isAnimationActive={false}
                contentStyle={{ borderRadius: 4, borderColor: GRID, fontSize: 12 }}
                itemStyle={{ color: "#18181b" }}
                labelFormatter={(day) => formatDay(String(day), locale)}
                formatter={(value) => [show(Number(value)), name]}
              />
              <Bar dataKey={metric} fill={BAR} maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
