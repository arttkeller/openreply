import { prisma } from "@/lib/db/client";
import type { Prisma, Workspace, WorkspaceRole } from "@/app/generated/prisma/client";

export type Membership = { workspace: Workspace; role: WorkspaceRole };

function normalizeInviteEmail(email: string) {
  return email.trim().toLowerCase();
}

type NewMember = Pick<Prisma.WorkspaceMemberUncheckedCreateInput, "workspaceId" | "userId" | "role">;

/** For a transaction. Who is already in gets the new role, but the owner, who
 * only leaves that role by giving the workspace away. */
export const joinWorkspace = ({ workspaceId, userId, role }: NewMember) => [
  prisma.workspaceMember.createMany({ data: { workspaceId, userId, role }, skipDuplicates: true }),
  prisma.workspaceMember.updateMany({
    where: { workspaceId, userId, role: { not: "OWNER" } },
    data: { role },
  }),
];

export async function acceptPendingInvitationsForUser(
  userId: string,
  email?: string | null
): Promise<void> {
  if (!email) return;

  const normalizedEmail = normalizeInviteEmail(email);
  const now = new Date();
  const invitations = await prisma.workspaceInvitation.findMany({
    where: {
      email: normalizedEmail,
      status: "PENDING",
      expiresAt: { gt: now },
    },
  });

  for (const invitation of invitations) {
    await prisma.$transaction([
      ...joinWorkspace({ ...invitation, userId }),
      prisma.workspaceInvitation.update({
        where: { id: invitation.id },
        data: {
          status: "ACCEPTED",
          acceptedAt: now,
        },
      }),
    ]);
  }
}

/** The workspace the person chose last, or the oldest one of who never chose. */
const getWorkspaceMembership = (userId: string): Promise<Membership | null> =>
  prisma.workspaceMember.findFirst({
    where: { userId },
    select: { workspace: true, role: true },
    orderBy: [{ openedAt: { sort: "desc", nulls: "last" } }, { createdAt: "asc" }],
  });

export async function ensureWorkspaceForUser(
  userId: string,
  email?: string | null
): Promise<Membership> {
  await acceptPendingInvitationsForUser(userId, email);

  const existingMembership = await getWorkspaceMembership(userId);
  if (existingMembership) return existingMembership;

  const workspaceName = email ? `${email.split("@")[0]}'s workspace` : "My workspace";

  const workspace = await prisma.workspace.create({
    data: {
      name: workspaceName,
      ownerId: userId,
      members: {
        create: {
          userId,
          role: "OWNER",
        },
      },
    },
  });
  return { workspace, role: "OWNER" };
}

export async function getOpenMembership(userId: string): Promise<Membership> {
  const membership = await getWorkspaceMembership(userId);
  if (membership) return membership;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  return ensureWorkspaceForUser(userId, user?.email);
}

/** The old owner stays as an admin. False when the member left the workspace. */
export const transferWorkspace = (
  { workspaceId, userId }: { workspaceId: string; userId: string },
  memberId: string
) =>
  prisma.$transaction(async (tx) => {
    const [next] = await tx.workspaceMember.updateManyAndReturn({
      where: { id: memberId, workspaceId, userId: { not: userId } },
      data: { role: "OWNER" },
    });
    if (!next) return false;
    // Two transfers at once: the second one finds another owner here, and undoes itself.
    await tx.workspace.update({
      where: { id: workspaceId, ownerId: userId },
      data: { ownerId: next.userId },
    });
    await tx.workspaceMember.updateMany({ where: { workspaceId, userId }, data: { role: "ADMIN" } });
    return true;
  });
