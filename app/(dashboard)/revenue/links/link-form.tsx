"use client";

import { useState, useTransition, type FormEvent } from "react";
import { INPUT, PRIMARY } from "@/components/connect-connection";
import { useI18n } from "@/lib/i18n/provider";
import { createLink } from "@/lib/revenue/link-actions";
import { INSTAGRAM_PLACES, OTHER_PLACES } from "@/lib/revenue/links";

const FIELD = "block space-y-2 text-sm font-medium";

export function LinkForm({ funnelId, siteUrl }: { funnelId: string; siteUrl: string }) {
  const { t, label } = useI18n();
  const [isPending, startTransition] = useTransition();
  const [result, setResult] = useState<"done" | "failed" | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    setResult(null);
    startTransition(async () => {
      try {
        await createLink({ funnelId, ...fields });
        form.reset();
        setResult("done");
      } catch {
        setResult("failed");
      }
    });
  }

  return (
    <form onSubmit={submit} className="panel space-y-4 rounded p-4 sm:p-6">
      <h2 className="text-sm font-semibold">{t("New link")}</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={FIELD}>
          <span>{t("Name")}</span>
          <input name="name" pattern=".*\S.*" maxLength={80} required className={INPUT} />
        </label>
        <label className={FIELD}>
          <span>{t("Where you will put it")}</span>
          <select name="place" className={INPUT}>
            <optgroup label={label("INSTAGRAM")}>
              {INSTAGRAM_PLACES.map((place) => (
                <option key={place} value={place}>
                  {label(place)}
                </option>
              ))}
            </optgroup>
            <optgroup label={t("Other places")}>
              {OTHER_PLACES.map((place) => (
                <option key={place} value={place}>
                  {label(place)}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
      </div>
      <label className={FIELD}>
        <span>{t("Page of the site that it opens")}</span>
        <input name="page" type="url" maxLength={500} defaultValue={`${siteUrl}/`} required className={INPUT} />
      </label>
      <button disabled={isPending} className={PRIMARY}>
        {t("Create link")}
      </button>
      <p role="status" className={`text-sm ${result === "failed" ? "text-error" : ""}`}>
        {result === "done" && t("Link created. It is the first of the list below.")}
        {result === "failed" && t("That did not work. The page has to start with {site}.", { site: `${siteUrl}/` })}
      </p>
    </form>
  );
}
