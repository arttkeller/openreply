"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { useI18n } from "@/lib/i18n/provider";
import type { ContactRow } from "@/lib/revenue/contacts";
import { formatDate } from "@/lib/revenue/format";
import { brasiliaDay } from "@/lib/revenue/period";
import { toCsv } from "@/lib/utils/csv";
import { BUTTON, FIELD, Segments } from "../controls";
import { searchable, SortableTable, type Column } from "../sortable-table";

const ALL = "all";
const TESTS = "tests";

function download(name: string, text: string) {
  // The mark at the start makes Excel read the accents.
  const url = URL.createObjectURL(new Blob(["\uFEFF", text], { type: "text/csv;charset=utf-8" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  URL.revokeObjectURL(url);
}

export function ContactTable({ contacts, fileName }: { contacts: ContactRow[]; fileName: string }) {
  const { t, label, locale } = useI18n();
  const query = useSearchParams().toString();
  const [chosen, setChosen] = useState({ tab: ALL, source: ALL, content: ALL });
  const [search, setSearch] = useState("");

  const sources = [...new Set(contacts.map((contact) => contact.source))];
  const contents = new Map(contacts.map((contact) => [contact.contentId ?? "", contact.content ?? ""]));
  contents.delete("");
  const hasTests = contacts.some(({ isTest }) => isTest);
  // Another period can leave a chosen filter without its option.
  const tab = chosen.tab === TESTS && !hasTests ? ALL : chosen.tab;
  const source = sources.find((option) => option === chosen.source) ?? ALL;
  const content = contents.has(chosen.content) ? chosen.content : ALL;

  const wanted = searchable(search);
  const found = contacts.filter(
    (contact) =>
      contact.isTest === (tab === TESTS) &&
      (tab === ALL || tab === TESTS || contact.stage === tab) &&
      (source === ALL || contact.source === source) &&
      (content === ALL || contact.contentId === content) &&
      [contact.name, contact.email].some((text) => searchable(text ?? "").includes(wanted))
  );

  const text = (
    key: string,
    columnLabel: string,
    value: (contact: ContactRow) => string | null
  ): Column<ContactRow> => ({
    key,
    label: columnLabel,
    isText: true,
    value,
    show: (contact) => <span className="text-muted">{value(contact) ?? "—"}</span>,
  });
  const columns: Column<ContactRow>[] = [
    {
      ...text("name", t("Name"), ({ name, email }) => name ?? email),
      show: ({ id, name, email }) => (
        <Link
          href={`/revenue/contacts/${id}?${query}`}
          className="block w-32 truncate font-medium hover:underline sm:w-48"
        >
          {name ?? email ?? t("No name")}
        </Link>
      ),
    },
    text("email", t("Email"), ({ email }) => email),
    text("phone", t("Phone"), ({ phone }) => phone),
    text("source", t("Source"), (contact) => label(contact.source)),
    text("stage", t("Type"), ({ stage }) => label(stage)),
    {
      ...text("content", t("Content"), (contact) => contact.content),
      show: (contact) => <span className="block max-w-48 truncate text-muted">{contact.content ?? "—"}</span>,
    },
    {
      key: "at",
      label: t("Date"),
      value: ({ at }) => at.getTime(),
      show: ({ at }) => <span className="text-muted">{formatDate(at, locale)}</span>,
    },
  ];

  function exportCsv() {
    const rows = found.map((contact) =>
      columns.map(({ key, value }) => (key === "at" ? brasiliaDay(contact.at) : String(value(contact) ?? "")))
    );
    // Excel splits the columns with the separator of the language of the computer.
    download(fileName, toCsv([columns.map((column) => column.label), ...rows], locale === "pt-BR" ? ";" : ","));
  }

  return (
    <section className="panel space-y-4 rounded p-4 sm:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <Segments
          label={t("Type")}
          options={[
            { value: ALL, label: t("All") },
            { value: "LEAD", label: t("Signups") },
            { value: "CALL", label: t("Meetings") },
            { value: "PURCHASE", label: t("Customers") },
            ...(hasTests ? [{ value: TESTS, label: t("Tests") }] : []),
          ]}
          value={tab}
          onSelect={(value) => setChosen({ ...chosen, tab: value })}
        />
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t("Search by name or email")}
          aria-label={t("Search by name or email")}
          className={`${FIELD} w-full sm:w-56`}
        />
        <select aria-label={t("Source")} value={source} onChange={(event) => setChosen({ ...chosen, source: event.target.value })} className={FIELD}>
          <option value={ALL}>{t("All sources")}</option>
          {sources.map((value) => (
            <option key={value} value={value}>
              {label(value)}
            </option>
          ))}
        </select>
        <select
          aria-label={t("Content")}
          value={content}
          onChange={(event) => setChosen({ ...chosen, content: event.target.value })}
          className={`${FIELD} max-w-full sm:max-w-56`}
        >
          <option value={ALL}>{t("All contents")}</option>
          {[...contents].map(([id, title]) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
        <button type="button" onClick={exportCsv} disabled={!found.length} className={BUTTON}>
          {t("Export CSV")}
        </button>
      </div>
      <SortableTable
        columns={columns}
        rows={found}
        rowKey={({ id }) => id}
        initialSort="at"
        empty={contacts.length ? t("No contact fits these filters.") : t("No contact did anything in this period.")}
      />
    </section>
  );
}
