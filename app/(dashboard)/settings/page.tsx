"use client";

import LanguageSwitcher from "@/components/language-switcher";
import { useI18n } from "@/lib/i18n/provider";
import { Suspense, useEffect, useState } from "react";
import type { AccountOption } from "@/components/account-select";
import { ConnectConnection } from "@/components/connect-connection";
import { connectErrorText } from "@/lib/connect/error-text";
import { ZernioConnection } from "@/components/zernio-connection";
import { InstagramConnectNotice } from "@/components/instagram-connect-notice";
import { RevenueFunnels } from "@/components/revenue-funnels";
import { WorkspaceTeam, type Team } from "@/components/workspace-team";

type ConnectedAccount = AccountOption & {
  provider?: "META" | "ZERNIO" | "CONNECT";
  tokenExpiresAt: string | null;
  webhookSubscribed: boolean;
  /** What disconnecting deletes along with the account. */
  _count: Record<"automations" | "dmLogs" | "linkClicks" | "followerSnapshots", number>;
};

interface SettingsData {
  workspace: {
    name: string;
    dmsSentThisPeriod: number;
  };
  instagramAccount: {
    id: string;
    username: string;
    instagramId: string;
    tokenExpiresAt: string | null;
    webhookSubscribed: boolean;
  } | null;
  instagramAccounts: ConnectedAccount[];
}

// Connect renews the access by itself. The date still stored for its accounts is
// the one of the old direct login.
function accessText(
  { provider, tokenExpiresAt }: ConnectedAccount,
  { t, locale }: ReturnType<typeof useI18n>
): string {
  if (provider === "CONNECT") return t("Connected via BlackAi Connect");
  if (provider === "ZERNIO") return t("Connected via Zernio");
  return `${t("Token expires")} ${
    tokenExpiresAt
      ? new Date(tokenExpiresAt).toLocaleDateString(locale)
      : t("not available")
  }`;
}

function ConnectedAccountRow({
  account,
  busy,
  onDisconnect,
}: {
  account: ConnectedAccount;
  busy: boolean;
  onDisconnect: () => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  return (
    <div className="flex flex-col gap-3 rounded border border-border bg-surface/70 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="text-sm font-semibold text-foreground">
          @{account.username}
        </p>
        <p className="mt-1 text-xs text-muted">
          {accessText(account, i18n)} ·{" "}
          {account.webhookSubscribed ? t("Webhook ready") : t("Webhook pending")}
        </p>
      </div>
      <button
        onClick={onDisconnect}
        disabled={busy}
        className="inline-flex items-center justify-center rounded border border-error/20 px-4 py-2 text-sm font-medium text-error transition-all hover:border-error/40 hover:bg-error/10 disabled:opacity-50"
      >
        {busy ? t("Disconnecting...") : t("Disconnect")}
      </button>
    </div>
  );
}

/** Reloads the page when it works. Otherwise resolves to what went wrong. */
async function requestDisconnect(
  instagramAccountId: string,
  t: ReturnType<typeof useI18n>["t"]
): Promise<string | null> {
  const res = await fetch("/api/instagram/disconnect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ instagramAccountId }),
  });
  if (res.ok) {
    window.location.reload();
    return null;
  }
  const { code } = await res.json().catch(() => ({ code: null }));
  return t(connectErrorText(code) ?? "Could not update connection.");
}

function ErrorText({
  text,
  className = "",
}: {
  text: string | null;
  className?: string;
}) {
  if (!text) return null;
  return (
    <p role="alert" className={`text-sm text-error ${className}`}>
      {text}
    </p>
  );
}

function StatusBadge({ connected }: { connected: boolean }) {
  const { t } = useI18n();
  return (
    <span
      className={`px-3 py-1.5 rounded-full text-xs font-medium ${
        connected ? "bg-success/10 text-success" : "bg-warning/10 text-warning"
      }`}
    >
      {connected ? t("Connected") : t("Not connected")}
    </span>
  );
}

function InstagramAccounts({ accounts }: { accounts: ConnectedAccount[] }) {
  const { t } = useI18n();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function disconnectInstagram({ id, username, _count }: ConnectedAccount) {
    const warning = t(
      "Disconnect @{username}? This is deleted for good:\n\n• Campaigns, with their links: {campaigns}\n• Message records: {messages}\n• Click records: {clicks}\n• Days of follower history: {days}\n\nThe signups, sales, contacts, contents and the links made in Revenue stay. The Directs and clicks of this account leave the Revenue screens. If you connect it again, choose it in the business too, here in Settings.",
      {
        username,
        campaigns: _count.automations,
        messages: _count.dmLogs,
        clicks: _count.linkClicks,
        days: _count.followerSnapshots,
      }
    );
    if (!confirm(warning)) return;

    setBusyId(id);
    setError(
      await requestDisconnect(id, t).catch(() =>
        t("Could not update connection.")
      )
    );
    setBusyId(null);
  }

  return (
    <section className="panel rounded p-4 sm:p-6">
      <h2 className="text-base font-semibold mb-6">{t("Instagram Connection")}</h2>

      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3 py-3 border-b border-border">
          <div>
            <p className="text-sm font-medium text-foreground">{t("Status")}</p>
            <p className="text-xs text-muted mt-0.5">
              {t("Comment webhooks and private replies depend on this connection.")}
            </p>
          </div>
          <StatusBadge connected={accounts.length > 0} />
        </div>

        <div className="flex items-center justify-between gap-3 py-3 border-b border-border">
          <div>
            <p className="text-sm font-medium text-foreground">{t("Accounts")}</p>
            <p className="text-xs text-muted mt-0.5">
              {t(accounts.length === 1 ? "{count} connected Instagram profile" : "{count} connected Instagram profiles", { count: accounts.length })}
            </p>
          </div>
          <span className="text-sm text-muted">
            {accounts.length > 0 ? t("{count} connected", { count: accounts.length }) : t("None")}
          </span>
        </div>

        <div className="space-y-3 py-3">
          <ErrorText text={error} />
          {accounts.length === 0 && (
            <p className="text-sm text-muted">
              {t("Connect an Instagram professional account to launch campaigns.")}
            </p>
          )}
          {accounts.map((account) => (
            <ConnectedAccountRow
              key={account.id}
              account={account}
              busy={busyId === account.id}
              onDisconnect={() => disconnectInstagram(account)}
            />
          ))}
        </div>
      </div>

      <div className="mt-6 pt-4 border-t border-border flex flex-wrap items-center gap-4">
        <a
          href="/api/instagram/connect"
          className="px-4 py-2 rounded text-sm font-medium transition-colors bg-accent text-white hover:bg-accent-hover"
        >
          {t("Connect Instagram")}
        </a>
        <a
          href="/api/instagram/connect?provider=meta"
          className="text-sm text-muted underline underline-offset-4"
        >
          {t("Connect using your own Meta app")}
        </a>
      </div>
    </section>
  );
}

function Connections({
  canManage,
  accounts = [],
}: {
  canManage: boolean;
  accounts?: ConnectedAccount[];
}) {
  return (
    <>
      <ConnectConnection canManage={canManage} />
      <ZernioConnection canManage={canManage} />
      <InstagramAccounts accounts={accounts} />
      <RevenueFunnels canManage={canManage} accounts={accounts} />
    </>
  );
}

export default function SettingsPage() {
  const { t } = useI18n();
  const [data, setData] = useState<SettingsData | null>(null);
  const [team, setTeam] = useState<Team | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      fetch("/api/dashboard/stats").then((res) => res.json()),
      fetch("/api/workspace/members").then((res) => res.json()),
    ])
      .then(([statsPayload, teamPayload]) => {
        if (statsPayload.success) setData(statsPayload.data);
        if (teamPayload.success) setTeam(teamPayload.data);
      })
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return <div className="panel rounded p-8 h-64" />;
  }

  const canManage = team?.currentUserRole === "OWNER" || team?.currentUserRole === "ADMIN";

  return (
    <div className="max-w-2xl mx-auto space-y-8">
      {/* Surfaces the ?instagram= code the OAuth routes redirect back with.
          Needs a Suspense boundary: useSearchParams in a prerendered client
          page fails the production build without one. */}
      <Suspense fallback={null}>
        <InstagramConnectNotice />
      </Suspense>

      <section className="panel rounded p-4 sm:p-6 space-y-3">
        <h2 className="text-base font-semibold">{t("Interface language")}</h2>
        <LanguageSwitcher />
        <p className="text-sm text-muted">{t("Saved in this browser. Campaign messages stay unchanged.")}</p>
      </section>

      <Connections canManage={canManage} accounts={data?.instagramAccounts} />

      {team && <WorkspaceTeam team={team} onChange={setTeam} />}

      <section className="panel rounded p-4 sm:p-6">
        <h2 className="text-base font-semibold mb-6">{t("Usage")}</h2>
        <div className="flex items-center justify-between gap-3 py-3">
          <div>
            <p className="text-sm font-medium text-foreground">
              {t("DMs sent this month")}
            </p>
            <p className="text-xs text-muted mt-0.5">
              {t("Self-hosted — no plan limits.")}
            </p>
          </div>
          <span className="text-sm font-semibold text-foreground">
            {data?.workspace.dmsSentThisPeriod ?? 0}
          </span>
        </div>
      </section>
    </div>
  );
}
