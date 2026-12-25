"use client";

import { useState } from "react";
import { useI18n } from "@/lib/i18n/provider";

const SHOWN_MS = 2000;

type CopyableProps = {
  label: string;
  value: string;
  /** What the button copies, for who does not see the screen, when the label repeats. */
  name?: string;
};

export function Copyable({ label, value, name = label }: CopyableProps) {
  const { t } = useI18n();
  const [isCopied, setIsCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // The browser refused. The value is on the screen, to select by hand.
      return;
    }
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), SHOWN_MS);
  }

  return (
    <div>
      <p className="text-xs text-muted">{label}</p>
      <div className="mt-1 flex items-start justify-between gap-3">
        <code className="min-w-0 break-all text-xs">{value}</code>
        <button
          type="button"
          aria-label={`${isCopied ? t("Copied!") : t("Copy")}: ${name}`}
          onClick={() => void copy()}
          className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted transition-colors hover:border-border-hover hover:text-foreground"
        >
          {isCopied ? t("Copied!") : t("Copy")}
        </button>
      </div>
    </div>
  );
}
