import type { StaticMessageKey } from "@/lib/i18n";

const ERRORS: Record<string, StaticMessageKey> = {
  invalid_key: "Connect refused this API key. It may be mistyped, expired or revoked.",
  missing_scope: "This key does not have the instagram:manage permission. Create one in Connect that does.",
  busy: "Too many requests to Connect. Wait a minute and try again.",
  unavailable: "Connect did not answer. Wait a minute and try again.",
  accounts_not_visible: "This key does not see the accounts already connected. The current key was kept.",
  // Reasons for a login that did not finish.
  professional: "This Instagram account is personal. Change it to a professional account in the Instagram app and connect again.",
  permissions: "Instagram did not grant every permission. Connect again and accept all of them.",
  comments: "Access to comments was not allowed, and comment campaigns need it. Connect again and accept that permission.",
  start_failed: "Connect did not finish opening the login. Click Connect Instagram again. Until then, accounts already on Connect may stop receiving comments and messages.",
  account_missing: "The account you chose does not belong to the saved Connect key. Connect again.",
  accounts_connected: "Disconnect the accounts connected through Connect before removing the key.",
};

export function connectErrorText(code: unknown): StaticMessageKey | undefined {
  return typeof code === "string" && Object.hasOwn(ERRORS, code)
    ? ERRORS[code]
    : undefined;
}
