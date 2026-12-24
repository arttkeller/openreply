import { z } from "zod";
import { getBaseUrl } from "@/lib/env";
import {
  MetaApiError,
  RateLimitError,
  TokenExpiredError,
} from "@/lib/meta/client";
import {
  ConnectionError,
  withConnectionManagement,
} from "@/lib/zernio/route-handler";
import { connectCall, connectRequest } from "./client";

const accountsSchema = z.object({
  data: z.array(
    z.object({
      accountId: z.string().min(1),
      professionalId: z.string().nullable(),
      username: z.string().nullable(),
      name: z.string().nullable(),
      status: z.string(),
      grantedScopes: z.array(z.string()),
    })
  ),
});
const loginSchema = z.object({
  authorizeUrl: z.url({ protocol: /^https$/, hostname: /^www\.instagram\.com$/ }),
  callbackSecret: z.string().min(32).optional(),
});

/** The accounts that belong to this key. */
export async function listConnectAccounts(apiKey: string) {
  const body = await connectRequest<unknown>({ apiKey, path: "/accounts" });
  return accountsSchema.parse(body).data;
}

/** Stops the events of these accounts. A refusal does not count as a failure:
 * the account or the key is already gone there, and trying again changes nothing.
 * An outage does, so that the caller keeps the account and the person retries. */
export async function leaveConnect(apiKey: string, accountIds: string[]) {
  for (const accountId of accountIds) {
    const outcome = await connectCall<null>({
      apiKey,
      path: `/accounts/${encodeURIComponent(accountId)}`,
      method: "DELETE",
    });
    if (outcome.ok) continue;
    if (outcome.status === 429 || outcome.status >= 500) throw outcome.error;
    console.warn("[Connect] Account was not there:", outcome.error.message);
  }
}

/** Asks for a login link. This also hands the workspace's events destination,
 * and the accounts in it, to `apiKey`. */
export async function openConnectLogin({
  apiKey,
  workspaceId,
  options,
}: {
  apiKey: string;
  workspaceId: string;
  options?: {
    returnUrl: string;
    permissions: string[];
    rotateCallbackSecret: true;
  };
}) {
  const body = await connectRequest<unknown>({
    apiKey,
    path: "/connect",
    method: "POST",
    body: {
      callbackUrl: `${getBaseUrl()}/api/connect/webhook/${workspaceId}`,
      callbackName: "OpenReply",
      ...options,
    },
  });
  return loginSchema.parse(body);
}

/** Codes that the screens translate, in lib/connect/error-text.ts. */
export function connectErrorCode(error: MetaApiError): string | undefined {
  if (error instanceof TokenExpiredError) return "invalid_key";
  if (error instanceof RateLimitError) return "busy";
  if (error.code === 403) return "missing_scope";
  return error.code >= 500 ? "unavailable" : undefined;
}

/** Where to send the person after a login that did not finish. `cause` is an
 * error, or the reason that Connect put in the return address. */
export function connectLoginFailed(cause: unknown): string {
  if (cause instanceof Error)
    console.error("[Connect] Login failed:", cause.message);
  const reason = failureReason(cause);
  return `/settings?instagram=connect_failed${reason ? `&reason=${reason}` : ""}`;
}

function failureReason(cause: unknown): string | undefined {
  if (cause instanceof MetaApiError) return connectErrorCode(cause);
  if (cause instanceof ConnectionError) return cause.code;
  return typeof cause === "string" && /^[a-z_]{1,40}$/.test(cause)
    ? cause
    : undefined;
}

export const withConnectManagement = (
  handler: Parameters<typeof withConnectionManagement>[1]
) =>
  withConnectionManagement(
    {
      name: "Connect",
      explain: (error) => ({
        error: error.message,
        code: connectErrorCode(error),
      }),
    },
    handler
  );
