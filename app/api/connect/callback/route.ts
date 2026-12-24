import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@/app/generated/prisma/client";
import {
  connectLoginFailed,
  listConnectAccounts,
} from "@/lib/connect/manage-connection";
import { getBaseUrl } from "@/lib/env";
import { authorizeLoginReturn } from "@/lib/instagram/login-return";
import { decryptToken } from "@/lib/meta/oauth";
import { withConnectionLock } from "@/lib/zernio/lock-connection";
import { ConnectionError } from "@/lib/zernio/route-handler";

const CONNECTED = "/dashboard?connected=true";
const goTo = (path: string) => NextResponse.redirect(`${getBaseUrl()}${path}`);

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const login = await authorizeLoginReturn(params.get("state"));
  if ("refusedTo" in login) return goTo(login.refusedTo);

  const result = params.get("instagram");
  if (result === "cancelled") return goTo("/settings?instagram=denied");
  if (result !== "connected")
    return goTo(connectLoginFailed(params.get("reason")));

  try {
    const { workspaceId } = login;
    return goTo(
      await withConnectionLock(workspaceId, (tx) =>
        switchToConnect(tx, workspaceId, params.get("account"))
      )
    );
  } catch (error) {
    return goTo(connectLoginFailed(error));
  }
}

/** One update of the row that already exists, so campaigns and logs stay with it
 * and only one of the two paths is ever active. Resolves to the next page. */
async function switchToConnect(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  accountId: string | null
): Promise<string> {
  const { apiKey } = await tx.connectConnection.findUniqueOrThrow({
    where: { workspaceId },
    select: { apiKey: true },
  });
  const remote = (await listConnectAccounts(decryptToken(apiKey))).find(
    (account) => account.accountId === accountId
  );
  if (!remote?.professionalId)
    throw new ConnectionError("Account not found", 409, "account_missing");
  if (!remote.grantedScopes.includes("instagram_business_manage_comments")) {
    // Connect already replaced its access with this one, so an account that was
    // using it stopped receiving comments.
    await tx.instagramAccount.updateMany({
      where: {
        workspaceId,
        connectAccountId: remote.accountId,
        provider: "CONNECT",
      },
      data: { webhookSubscribed: false },
    });
    return connectLoginFailed("comments");
  }

  const instagramId = remote.professionalId;
  // tokenExpiresAt stays as it is: it belongs to the old access, still in use as
  // the way back.
  const data = {
    provider: "CONNECT" as const,
    connectAccountId: remote.accountId,
    webhookSubscribed: true,
    ...(remote.username ? { username: remote.username } : {}),
    ...(remote.name ? { name: remote.name } : {}),
  };
  const existing = await tx.instagramAccount.findUnique({
    where: { instagramId },
    select: { id: true },
  });
  if (!existing) {
    await tx.instagramAccount.create({
      data: {
        username: instagramId,
        ...data,
        workspaceId,
        instagramId,
        accessToken: "",
      },
    });
    return CONNECTED;
  }
  const { count } = await tx.instagramAccount.updateMany({
    where: {
      id: existing.id,
      workspaceId,
      provider: { in: ["META", "CONNECT"] },
    },
    data,
  });
  // None: the account belongs to another workspace or to Zernio.
  return count ? CONNECTED : "/settings?instagram=already_connected";
}
