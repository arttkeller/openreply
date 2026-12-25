"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useI18n } from "@/lib/i18n/provider";
import { excludeContact } from "@/lib/revenue/contact-actions";
import { BUTTON, FIELD } from "../controls";

/** For who asks to leave before becoming a contact, like customers from before OpenReply. */
export function ExcludeAccount({ funnelId }: { funnelId: string }) {
  const { t } = useI18n();
  const [isPending, startTransition] = useTransition();
  const [result, setResult] = useState<"done" | "failed" | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const account = String(new FormData(form).get("account"));
    if (!confirm(t("This cannot be undone. Continue?"))) return;
    startTransition(async () => {
      try {
        await excludeContact(funnelId, account);
        form.reset();
        setResult("done");
      } catch {
        setResult("failed");
      }
    });
  }

  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted">{t("Someone asked not to be recorded?")}</summary>
      <form onSubmit={submit} className="mt-3 space-y-3">
        <p className="max-w-2xl text-muted">
          {t("Type the code of the account on your site. The contact is deleted, if there is one, and no later signup or purchase records this person again. The sales stay in the sums, without the person.")}
        </p>
        <div className="flex flex-wrap gap-2">
          <input name="account" aria-label={t("Code of the account")} maxLength={200} required className={`${FIELD} w-full sm:w-72`} />
          <button disabled={isPending} className={BUTTON}>
            {t("Stop recording")}
          </button>
        </div>
        <p role="status">
          {result === "done" && t("Done. This account is not recorded any more.")}
          {result === "failed" && t("That did not work. Reload the page and try again.")}
        </p>
      </form>
    </details>
  );
}
