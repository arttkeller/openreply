"use client";

import { useState, type FormEvent } from "react";
import type { WorkspaceRole } from "@/app/generated/prisma/enums";
import { useI18n } from "@/lib/i18n/provider";

type Member = {
  id: string;
  role: WorkspaceRole;
  user: { id: string; email: string | null; name: string | null };
};
type Invitation = { id: string; email: string; role: WorkspaceRole; inviteUrl: string };
export type Team = {
  workspaceId: string;
  currentUserId: string;
  currentUserRole: WorkspaceRole;
  members: Member[];
  invitations: Invitation[];
};
type Send = (method: "POST" | "PATCH" | "DELETE", fields: Record<string, string>) => Promise<boolean>;
type Answer = { success: true; data: Team } | { success: false; code?: string };

const request = (method: string, fields: object): Promise<Answer> =>
  fetch("/api/workspace/members", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields),
  })
    .then((response) => response.json())
    .catch(() => ({ success: false }));

const failureOf = (code?: string) =>
  code === "email_not_allowed"
    ? "This server only lets some addresses sign in. Add this one to ALLOWED_EMAILS on the server first."
    : "Could not change the team. Reload the page and try again.";

const SMALL_BUTTON =
  "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50";
const NEUTRAL = `${SMALL_BUTTON} border-border text-muted hover:border-border-hover hover:text-foreground`;
const DANGER = `${SMALL_BUTTON} border-error/20 text-error hover:bg-error/10`;
const FIELD =
  "rounded border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none transition-colors focus:border-accent/40";

export function WorkspaceTeam({ team, onChange }: { team: Team; onChange: (team: Team) => void }) {
  const { t } = useI18n();
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { currentUserRole, members } = team;
  const isOwner = currentUserRole === "OWNER";
  const canManage = isOwner || currentUserRole === "ADMIN";

  const send: Send = async (method, fields) => {
    setIsBusy(true);
    setError(null);
    const answer = await request(method, { ...fields, workspaceId: team.workspaceId });
    setIsBusy(false);
    if (answer.success) onChange(answer.data);
    else setError(t(failureOf(answer.code)));
    return answer.success;
  };

  return (
    <section className="panel rounded p-4 sm:p-6">
      <h2 className="text-base font-semibold mb-6">{t("Team")}</h2>
      <ul className="space-y-3">
        {members.map((member) => (
          <MemberRow
            key={member.id}
            member={member}
            canRemove={canManage && member.role !== "OWNER" && member.user.id !== team.currentUserId}
            canReceive={isOwner && member.role !== "OWNER"}
            isBusy={isBusy}
            send={send}
          />
        ))}
      </ul>

      <Invitations invitations={team.invitations} canRevoke={canManage} isBusy={isBusy} send={send} />
      {canManage && <InviteForm isBusy={isBusy} send={send} />}
      {error && (
        <p role="alert" className="mt-3 text-sm text-error">
          {error}
        </p>
      )}
    </section>
  );
}

type RowProps = { isBusy: boolean; send: Send };
type MemberRowProps = RowProps & { member: Member; canRemove: boolean; canReceive: boolean };

const nameOf = ({ name, email }: Member["user"]) => name ?? email;

function MemberRow({ member, canRemove, canReceive, isBusy, send }: MemberRowProps) {
  const { t, label } = useI18n();
  const name = nameOf(member.user) ?? t("Unknown member");
  const actions = [
    canReceive && {
      text: t("Make owner"),
      className: NEUTRAL,
      warning: t("Give this workspace to {name}? You stay as an admin. Only the new owner can give it back.", { name }),
      run: () => send("PATCH", { memberId: member.id, role: "OWNER" }),
    },
    canRemove && {
      text: t("Remove"),
      className: DANGER,
      warning: t("Remove {name} from the team? The access ends right away.", { name }),
      run: () => send("DELETE", { memberId: member.id }),
    },
  ].filter((action) => action !== false);

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-3 last:border-0">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-foreground">{name}</p>
        <p className="truncate text-xs text-muted">{member.user.email}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {actions.map(({ text, className, warning, run }) => (
          <button
            key={text}
            type="button"
            aria-label={`${text}: ${name}`}
            disabled={isBusy}
            onClick={() => {
              if (confirm(warning)) void run();
            }}
            className={className}
          >
            {text}
          </button>
        ))}
        <span className="rounded-full border border-border px-3 py-1 text-xs font-semibold text-muted">
          {label(member.role)}
        </span>
      </div>
    </li>
  );
}

type InvitationsProps = RowProps & { invitations: Invitation[]; canRevoke: boolean };

function Invitations({ invitations, ...rest }: InvitationsProps) {
  const { t } = useI18n();
  if (invitations.length === 0) return null;
  return (
    <div className="mt-6 border-t border-border pt-4">
      <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-zinc-500">{t("Pending invites")}</p>
      <ul className="space-y-3">
        {invitations.map((invitation) => (
          <InvitationRow key={invitation.id} invitation={invitation} {...rest} />
        ))}
      </ul>
    </div>
  );
}

type InvitationRowProps = RowProps & { invitation: Invitation; canRevoke: boolean };

function InvitationRow({ invitation: { id, email, role, inviteUrl }, canRevoke, isBusy, send }: InvitationRowProps) {
  const { t, label } = useI18n();
  return (
    <li className="flex flex-col gap-3 rounded border border-border bg-surface/70 p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-foreground">{email}</p>
        <p className="truncate text-xs text-muted">
          {label(role)} · {inviteUrl}
        </p>
      </div>
      <div className="flex shrink-0 gap-2">
        <button
          type="button"
          aria-label={`${t("Copy")}: ${email}`}
          onClick={() => void navigator.clipboard?.writeText(inviteUrl)}
          className={NEUTRAL}
        >
          {t("Copy")}
        </button>
        {canRevoke && (
          <button
            type="button"
            aria-label={`${t("Revoke")}: ${email}`}
            disabled={isBusy}
            onClick={() => void send("DELETE", { invitationId: id })}
            className={DANGER}
          >
            {t("Revoke")}
          </button>
        )}
      </div>
    </li>
  );
}

function InviteForm({ isBusy, send }: RowProps) {
  const { t } = useI18n();

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    if (await send("POST", { email: String(fields.get("email")), role: String(fields.get("role")) })) form.reset();
  }

  return (
    <form
      onSubmit={invite}
      className="mt-6 grid gap-3 border-t border-border pt-4 sm:grid-cols-[1fr_160px_auto]"
    >
      <input type="email" name="email" aria-label={t("Email")} placeholder="teammate@agency.com" className={FIELD} required />
      <select name="role" aria-label={t("Role")} defaultValue="MEMBER" className={FIELD}>
        <option value="MEMBER">{t("Member")}</option>
        <option value="ADMIN">{t("Admin")}</option>
        <option value="VIEWER">{t("Read only")}</option>
      </select>
      <button
        type="submit"
        disabled={isBusy}
        className="rounded bg-accent px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
      >
        {t("Invite")}
      </button>
      <p className="text-xs text-muted sm:col-span-3">
        {t("Who only reads sees the sums. They do not see people or messages, and they change nothing. OpenReply does not send the invitation: copy the link and send it yourself.")}
      </p>
    </form>
  );
}
