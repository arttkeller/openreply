"use client";

import { startTransition, useOptimistic, useState } from "react";
import { useI18n } from "@/lib/i18n/provider";
import type { Step } from "@/lib/revenue/funnel-map";
import { saveFunnelMap } from "@/lib/revenue/funnel-map-actions";
import { BUTTON } from "../controls";
import { STEP_NAMES } from "./step-names";

type MapEditorProps = {
  funnelId: string;
  /** All of them, in order. */
  steps: Step[];
  /** The ones with something in the period. */
  channels: string[];
  /** Also the channels that are not in the period. */
  hiddenSteps: string[];
};

export function MapEditor({ funnelId, channels, ...saved }: MapEditorProps) {
  const { t, label } = useI18n();
  // The list answers at once, and Next saves one click after the other.
  const [{ steps, hiddenSteps }, setMap] = useOptimistic({ steps: saved.steps, hiddenSteps: saved.hiddenSteps });
  const [hasFailed, setHasFailed] = useState(false);

  function save(change: { steps: Step[] } | { hiddenSteps: string[] }) {
    const map = { steps, hiddenSteps, ...change };
    startTransition(async () => {
      setMap(map);
      try {
        await saveFunnelMap({ funnelId, ...map });
        setHasFailed(false);
      } catch {
        setHasFailed(true);
      }
    });
  }

  function move(from: number, to: number) {
    if (to < 0 || to >= steps.length) return;
    save({ steps: steps.toSpliced(from, 1).toSpliced(to, 0, steps[from]) });
  }

  const toggle = (key: string, name: string) => {
    const isOff = hiddenSteps.includes(key);
    const action = isOff ? t("Turn on") : t("Turn off");
    const next = isOff ? hiddenSteps.filter((hidden) => hidden !== key) : [...hiddenSteps, key];
    return (
      <button
        type="button"
        aria-label={`${action}: ${name}`}
        onClick={() => save({ hiddenSteps: next })}
        className={`w-24 ${BUTTON}`}
      >
        {action}
      </button>
    );
  };
  const row = "flex items-center gap-2 py-2";
  const nameStyle = (key: string) =>
    `min-w-0 flex-1 text-sm ${hiddenSteps.includes(key) ? "text-muted line-through" : ""}`;

  return (
    <section className="panel rounded p-4 sm:p-6">
      <h2 className="text-sm font-semibold">{t("What shows up in the funnel")}</h2>
      <div className="mt-4 grid gap-6 sm:grid-cols-2">
        <div>
          <h3 className="text-xs font-medium text-muted">{t("Steps")}</h3>
          <ol className="divide-y divide-border">
            {steps.map((step, index) => {
              const name = t(STEP_NAMES[step].name);
              return (
                <li key={step} className={row}>
                  <span className={nameStyle(step)}>{name}</span>
                  {/* Disabled for real, the button would lose the focus of the keyboard. */}
                  <button
                    type="button"
                    aria-label={`${t("Move up")}: ${name}`}
                    aria-disabled={index === 0}
                    onClick={() => move(index, index - 1)}
                    className={`aria-disabled:opacity-50 ${BUTTON}`}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    aria-label={`${t("Move down")}: ${name}`}
                    aria-disabled={index === steps.length - 1}
                    onClick={() => move(index, index + 1)}
                    className={`aria-disabled:opacity-50 ${BUTTON}`}
                  >
                    ↓
                  </button>
                  {toggle(step, name)}
                </li>
              );
            })}
          </ol>
        </div>
        {channels.length > 0 && (
          <div>
            <h3 className="text-xs font-medium text-muted">{t("Channels")}</h3>
            <ul className="divide-y divide-border">
              {channels.map((channel) => (
                <li key={channel} className={row}>
                  <span className={nameStyle(channel)}>{label(channel)}</span>
                  {toggle(channel, label(channel))}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <p role="status" className="mt-2 text-sm text-error">
        {hasFailed && t("That did not work. Reload the page and try again.")}
      </p>
    </section>
  );
}
