import { NextRequest, NextResponse } from "next/server";
import { connectErrorCode, leaveConnect } from "@/lib/connect/manage-connection";
import { prisma } from "@/lib/db/client";
import { MetaApiError } from "@/lib/meta/client";
import { decryptToken } from "@/lib/meta/oauth";
import {
  canManageWorkspace,
  getCurrentWorkspaceContext,
} from "@/lib/workspace-access";
import { isForeignOrigin } from "@/lib/zernio/route-handler";

export async function POST(request: NextRequest) {
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  if (!canManageWorkspace(context.role)) {
    return NextResponse.json(
      { success: false, error: "Only owners and admins can disconnect accounts" },
      { status: 403 }
    );
  }

  if (isForeignOrigin(request)) {
    return NextResponse.json(
      { success: false, error: "Invalid request origin." },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const instagramAccountId =
    typeof body.instagramAccountId === "string" ? body.instagramAccountId : null;

  const accounts = {
    workspaceId: context.workspaceId,
    ...(instagramAccountId ? { id: instagramAccountId } : {}),
  };
  try {
    await tellConnect(accounts);
  } catch (error) {
    if (!(error instanceof MetaApiError)) throw error;
    return NextResponse.json(
      { success: false, error: error.message, code: connectErrorCode(error) },
      { status: 502 }
    );
  }
  await prisma.instagramAccount.deleteMany({ where: accounts });

  return NextResponse.json({ success: true });
}

// An account that went back to the direct login still has its events there.
async function tellConnect(accounts: { workspaceId: string; id?: string }) {
  const known = await prisma.instagramAccount.findMany({
    where: { ...accounts, connectAccountId: { not: null } },
    select: { connectAccountId: true },
  });
  if (!known.length) return;
  const connection = await prisma.connectConnection.findUnique({
    where: { workspaceId: accounts.workspaceId },
    select: { apiKey: true },
  });
  if (!connection) return;
  await leaveConnect(
    decryptToken(connection.apiKey),
    known.flatMap(({ connectAccountId }) => connectAccountId ?? [])
  );
}
