import type { NextRequest } from "next/server";

/** The scheduler sends either secret, see scripts/cron.sh. */
export function isCronRequest(request: NextRequest) {
  const secret = process.env.CRON_SECRET || process.env.NEXTAUTH_SECRET;
  return (
    Boolean(secret) &&
    request.headers.get("authorization") === `Bearer ${secret}`
  );
}
