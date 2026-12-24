import { NextRequest, NextResponse } from "next/server";
import {
  connectErrorCode,
  connectLoginFailed,
  openConnectLogin,
} from "@/lib/connect/manage-connection";
import { prisma } from "@/lib/db/client";
import { MetaApiError } from "@/lib/meta/client";
import { canManageWorkspace, getCurrentWorkspaceContext } from "@/lib/workspace-access";
import { getBaseUrl, getMissingInstagramOAuthEnv } from "@/lib/env";
import {
  createOAuthState,
  decryptToken,
  encryptToken,
  getAuthorizationUrl,
} from "@/lib/meta/oauth";
import { withConnectionLock } from "@/lib/zernio/lock-connection";

export async function GET(request: NextRequest) {
  // Starting a login changes the events secret, so a link in another site cannot.
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site")
    return NextResponse.redirect(`${getBaseUrl()}/settings`);
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    return NextResponse.redirect(`${getBaseUrl()}/login`);
  }
  if (!canManageWorkspace(context.role)) {
    return NextResponse.redirect(`${getBaseUrl()}/settings?instagram=forbidden`);
  }
  return request.nextUrl.searchParams.get("provider") === "meta"
    ? startMetaLogin(context.workspaceId)
    : startConnectLogin(context.workspaceId);
}

async function startConnectLogin(workspaceId: string) {
  const connection = await prisma.connectConnection.findUnique({
    where: { workspaceId },
    select: { workspaceId: true },
  });
  if (!connection)
    return NextResponse.redirect(
      `${getBaseUrl()}/settings?instagram=connect_key`
    );
  try {
    return NextResponse.redirect(await requestLoginUrl(workspaceId));
  } catch (error) {
    const refusal = connectLoginFailed(error);
    // Connect refuses before changing anything. After any other failure its
    // events secret may be one that was not saved here, until the next login.
    const refused =
      error instanceof MetaApiError && connectErrorCode(error) !== "unavailable";
    return NextResponse.redirect(
      `${getBaseUrl()}${refused ? refusal : connectLoginFailed("start_failed")}`
    );
  }
}

// Under the lock, so two clicks cannot store the secrets in the wrong order. The
// secret is saved before the person leaves: events start right after the login.
function requestLoginUrl(workspaceId: string): Promise<string> {
  return withConnectionLock(workspaceId, async (tx) => {
    const { apiKey } = await tx.connectConnection.findUniqueOrThrow({
      where: { workspaceId },
      select: { apiKey: true },
    });
    const { authorizeUrl, callbackSecret } = await openConnectLogin({
      apiKey: decryptToken(apiKey),
      workspaceId,
      options: {
        returnUrl: `${getBaseUrl()}/api/connect/callback?state=${createOAuthState(workspaceId)}`,
        // Connect keeps one connection per account: leaving publish out would
        // take it away from the other apps that use this account.
        permissions: ["insights", "publish"],
        rotateCallbackSecret: true,
      },
    });
    if (!callbackSecret) throw new Error("Connect sent no events secret");
    await tx.connectConnection.update({
      where: { workspaceId },
      data: { webhookSecret: encryptToken(callbackSecret) },
    });
    return authorizeUrl;
  });
}

function startMetaLogin(workspaceId: string) {
  // getAuthorizationUrl and createOAuthState call requireEnv, which throws.
  // Without this check an incomplete .env surfaces as a 500 on a plain <a>
  // navigation, which reads to the user as the button doing nothing at all.
  const missingEnv = getMissingInstagramOAuthEnv();
  if (missingEnv.length > 0) {
    return NextResponse.redirect(
      `${getBaseUrl()}/settings?instagram=misconfigured&missing=${encodeURIComponent(
        missingEnv.join(",")
      )}`
    );
  }

  const redirectUri = `${getBaseUrl()}/api/instagram/callback`;
  const state = createOAuthState(workspaceId);

  return NextResponse.redirect(getAuthorizationUrl(redirectUri, state));
}
