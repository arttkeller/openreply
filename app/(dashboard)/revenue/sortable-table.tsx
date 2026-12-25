"use client";

import { useState, type ReactNode } from "react";
import { useI18n } from "@/lib/i18n/provider";

export type Column<Row> = {
  key: string;
  label: string;
  /** Null, a value nobody has, goes last in both directions. */
  value: (row: Row) => string | number | null;
  show: (row: Row) => ReactNode;
  isText?: boolean;
};
/** Without accents or capitals, so "relogio" finds "Relógio". */
export const searchable = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

type Sort = { key: string; isAscending: boolean };

function compare(a: string | number | null, b: string | number | null, { isAscending }: Sort) {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  const order = typeof a === "string" ? a.localeCompare(String(b)) : a - Number(b);
  return isAscending ? order : -order;
}

/** On a phone the numbers scroll sideways and the first column stays. */
export function SortableTable<Row>({
  columns,
  rows,
  rowKey,
  initialSort,
  empty,
}: {
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  initialSort: string;
  empty: string;
}) {
  const { t } = useI18n();
  const [sort, setSort] = useState<Sort>({ key: initialSort, isAscending: false });
  const sorted = columns.find(({ key }) => key === sort.key) ?? columns[0];
  const ordered = [...rows].sort((a, b) => compare(sorted.value(a), sorted.value(b), sort));
  const cell = (index: number, isText?: boolean) =>
    `${index ? "px-2" : "sticky left-0 z-10 bg-surface pr-2"} ${isText ? "text-left" : "text-right tabular-nums"}`;

  if (!rows.length) return <p className="py-8 text-center text-sm text-muted">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-xs text-muted">
            {columns.map(({ key, label, isText }, index) => (
              <th
                key={key}
                scope="col"
                aria-sort={key === sorted.key ? (sort.isAscending ? "ascending" : "descending") : undefined}
                className={`py-2 align-bottom font-medium ${cell(index, isText)}`}
              >
                <button
                  type="button"
                  title={t("Sort by {column}", { column: label })}
                  onClick={() =>
                    setSort({ key, isAscending: key === sort.key ? !sort.isAscending : Boolean(isText) })
                  }
                  className={`hover:text-foreground ${isText ? "text-left" : "text-right"}`}
                >
                  {label}
                  {key === sorted.key && <span aria-hidden="true">{sort.isAscending ? " ↑" : " ↓"}</span>}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ordered.map((row) => (
            <tr key={rowKey(row)} className="border-b border-border last:border-0">
              {columns.map(({ key, show, isText }, index) => (
                <td key={key} className={`py-3 ${index ? "whitespace-nowrap" : ""} ${cell(index, isText)}`}>
                  {show(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
