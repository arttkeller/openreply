import { prisma } from "@/lib/db/client";
import { TokenExpiredError } from "@/lib/instagram/provider";

/** Shows in the diagnostics what a daily job could not do for an account. */
export async function recordAccountFailure(
  { username, workspaceId }: { username: string; workspaceId: string },
  err: unknown,
  failed: string,
  details: Record<string, number> = {}
): Promise<string> {
  const reason = err instanceof Error ? err.message : "Unknown error";
  // The diagnostics list the errors of this source. Without this, an account that
  // lost access just stops answering people. A revoked Connect key looks the same
  // from here, so the message names both ways out.
  const lostAccess = err instanceof TokenExpiredError;
  await prisma.operationalEvent
    .create({
      data: {
        source: lostAccess ? "TOKEN_REFRESH" : "SYSTEM",
        level: lostAccess ? "ERROR" : "WARNING",
        workspaceId,
        message: lostAccess
          ? `Instagram access lost for @${username}. Open Settings to reconnect it or to replace the Connect key.`
          : failed,
        payload: { username, reason, ...details },
      },
    })
    .catch(() => {});
  return reason;
}
