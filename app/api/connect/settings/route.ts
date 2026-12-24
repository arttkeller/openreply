import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import {
  connectErrorCode,
  leaveConnect,
  listConnectAccounts,
  openConnectLogin,
  withConnectManagement,
} from "@/lib/connect/manage-connection";
import { getUserInfo } from "@/lib/instagram/provider";
import { MetaApiError, TokenExpiredError } from "@/lib/meta/client";
import { decryptToken, encryptToken } from "@/lib/meta/oauth";
import { withConnectionLock } from "@/lib/zernio/lock-connection";
import { ConnectionError, readBody } from "@/lib/zernio/route-handler";

const keySchema = z.object({ apiKey: z.string().trim().max(512) });

export const GET = withConnectManagement(async ({ workspaceId }) => {
  const saved = await prisma.connectConnection.findUnique({
    where: { workspaceId },
    select: { apiKey: true },
  });
  if (!saved)
    return NextResponse.json({
      success: true,
      data: { configured: false, problem: null, accounts: [] },
    });
  const accounts = await prisma.instagramAccount.findMany({
    where: { workspaceId, provider: "CONNECT" },
    select: {
      id: true,
      username: true,
      instagramId: true,
      connectAccountId: true,
    },
  });
  const apiKey = decryptToken(saved.apiKey);
  const { problem, statuses } = await readStatuses(apiKey);
  return NextResponse.json({
    success: true,
    data: {
      configured: true,
      problem,
      accounts: await Promise.all(
        accounts.map(async ({ id, username, instagramId, connectAccountId }) => {
          const lost =
            !problem &&
            connectAccountId !== null &&
            (await lostAccess({
              provider: "CONNECT",
              apiKey,
              accountId: connectAccountId,
              instagramId,
            }));
          const status = statuses.get(connectAccountId) ?? null;
          return { id, username, status: lost ? "REAUTH_REQUIRED" : status };
        })
      ),
    },
  });
});

// Connect only marks an account close to the end of its access, so a password
// change does not show in its list. Instagram's answer to the profile tells.
async function lostAccess(
  context: Parameters<typeof getUserInfo>[0]["context"]
): Promise<boolean> {
  return getUserInfo({ context }).then(
    () => false,
    (error: unknown) => error instanceof TokenExpiredError
  );
}

// The card still lists the accounts when Connect is down or refuses the key.
async function readStatuses(apiKey: string) {
  try {
    const remote = await listConnectAccounts(apiKey);
    return {
      problem: null,
      statuses: new Map<string | null, string>(
        remote.map(({ accountId, status }) => [accountId, status])
      ),
    };
  } catch (error) {
    if (!(error instanceof MetaApiError)) throw error;
    return {
      problem: connectErrorCode(error) ?? "unavailable",
      statuses: new Map<string | null, string>(),
    };
  }
}

export const POST = withConnectManagement(async ({ workspaceId }, request) => {
  const { apiKey } = await readBody(request, keySchema);
  // Anything else cannot travel in the header, and would look like an outage.
  if (!/^[\x21-\x7e]{8,}$/.test(apiKey))
    throw new ConnectionError("This is not a Connect API key.", 400, "invalid_key");
  await listConnectAccounts(apiKey);
  await withConnectionLock(workspaceId, async (tx) => {
    const saved = await tx.connectConnection.findUnique({
      where: { workspaceId },
      select: { apiKey: true },
    });
    const connected = await tx.instagramAccount.findMany({
      where: { workspaceId, provider: "CONNECT" },
      select: { connectAccountId: true },
    });
    const save = async () => {
      const encrypted = encryptToken(apiKey);
      await tx.connectConnection.upsert({
        where: { workspaceId },
        create: { workspaceId, apiKey: encrypted },
        update: { apiKey: encrypted },
      });
    };
    if (!saved || !connected.length) return save();
    try {
      await takeOverAccounts({ apiKey, workspaceId, connected });
      await save();
    } catch (error) {
      // The accounts already moved to the new key: hand them back. When the old
      // key was revoked this fails too, and the first problem is the useful one.
      await openConnectLogin({
        apiKey: decryptToken(saved.apiKey),
        workspaceId,
      }).catch(() =>
        console.warn("[Connect] The previous key could not take the accounts back")
      );
      throw error;
    }
  });
  return NextResponse.json({ success: true });
});

async function takeOverAccounts({
  apiKey,
  workspaceId,
  connected,
}: {
  apiKey: string;
  workspaceId: string;
  connected: { connectAccountId: string | null }[];
}) {
  await openConnectLogin({ apiKey, workspaceId });
  const visible = new Set<string | null>(
    (await listConnectAccounts(apiKey)).map(({ accountId }) => accountId)
  );
  if (!connected.every(({ connectAccountId }) => visible.has(connectAccountId)))
    throw new ConnectionError(
      "This key does not see the accounts already connected. The current key was kept.",
      409,
      "accounts_not_visible"
    );
}

export const DELETE = withConnectManagement(async ({ workspaceId }) => {
  await withConnectionLock(workspaceId, async (tx) => {
    if (
      await tx.instagramAccount.count({
        where: { workspaceId, provider: "CONNECT" },
      })
    )
      throw new ConnectionError(
        "Disconnect the accounts connected through Connect before removing the key.",
        409,
        "accounts_connected"
      );
    // Accounts that went back to Meta still have their events there, and without
    // the key nobody could stop them.
    const saved = await tx.connectConnection.findUnique({
      where: { workspaceId },
      select: { apiKey: true },
    });
    const left = await tx.instagramAccount.findMany({
      where: { workspaceId, connectAccountId: { not: null } },
      select: { connectAccountId: true },
    });
    if (saved)
      await leaveConnect(
        decryptToken(saved.apiKey),
        left.flatMap(({ connectAccountId }) => connectAccountId ?? [])
      );
    await tx.connectConnection.deleteMany({ where: { workspaceId } });
  });
  return NextResponse.json({ success: true });
});
