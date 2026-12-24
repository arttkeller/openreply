import { decryptToken } from "@/lib/meta/oauth";
import { prisma } from "@/lib/db/client";
import type { InstagramProvider } from "@/app/generated/prisma/client";

export type InstagramContext =
  | { provider: "META"; accessToken: string }
  | {
      provider: "ZERNIO";
      apiKey: string;
      accountId: string;
      instagramId: string;
      operationId?: string;
    }
  | {
      provider: "CONNECT";
      apiKey: string;
      /** App-scoped id: how Connect names the account. */
      accountId: string;
      /** Professional id: how OpenReply names it. */
      instagramId: string;
      operationId?: string;
    };

export type ProviderAccount = {
  provider: InstagramProvider;
  workspaceId: string;
  zernioAccountId: string | null;
  connectAccountId: string | null;
  instagramId: string;
  accessToken: string;
};

export function hasInstagramCredentials(
  account: Pick<
    ProviderAccount,
    "provider" | "accessToken" | "zernioAccountId" | "connectAccountId"
  >
) {
  if (account.provider === "CONNECT") return Boolean(account.connectAccountId);
  return account.provider === "ZERNIO"
    ? Boolean(account.zernioAccountId)
    : Boolean(account.accessToken);
}

export async function createInstagramContext(
  account: ProviderAccount,
  operationId?: string
): Promise<InstagramContext> {
  if (account.provider === "CONNECT")
    return createConnectContext(account, operationId);
  if (account.provider !== "ZERNIO")
    return { provider: "META", accessToken: decryptToken(account.accessToken) };
  if (!account.zernioAccountId)
    throw new Error("Zernio account is not connected");
  const connection = await prisma.zernioConnection.findUnique({
    where: { workspaceId: account.workspaceId },
    select: { apiKey: true },
  });
  if (!connection) throw new Error("Zernio workspace connection is missing");
  return {
    provider: "ZERNIO",
    apiKey: decryptToken(connection.apiKey),
    accountId: account.zernioAccountId,
    instagramId: account.instagramId,
    ...(operationId ? { operationId } : {}),
  };
}

async function createConnectContext(
  account: ProviderAccount,
  operationId?: string
): Promise<ConnectContext> {
  if (!account.connectAccountId)
    throw new Error("Connect account is not connected");
  const connection = await prisma.connectConnection.findUnique({
    where: { workspaceId: account.workspaceId },
    select: { apiKey: true },
  });
  if (!connection) throw new Error("Connect workspace connection is missing");
  return {
    provider: "CONNECT",
    apiKey: decryptToken(connection.apiKey),
    accountId: account.connectAccountId,
    instagramId: account.instagramId,
    ...(operationId ? { operationId } : {}),
  };
}

/** An account has two ids and Instagram may answer with either one. OpenReply
 * only knows the professional id, so its own messages must never carry the other. */
export function toProfessionalId(
  account: { accountId: string; instagramId: string },
  id: string
) {
  return id === account.accountId ? account.instagramId : id;
}

export type ConnectContext = Extract<InstagramContext, { provider: "CONNECT" }>;
export type ZernioContext = Extract<InstagramContext, { provider: "ZERNIO" }>;
