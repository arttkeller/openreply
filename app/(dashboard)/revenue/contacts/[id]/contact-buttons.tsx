"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useI18n } from "@/lib/i18n/provider";
import { excludeContact, setContactTest } from "@/lib/revenue/contact-actions";
import { BUTTON } from "../../controls";

type ContactButtonsProps = {
  contact: { id: string; funnelId: string; externalId: string; isTest: boolean };
  listHref: string;
};

export function ContactButtons({ contact, listHref }: ContactButtonsProps) {
  const { id, funnelId, externalId, isTest } = contact;
  const { t } = useI18n();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [hasFailed, setHasFailed] = useState(false);

  const run = (change: () => Promise<void>) =>
    startTransition(async () => {
      setHasFailed(false);
      try {
        await change();
      } catch {
        setHasFailed(true);
      }
    });

  function remove() {
    if (confirm(t("Delete this contact? The name, the email and the phone are erased for good, and no later signup or purchase records this person again. The sums do not change.")))
      run(async () => {
        await excludeContact(funnelId, externalId);
        router.replace(listHref);
      });
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={isPending} onClick={() => run(() => setContactTest(id, !isTest))} className={BUTTON}>
          {isTest ? t("Not a test") : t("Mark as test")}
        </button>
        <button type="button" disabled={isPending} onClick={remove} className="rounded border border-error/40 px-3 py-1.5 text-sm font-medium text-error hover:bg-error/10 disabled:opacity-50">
          {t("Delete contact")}
        </button>
      </div>
      {hasFailed && (
        <p role="alert" className="text-sm text-error">
          {t("That did not work. Reload the page and try again.")}
        </p>
      )}
    </div>
  );
}
