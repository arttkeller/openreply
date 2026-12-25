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

interface WorkspaceMembersData {
  currentUserRole: "OWNER" | "ADMIN" | "MEMBER";
  members: Array<{
    id: string;
    role: "OWNER" | "ADMIN" | "MEMBER";
    createdAt: string;
    user: {
      id: string;
      email: string | null;
      name: string | null;
    };
  }>;
  invitations: Array<{
    id: string;
    email: string;
    role: "OWNER" | "ADMIN" | "MEMBER";
    inviteUrl: string;
    expiresAt: string;
  }>;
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
  const { t, label } = useI18n();
  const [data, setData] = useState<SettingsData | null>(null);
  const [membersData, setMembersData] = useState<WorkspaceMembersData | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"ADMIN" | "MEMBER">("MEMBER");
  const [memberError, setMemberError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      fetch("/api/dashboard/stats").then((res) => res.json()),
      fetch("/api/workspace/members").then((res) => res.json()),
    ])
      .then(([statsPayload, membersPayload]) => {
        if (statsPayload.success) setData(statsPayload.data);
        if (membersPayload.success) setMembersData(membersPayload.data);
      })
      .finally(() => setLoading(false));
  }, []);

  async function refreshMembers() {
    const res = await fetch("/api/workspace/members");
    const payload = await res.json();
    if (payload.success) setMembersData(payload.data);
  }

  async function inviteMember(event: React.FormEvent) {
    event.preventDefault();
    setMemberError(null);
    setBusy("invite");
    const res = await fetch("/api/workspace/members", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
    });
    const payload = await res.json();
    if (payload.success) {
      setMembersData(payload.data);
      setInviteEmail("");
    } else {
      setMemberError(payload.error ?? t("Could not invite member"));
    }
    setBusy(null);
  }

  async function removeInvitation(invitationId: string) {
    setBusy(`invite:${invitationId}`);
    await fetch("/api/workspace/members", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invitationId }),
    });
    await refreshMembers();
    setBusy(null);
  }

  if (loading) {
    return <div className="panel rounded p-8 h-64" />;
  }

  const canManageMembers =
    membersData?.currentUserRole === "OWNER" ||
    membersData?.currentUserRole === "ADMIN";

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

      <Connections canManage={canManageMembers} accounts={data?.instagramAccounts} />

      <section className="panel rounded p-4 sm:p-6">
        <h2 className="text-base font-semibold mb-6">{t("Team")}</h2>
        <div className="space-y-3">
          {membersData?.members.map((member) => (
            <div
              key={member.id}
              className="flex items-center justify-between gap-4 border-b border-border py-3 last:border-0"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {member.user.name ?? member.user.email ?? t("Unknown member")}
                </p>
                <p className="text-xs text-muted">{member.user.email}</p>
              </div>
              <span className="rounded-full border border-border px-3 py-1 text-xs font-semibold text-muted">
                {label(member.role)}
              </span>
            </div>
          ))}
        </div>

        {membersData?.invitations.length ? (
          <div className="mt-6 border-t border-border pt-4">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-zinc-500">
              {t("Pending invites")}
            </p>
            <div className="space-y-3">
              {membersData.invitations.map((invitation) => (
                <div
                  key={invitation.id}
                  className="flex flex-col gap-3 rounded border border-border bg-surface/70 p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-foreground">
                      {invitation.email}
                    </p>
                    <p className="truncate text-xs text-muted">
                      {label(invitation.role)} · {invitation.inviteUrl}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void navigator.clipboard?.writeText(invitation.inviteUrl)
                      }
                      className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted transition-colors hover:border-border-hover hover:text-foreground"
                    >
                      {t("Copy")}
                    </button>
                    <button
                      type="button"
                      onClick={() => removeInvitation(invitation.id)}
                      disabled={busy === `invite:${invitation.id}`}
                      className="rounded-lg border border-error/20 px-3 py-1.5 text-xs font-medium text-error transition-colors hover:bg-error/10 disabled:opacity-50"
                    >
                      {t("Revoke")}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {canManageMembers && (
          <form
            onSubmit={inviteMember}
            className="mt-6 grid gap-3 border-t border-border pt-4 sm:grid-cols-[1fr_140px_auto]"
          >
            <input
              type="email"
              value={inviteEmail}
              onChange={(event) => setInviteEmail(event.target.value)}
              placeholder="teammate@agency.com"
              className="rounded border border-border bg-surface px-4 py-2 text-sm text-foreground outline-none transition-colors focus:border-accent/40"
              required
            />
            <select
              value={inviteRole}
              onChange={(event) =>
                setInviteRole(event.target.value as "ADMIN" | "MEMBER")
              }
              className="rounded border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none transition-colors focus:border-accent/40"
            >
              <option value="MEMBER">{t("Member")}</option>
              <option value="ADMIN">{t("Admin")}</option>
            </select>
            <button
              type="submit"
              disabled={busy === "invite"}
              className="rounded bg-accent px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
            >
              {busy === "invite" ? t("Inviting...") : t("Invite")}
            </button>
            <ErrorText text={memberError} className="sm:col-span-3" />
          </form>
        )}
      </section>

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
