"use client";

import { useCallback, useEffect, useState } from "react";
import { connectErrorText } from "@/lib/connect/error-text";
import type { StaticMessageKey } from "@/lib/i18n";
import { useI18n } from "@/lib/i18n/provider";

type ConnectData = {
  configured: boolean;
  problem: string | null;
  accounts: { id: string; username: string; status: string | null }[];
};
type Failure = { error?: string; code?: string };
type Result = Failure & { success: boolean; data?: ConnectData };

export const INPUT =
  "w-full rounded border border-border bg-surface px-4 py-2 text-sm text-foreground outline-none transition-colors focus:border-accent/40";
export const PRIMARY =
  "rounded bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-50";

const STATUS: Record<string, StaticMessageKey> = {
  ACTIVE: "Connected",
  REAUTH_REQUIRED: "Needs to be connected again",
};

async function callSettings(method: string, body?: unknown): Promise<Result> {
  const response = await fetch("/api/connect/settings", {
    method,
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return response.json();
}

function failureOf(result: Result): Failure | null {
  if (!result.success) return result;
  return result.data?.problem ? { code: result.data.problem } : null;
}

export function ConnectConnection({ canManage }: { canManage: boolean }) {
  const { t } = useI18n();
  return (
    <section
      className="panel rounded p-4 sm:p-6"
      aria-labelledby="connect-heading"
    >
      <h2 id="connect-heading" className="text-base font-semibold">
        BlackAi Connect
      </h2>
      <p className="mt-2 text-sm text-muted">
        {t("OpenReply logs in to Instagram, sends messages and receives comments through Connect. Paste a key created there with the instagram:manage permission.")}
      </p>
      {canManage ? (
        <ConnectManager />
      ) : (
        <p className="mt-4 text-sm">
          {t("Ask your workspace owner or admin to set up Connect.")}
        </p>
      )}
    </section>
  );
}

function ConnectManager() {
  const [data, setData] = useState<ConnectData | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);

  const show = useCallback((result: Result) => {
    if (result.data) setData(result.data);
    setFailure(failureOf(result));
  }, []);
  useEffect(() => {
    void callSettings("GET").then(show, () => show({ success: false }));
  }, [show]);

  const change: Change = async (method, body) => {
    setBusy(true);
    try {
      const result = await callSettings(method, body);
      show(result.success ? await callSettings("GET") : result);
      return result.success;
    } catch {
      show({ success: false });
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 space-y-4">
      {failure && <ConnectError code={failure.code} text={failure.error} />}
      <ConnectSettings data={data} busy={busy} change={change} />
    </div>
  );
}

type Change = (method: "POST" | "DELETE", body?: unknown) => Promise<boolean>;

function ConnectSettings({
  data,
  busy,
  change,
}: {
  data: ConnectData | null;
  busy: boolean;
  change: Change;
}) {
  const { t } = useI18n();
  if (!data) return null;
  if (data.configured)
    return (
      <SavedConnection accounts={data.accounts} busy={busy} change={change} />
    );
  return (
    <KeyForm
      label={t("Save API key")}
      busy={busy}
      onSave={(apiKey) => change("POST", { apiKey })}
    />
  );
}

function ConnectError({ code, text }: { code?: string; text?: string }) {
  const { t } = useI18n();
  const known = connectErrorText(code);
  return (
    <p
      role="alert"
      className="rounded border border-error/20 bg-error/10 p-3 text-sm text-error"
    >
      {known ? t(known) : (text ?? t("Could not update connection."))}
    </p>
  );
}

function SavedConnection({
  accounts,
  busy,
  change,
}: {
  accounts: ConnectData["accounts"];
  busy: boolean;
  change: Change;
}) {
  const { t } = useI18n();
  return (
    <>
      <p className="text-sm">{t("API key saved securely.")}</p>
      <ul className="space-y-2">
        {accounts.map((account) => (
          <li
            key={account.id}
            className="flex items-center justify-between gap-3 border-b border-border py-2 text-sm last:border-0"
          >
            <span className="font-medium">@{account.username}</span>
            <span className="flex flex-wrap items-center justify-end gap-3 text-xs text-muted">
              {t(STATUS[account.status ?? ""] ?? "Status not available")}
              {account.status === "REAUTH_REQUIRED" && (
                <a
                  href="/api/instagram/connect"
                  aria-label={t("Reconnect @{username}", {
                    username: account.username,
                  })}
                  className={PRIMARY}
                >
                  {t("Reconnect")}
                </a>
              )}
            </span>
          </li>
        ))}
      </ul>
      <details className="text-sm">
        <summary className="cursor-pointer underline underline-offset-4">
          {t("Replace API key")}
        </summary>
        <div className="mt-3">
          <KeyForm
            label={t("Replace API key")}
            busy={busy}
            onSave={(apiKey) => change("POST", { apiKey })}
          />
        </div>
      </details>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          if (confirm(t("Remove the Connect key from OpenReply?")))
            void change("DELETE");
        }}
        className="text-xs underline underline-offset-4 disabled:opacity-50"
      >
        {t("Remove Connect key")}
      </button>
    </>
  );
}

function KeyForm({
  label,
  busy,
  onSave,
}: {
  label: string;
  busy: boolean;
  onSave: (apiKey: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [apiKey, setApiKey] = useState("");
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave(apiKey).then((saved) => saved && setApiKey(""));
      }}
    >
      <label className="block text-sm font-medium" htmlFor="connect-api-key">
        {t("Connect API key")}
      </label>
      <input
        id="connect-api-key"
        type="password"
        autoComplete="off"
        value={apiKey}
        onChange={(event) => setApiKey(event.target.value)}
        required
        className={INPUT}
      />
      <p className="text-xs text-muted">
        {t("The key is tested, encrypted and never shown again.")}
      </p>
      <button disabled={busy || !apiKey} className={PRIMARY}>
        {busy ? t("Saving…") : label}
      </button>
    </form>
  );
}
