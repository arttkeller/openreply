"use client";

import { useCallback, useEffect, useState, useTransition, type FormEvent, type ReactNode } from "react";
import type { AccountOption } from "@/components/account-select";
import { INPUT, PRIMARY } from "@/components/connect-connection";
import { Copyable } from "@/components/copyable";
import { useI18n } from "@/lib/i18n/provider";
import { formatDay } from "@/lib/revenue/format";
import { sendTest } from "@/lib/revenue/outgoing-actions";
import { STRIPE_EVENTS } from "@/lib/revenue/stripe-events";

type Funnel = {
  id: string;
  name: string;
  siteUrl: string;
  instagramAccountId: string | null;
  currency: string;
  stripeProductIds: string[];
  hasStripeSecret: boolean;
  adsAccountId: string | null;
  hasAdsToken: boolean;
  lastSiteEventAt: string | null;
  lastStripeEventAt: string | null;
  lastAdsReadAt: string | null;
  outgoingHost: string | null;
  lastSentAt: string | null;
  /** YYYY-MM-DD: only the day of a visit is kept. */
  lastVisitOn: string | null;
};
type Save = (method: "POST" | "PATCH", body: object) => Promise<boolean>;
type Failed = "load" | "save" | "ads" | "outgoingUrl";
/** The ones just made, each shown until the person says it is saved. */
type Secrets = Record<"site" | "tool", string | null>;

const LINK = "text-sm underline underline-offset-4 disabled:opacity-50";

async function callFunnels(method: string, body?: object) {
  const response = await fetch("/api/revenue/funnels", {
    method,
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!result.success) throw new Error("Funnel settings refused");
  return result.data;
}

export function RevenueFunnels({
  canManage,
  accounts,
}: {
  canManage: boolean;
  accounts: AccountOption[];
}) {
  const { t } = useI18n();
  return (
    <section className="panel rounded p-4 sm:p-6" aria-labelledby="revenue-heading">
      <h2 id="revenue-heading" className="text-base font-semibold">
        {t("Revenue by content")}
      </h2>
      <p className="mt-2 text-sm text-muted">
        {t("Receives the signups of your site and the payments of Stripe, and records which post, ad or link brought each one.")}
      </p>
      {canManage ? (
        <FunnelManager accounts={accounts} />
      ) : (
        <p className="mt-4 text-sm">
          {t("Ask your workspace owner or admin to set up revenue.")}
        </p>
      )}
    </section>
  );
}

const failureOf = (body: { ads?: object; outgoingUrl?: string | null }): Failed =>
  (["ads", "outgoingUrl"] as const).find((field) => body[field]) ?? "save";

function useFunnels() {
  const [funnels, setFunnels] = useState<Funnel[] | null>(null);
  const [secrets, setSecrets] = useState<Secrets>({ site: null, tool: null });
  const [failed, setFailed] = useState<Failed | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () => callFunnels("GET").then(setFunnels, () => setFailed("load")),
    []
  );
  useEffect(() => {
    void load();
  }, [load]);

  const save: Save = async (method, body) => {
    setBusy(true);
    setFailed(null);
    try {
      const saved = await callFunnels(method, body);
      setSecrets((shown) => ({
        site: saved.siteSecret ?? shown.site,
        tool: "outgoingUrl" in body ? (saved.outgoingSecret ?? null) : shown.tool,
      }));
      await load();
      return true;
    } catch {
      setFailed(failureOf(body));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const forget = (of: keyof Secrets) => setSecrets((shown) => ({ ...shown, [of]: null }));
  return { funnels, secrets, forget, failed, busy, save };
}

/** The buttons are far below: without this the answer shows up off the screen. */
const intoView = (node: HTMLElement | null) =>
  node?.scrollIntoView({ block: "center" });

function FunnelManager({ accounts }: { accounts: AccountOption[] }) {
  const { funnels, secrets, forget, failed, busy, save } = useFunnels();
  return (
    <div className="mt-4 space-y-6">
      {failed && <Failure of={failed} />}
      {(["site", "tool"] as const).map((of) => {
        const value = secrets[of];
        return value && <NewSecret key={value} of={of} value={value} onDone={() => forget(of)} />;
      })}
      {funnels && (
        <FunnelList funnels={funnels} accounts={accounts} busy={busy} save={save} />
      )}
    </div>
  );
}

const REASONS = {
  save: "That did not work. Check the site address, the product ids and the signing secret, and try again.",
  ads: "Meta did not let us read the spend, and nothing was saved. Check the number of the ad account, the access of the token to it and the currency of the account.",
  outgoingUrl: "Nothing was saved. The address has to start with https:// and be open on the internet.",
} as const;

function Failure({ of }: { of: Failed }) {
  const { t } = useI18n();
  if (of === "load") return <p role="alert">{t("Could not load connection.")}</p>;
  return (
    <p
      ref={intoView}
      role="alert"
      className="rounded border border-error/20 bg-error/10 p-3 text-sm text-error"
    >
      {t(REASONS[of])}
    </p>
  );
}

type Editing = { accounts: AccountOption[]; busy: boolean; save: Save };

function FunnelList({ funnels, ...editing }: Editing & { funnels: Funnel[] }) {
  const { t } = useI18n();
  const create = (
    <FunnelForm
      key={funnels.length}
      accounts={editing.accounts}
      busy={editing.busy}
      label="Create funnel"
      onSave={(fields) => editing.save("POST", fields)}
    />
  );
  if (!funnels.length) return create;
  return (
    <>
      {funnels.map((funnel) => (
        <SavedFunnel key={funnel.id} funnel={funnel} {...editing} />
      ))}
      <Collapsed title={t("Add another business")}>{create}</Collapsed>
    </>
  );
}

function Collapsed({
  title,
  open,
  children,
}: {
  title: string;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="text-sm" open={open}>
      <summary className="cursor-pointer underline underline-offset-4">{title}</summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-2 text-sm font-medium">
      <span>{label}</span>
      {children}
    </label>
  );
}

function NewSecret({ of, value, onDone }: { of: keyof Secrets; value: string; onDone: () => void }) {
  const { t } = useI18n();
  return (
    <div
      ref={intoView}
      role="status"
      className="space-y-3 rounded border border-accent/40 p-3"
    >
      <p className="text-sm font-medium">
        {of === "site"
          ? t("Copy this secret now and save it on your site. It is not shown again.")
          : t("The address is saved. If the other tool checks signatures, copy this secret now. It is not shown again.")}
      </p>
      <Copyable label={of === "site" ? t("Secret of the site") : t("Secret of the signature")} value={value} />
      <button type="button" onClick={onDone} className={LINK}>
        {t("I saved it")}
      </button>
    </div>
  );
}

function SavedFunnel({
  funnel,
  accounts,
  busy,
  save,
}: Editing & { funnel: Funnel }) {
  const { t, locale } = useI18n();
  const { id } = funnel;
  const date = (value: string | null) =>
    value ? new Date(value).toLocaleString(locale) : t("never");
  const address = (kind: string) =>
    `${window.location.origin}/api/revenue/${kind}/${id}`;

  return (
    <div className="space-y-4 border-b border-border pb-6">
      <div>
        <p className="text-sm font-semibold">{funnel.name}</p>
        <p className="text-xs text-muted">{funnel.siteUrl}</p>
      </div>
      <ul className="space-y-1 text-xs text-muted">
        <li>{t("Last signup notice: {date}", { date: date(funnel.lastSiteEventAt) })}</li>
        <li>{t("Last Stripe notice: {date}", { date: date(funnel.lastStripeEventAt) })}</li>
        <li>
          {t("Last arrival on the site: {date}", {
            date: funnel.lastVisitOn ? formatDay(funnel.lastVisitOn, locale) : t("never"),
          })}
        </li>
        <li>{t("Last reading of the Meta ads: {date}", { date: date(funnel.lastAdsReadAt) })}</li>
        {funnel.outgoingHost && (
          <li>{t("Last conversion sent to the other tool: {date}", { date: date(funnel.lastSentAt) })}</li>
        )}
      </ul>
      <Copyable label={t("Address for the signups")} value={address("ingest")} />
      <Copyable label={t("Address for Stripe")} value={address("stripe")} />
      <Copyable
        label={t("Script that counts the arrivals, for the head of the site")}
        value={`<script defer src="${window.location.origin}/visit.js" data-funnel="${id}"></script>`}
      />
      <StripeSecretForm
        saved={funnel.hasStripeSecret}
        busy={busy}
        onSave={(stripeWebhookSecret) => save("PATCH", { id, stripeWebhookSecret })}
      />
      <AdsForm
        accountId={funnel.adsAccountId}
        saved={funnel.hasAdsToken}
        busy={busy}
        onSave={(ads) => save("PATCH", { id, ads })}
      />
      <OutgoingForm
        funnelId={id}
        host={funnel.outgoingHost}
        busy={busy}
        onSave={(outgoingUrl) => save("PATCH", { id, outgoingUrl })}
      />
      <Collapsed title={t("Edit")}>
        <FunnelForm
          funnel={funnel}
          accounts={accounts}
          busy={busy}
          label="Save changes"
          onSave={(fields) => save("PATCH", { id, ...fields })}
        />
      </Collapsed>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          if (confirm(t("The signups stop until you save the new secret on your site. Continue?")))
            void save("PATCH", { id, newSiteSecret: true });
        }}
        className={LINK}
      >
        {t("Create a new secret for the site")}
      </button>
    </div>
  );
}

function StripeSecretForm({
  saved,
  busy,
  onSave,
}: {
  saved: boolean;
  busy: boolean;
  onSave: (secret: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [secret, setSecret] = useState("");
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave(secret).then((done) => done && setSecret(""));
      }}
    >
      <Collapsed title={t("How to connect Stripe")} open={!saved}>
        <ol className="list-decimal space-y-2 pl-5">
          <li>{t("In Stripe, open dashboard.stripe.com/webhooks, create an event destination and choose your account.")}</li>
          <li>{t("Choose the Snapshot format, not Thin, and the latest API version.")}</li>
          <li>
            {t("Select these events:")}
            <ul className="mt-1 space-y-1">
              {STRIPE_EVENTS.map((event) => (
                <li key={event}>
                  <code className="text-xs">{event}</code>
                </li>
              ))}
            </ul>
          </li>
          <li>{t("Continue, choose Webhook endpoint and paste the address for Stripe.")}</li>
          <li>{t("After saving, click Reveal secret and copy the value to the field below.")}</li>
        </ol>
      </Collapsed>
      <Field label={t("Signing secret of the Stripe endpoint")}>
        <input
          type="password"
          autoComplete="off"
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
          required
          className={INPUT}
        />
      </Field>
      <p className="text-xs text-muted">
        {saved
          ? t("A secret is already saved. Paste another one only to replace it.")
          : t("It starts with whsec_. It is encrypted and never shown again.")}
      </p>
      <button disabled={busy || !secret} className={PRIMARY}>
        {busy ? t("Saving…") : t("Save signing secret")}
      </button>
    </form>
  );
}

function AdsForm({
  accountId,
  saved,
  busy,
  onSave,
}: {
  accountId: string | null;
  saved: boolean;
  busy: boolean;
  onSave: (ads: { accountId: string; token: string }) => Promise<boolean>;
}) {
  const { t } = useI18n();
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        void onSave({ accountId: String(data.get("accountId")), token: String(data.get("token")) }).then(
          (done) => done && form.reset()
        );
      }}
    >
      <Collapsed title={t("How to connect the spend of the Meta ads")}>
        <ol className="list-decimal space-y-2 pl-5">
          <li>{t("In the Meta Business settings, open System users and create one with Employee access.")}</li>
          <li>{t("Click Assign assets. Give it View performance on the ad account and Test app on one of your apps.")}</li>
          <li>{t("Click Generate token, choose that app, no expiry and only the ads_read permission.")}</li>
          <li>{t("Copy the token and the number of the ad account to the fields below.")}</li>
        </ol>
      </Collapsed>
      <Field label={t("Number of the Meta ad account")}>
        <input
          name="accountId"
          inputMode="numeric"
          pattern="\s*(act_)?[0-9]+\s*"
          autoComplete="off"
          defaultValue={accountId ?? ""}
          required
          className={INPUT}
        />
      </Field>
      <Field label={t("Token that reads the ads")}>
        <input name="token" type="password" autoComplete="off" required className={INPUT} />
      </Field>
      <p className="text-xs text-muted">
        {saved
          ? t("A token is already saved. Paste another one only to replace it.")
          : t("It only reads. It is encrypted and never shown again.")}
      </p>
      <button disabled={busy} className={PRIMARY}>
        {busy ? t("Saving…") : t("Connect the spend")}
      </button>
    </form>
  );
}

function OutgoingForm({
  funnelId,
  host,
  busy,
  onSave,
}: {
  funnelId: string;
  host: string | null;
  busy: boolean;
  onSave: (url: string | null) => Promise<boolean>;
}) {
  const { t } = useI18n();
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        void onSave(String(new FormData(form).get("url")).trim()).then((done) => done && form.reset());
      }}
    >
      <Collapsed title={t("How to send the signups and payments to another tool")}>
        <ul className="list-disc space-y-2 pl-5">
          <li>{t("In Zapier, use the Catch Hook of Webhooks by Zapier. It needs a paid plan.")}</li>
          <li>{t("In Make, use the Custom webhook of the Webhooks app.")}</li>
          <li>{t("In n8n, use the Webhook node with the POST method and its production address.")}</li>
          <li>{t("Each signup, meeting, payment, refund and dispute goes with the account id, the name and the email of the person. Say so in the privacy policy of your site first.")}</li>
          <li>{t("Deleting a contact here does not delete it in the other tool.")}</li>
        </ul>
        <p className="mt-3 text-xs text-muted">
          {t("For who checks the signature, the X-OpenReply-Signature header brings t=<seconds>,v1=<HMAC SHA-256 of the seconds, a dot and the body>.")}
        </p>
      </Collapsed>
      <Field label={t("Address of the other tool")}>
        <input
          name="url"
          type="url"
          pattern="https://.+"
          placeholder="https://"
          autoComplete="off"
          required
          className={INPUT}
        />
      </Field>
      <p className="text-xs text-muted">
        {host
          ? t("Sending to {host}. Paste another address only to replace it.", { host })
          : t("Nothing is sent until you save an address. It is encrypted and never shown again.")}
      </p>
      <button disabled={busy} className={PRIMARY}>
        {busy ? t("Saving…") : t("Save the address")}
      </button>
      {host && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {/* Saving another address drops the answer of the last test. */}
          <TestButton key={String(busy)} funnelId={funnelId} />
          <button type="button" disabled={busy} onClick={() => void onSave(null)} className={LINK}>
            {t("Stop sending")}
          </button>
        </div>
      )}
    </form>
  );
}

function TestButton({ funnelId }: { funnelId: string }) {
  const { t } = useI18n();
  const [isSending, startSending] = useTransition();
  const [result, setResult] = useState("");
  const send = () => {
    setResult("");
    startSending(async () => {
      const status = await sendTest(funnelId).catch(() => null);
      if (status === null) setResult(t("The tool did not answer. Check the address and try again."));
      else if (status < 200 || status > 299) setResult(t("The tool refused the test, with the status {status}.", { status }));
      else setResult(t("The test arrived. Look for it in the other tool."));
    });
  };
  return (
    <>
      <button type="button" disabled={isSending} onClick={send} className={LINK}>
        {isSending ? t("Sending…") : t("Send a test")}
      </button>
      <p role="status" className="order-last w-full text-sm">{result}</p>
    </>
  );
}

const BLANK = {
  name: "",
  siteUrl: "",
  instagramAccountId: null as string | null,
  currency: "BRL",
  stripeProductIds: [] as string[],
};

function readFields(form: HTMLFormElement): typeof BLANK {
  const data = new FormData(form);
  const text = (name: string) => String(data.get(name) ?? "").trim();
  return {
    name: text("name"),
    siteUrl: text("siteUrl"),
    instagramAccountId: text("instagramAccountId") || null,
    currency: text("currency"),
    stripeProductIds: text("stripeProductIds").split(/[\s,]+/).filter(Boolean),
  };
}

function FunnelForm({
  funnel = BLANK,
  accounts,
  busy,
  label,
  onSave,
}: {
  funnel?: typeof BLANK;
  accounts: AccountOption[];
  busy: boolean;
  label: "Create funnel" | "Save changes";
  onSave: (fields: typeof BLANK) => Promise<boolean>;
}) {
  const { t } = useI18n();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void onSave(readFields(event.currentTarget));
  }
  return (
    <form className="space-y-4" onSubmit={submit}>
      <Field label={t("Name of the business")}>
        <input name="name" defaultValue={funnel.name} maxLength={80} required className={INPUT} />
      </Field>
      <Field label={t("Address of the site")}>
        <input
          name="siteUrl"
          type="url"
          pattern="https://.+"
          placeholder="https://"
          defaultValue={funnel.siteUrl}
          required
          className={INPUT}
        />
      </Field>
      <Field label={t("Instagram account")}>
        <AccountPicker accounts={accounts} selected={funnel.instagramAccountId} />
      </Field>
      <Field label={t("Currency")}>
        <input
          name="currency"
          pattern="[A-Za-z]{3}"
          defaultValue={funnel.currency}
          required
          className={INPUT}
        />
      </Field>
      <Field label={t("Codes of the Stripe products, one per line")}>
        <textarea
          name="stripeProductIds"
          rows={3}
          placeholder="prod_"
          defaultValue={funnel.stripeProductIds.join("\n")}
          required
          className={INPUT}
        />
      </Field>
      <p className="text-xs text-muted">
        {t("The code starts with prod_. In Stripe, open dashboard.stripe.com/products and click the product to copy it.")}{" "}
        {t("Only these products count. A sale without a Stripe invoice does not show up here.")}
      </p>
      <button disabled={busy} className={PRIMARY}>
        {t(busy ? "Saving…" : label)}
      </button>
    </form>
  );
}

function AccountPicker({
  accounts,
  selected,
}: {
  accounts: AccountOption[];
  selected: string | null;
}) {
  const { t } = useI18n();
  return (
    <select name="instagramAccountId" defaultValue={selected ?? ""} className={INPUT}>
      <option value="">{t("None")}</option>
      {accounts.map(({ id, username }) => (
        <option key={id} value={id}>
          @{username}
        </option>
      ))}
    </select>
  );
}
