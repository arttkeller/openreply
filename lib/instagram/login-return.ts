import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { verifyOAuthState } from "@/lib/meta/oauth";
import { canManageWorkspace } from "@/lib/workspace-access";

/** The workspace that started this login, or the page to send the person to when
 * they may not finish it. */
export async function authorizeLoginReturn(
  stateParam: string | null
): Promise<{ workspaceId: string } | { refusedTo: string }> {
  const state = verifyOAuthState(stateParam);
  if (!state) return { refusedTo: "/settings?instagram=invalid" };

  const session = await auth();
  if (!session?.user?.id) return { refusedTo: "/login" };

  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId: state.workspaceId, userId: session.user.id },
  });
  return membership && canManageWorkspace(membership.role)
    ? { workspaceId: state.workspaceId }
    : { refusedTo: "/settings?instagram=forbidden" };
}
