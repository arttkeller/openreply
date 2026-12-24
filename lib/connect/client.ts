import {
  MetaApiError,
  PermissionError,
  RateLimitError,
  TokenExpiredError,
} from "@/lib/meta/client";
import { getConnectApiUrl } from "@/lib/env";

export class ConnectApiError extends MetaApiError {
  constructor(status: number, message: string) {
    super(status, undefined, undefined, message);
    this.name = "ConnectApiError";
  }
}

type ConnectRequest = {
  apiKey: string;
  path: string;
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
  idempotencyKey?: string;
};

export type ConnectOutcome<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: MetaApiError };

// Connect answers { error: { code, message } }. Meta's own refusals come as
// HTTP 422 with the code meta_<number> and Meta's message, which the worker
// reads to tell a rejected button template from a closed conversation.
function failure(status: number, body: unknown): ConnectOutcome<never> {
  const { code, message } =
    (body as { error?: { code?: unknown; message?: unknown } } | null)?.error ??
    {};
  const reason = typeof code === "string" ? code : `http_${status}`;
  const text = `Connect: ${typeof message === "string" ? message.slice(0, 300) : "request failed"} (${reason})`;
  return { ok: false, status, error: toError(status, reason, text) };
}

function toError(status: number, reason: string, text: string): MetaApiError {
  if (
    status === 401 ||
    reason === "meta_190" ||
    reason === "instagram_reauth_required"
  )
    return new TokenExpiredError(text);
  if (status === 429 || /^meta_(4|17|368)$/.test(reason))
    return new RateLimitError(text);
  if (/^(meta_(100|200)|instagram_\w+_not_granted)$/.test(reason))
    return new PermissionError(text);
  const metaCode = /^meta_(\d+)$/.exec(reason)?.[1];
  return metaCode
    ? new MetaApiError(Number(metaCode), undefined, undefined, text)
    : new ConnectApiError(status, text);
}

/** One request, with every HTTP or network failure as a value: a send needs the
 * status to know whether the message may have gone out. */
export async function connectCall<T>({
  apiKey,
  path,
  method = "GET",
  body,
  idempotencyKey,
}: ConnectRequest): Promise<ConnectOutcome<T>> {
  try {
    const response = await fetch(
      new URL(`/api/v1/instagram${path}`, getConnectApiUrl()),
      {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      }
    );
    const { status } = response;
    if (status === 204) return { ok: true, status, data: null as T };
    const data: unknown = await response.json().catch(() => null);
    // 202 is an error body although response.ok is true: an earlier send with
    // the same key was never confirmed.
    if (!response.ok || status === 202) return failure(status, data);
    return data ? { ok: true, status, data: data as T } : failure(502, null);
  } catch {
    return failure(502, null);
  }
}

export async function connectRequest<T>(request: ConnectRequest): Promise<T> {
  const outcome = await connectCall<T>(request);
  if (!outcome.ok) throw outcome.error;
  return outcome.data;
}
