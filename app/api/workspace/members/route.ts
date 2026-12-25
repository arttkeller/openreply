import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { isEmailAllowedToSignIn } from "@/lib/env";
import { joinWorkspace, transferWorkspace } from "@/lib/workspace";
import {
  buildInvitationUrl,
  generateInvitationToken,
  getInvitationExpiry,
  normalizeInvitationEmail,
} from "@/lib/workspace-invitations";
import {
  canManageWorkspace,
  getCurrentWorkspaceContext,
  hasWorkspaceRole,
  type WorkspaceContext,
} from "@/lib/workspace-access";

const inviteSchema = z.object({
  /** The one on the screen: another tab may have opened another since. */
  workspaceId: z.string(),
  email: z.string().email(),
  role: z.enum(["ADMIN", "MEMBER", "VIEWER"]).default("MEMBER"),
});

const updateMemberSchema = z.object({
  memberId: z.string().min(1),
  role: z.enum(["OWNER", "ADMIN", "MEMBER", "VIEWER"]),
});

const deleteSchema = z.object({
  memberId: z.string().min(1).optional(),
  invitationId: z.string().min(1).optional(),
});

async function getMemberPayload({ workspaceId, userId, role }: WorkspaceContext) {
  const [members, invitations] = await Promise.all([
    prisma.workspaceMember.findMany({
      where: { workspaceId },
      orderBy: [{ role: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        role: true,
        createdAt: true,
        user: {
          select: {
            id: true,
            email: true,
            name: true,
          },
        },
      },
    }),
    prisma.workspaceInvitation.findMany({
      where: { workspaceId, status: "PENDING" },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        email: true,
        role: true,
        token: true,
        expiresAt: true,
        createdAt: true,
      },
    }),
  ]);

  return {
    workspaceId,
    currentUserId: userId,
    currentUserRole: role,
    members,
    invitations: invitations.map((invitation) => ({
      ...invitation,
      inviteUrl: buildInvitationUrl(invitation.token),
    })),
  };
}

export async function GET() {
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }
  if (!hasWorkspaceRole(context.role, "MEMBER")) {
    return NextResponse.json(
      { success: false, error: "Your access is read only" },
      { status: 403 }
    );
  }

  return NextResponse.json({
    success: true,
    data: await getMemberPayload(context),
  });
}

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
      { success: false, error: "Only owners and admins can invite members" },
      { status: 403 }
    );
  }

  const body = await request.json();
  const parsed = inviteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Invalid invitation", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  if (parsed.data.workspaceId !== context.workspaceId) {
    return NextResponse.json(
      { success: false, error: "Another workspace is open now" },
      { status: 409 }
    );
  }

  const email = normalizeInvitationEmail(parsed.data.email);
  // The invitation would open, and then the login would refuse the person.
  if (!isEmailAllowedToSignIn(email)) {
    return NextResponse.json(
      {
        success: false,
        error: "This address is not in ALLOWED_EMAILS",
        code: "email_not_allowed",
      },
      { status: 400 }
    );
  }
  const existingUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });

  if (existingUser) {
    await prisma.$transaction(
      joinWorkspace({
        workspaceId: context.workspaceId,
        userId: existingUser.id,
        role: parsed.data.role,
      })
    );
  } else {
    await prisma.workspaceInvitation.upsert({
      where: {
        workspaceId_email: {
          workspaceId: context.workspaceId,
          email,
        },
      },
      create: {
        workspaceId: context.workspaceId,
        email,
        role: parsed.data.role,
        token: generateInvitationToken(),
        invitedByUserId: context.userId,
        expiresAt: getInvitationExpiry(),
      },
      update: {
        role: parsed.data.role,
        status: "PENDING",
        token: generateInvitationToken(),
        invitedByUserId: context.userId,
        expiresAt: getInvitationExpiry(),
      },
    });
  }

  return NextResponse.json({
    success: true,
    data: await getMemberPayload(context),
  });
}

export async function PATCH(request: NextRequest) {
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }
  if (!canManageWorkspace(context.role)) {
    return NextResponse.json(
      { success: false, error: "Only owners and admins can update roles" },
      { status: 403 }
    );
  }

  const parsed = updateMemberSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Invalid member update" },
      { status: 400 }
    );
  }

  const { memberId, role } = parsed.data;
  const isTransfer = role === "OWNER";
  if (isTransfer && context.role !== "OWNER") {
    return NextResponse.json(
      { success: false, error: "Only the owner can give the workspace away" },
      { status: 403 }
    );
  }

  const isUpdated = isTransfer
    ? await transferWorkspace(context, memberId)
    : (
        await prisma.workspaceMember.updateMany({
          where: { id: memberId, workspaceId: context.workspaceId, role: { not: "OWNER" } },
          data: { role },
        })
      ).count > 0;
  if (!isUpdated) {
    return NextResponse.json(
      { success: false, error: "Member cannot be updated" },
      { status: 400 }
    );
  }

  return NextResponse.json({
    success: true,
    data: await getMemberPayload(isTransfer ? { ...context, role: "ADMIN" } : context),
  });
}

export async function DELETE(request: NextRequest) {
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }
  if (!canManageWorkspace(context.role)) {
    return NextResponse.json(
      { success: false, error: "Only owners and admins can remove members" },
      { status: 403 }
    );
  }

  const parsed = deleteSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success || (!parsed.data.memberId && !parsed.data.invitationId)) {
    return NextResponse.json(
      { success: false, error: "Missing member or invitation ID" },
      { status: 400 }
    );
  }

  if (parsed.data.memberId) {
    const { count } = await prisma.workspaceMember.deleteMany({
      where: {
        id: parsed.data.memberId,
        workspaceId: context.workspaceId,
        role: { not: "OWNER" },
        userId: { not: context.userId },
      },
    });
    if (!count) {
      return NextResponse.json(
        { success: false, error: "Member cannot be removed" },
        { status: 400 }
      );
    }
  }

  if (parsed.data.invitationId) {
    await prisma.workspaceInvitation.updateMany({
      where: {
        id: parsed.data.invitationId,
        workspaceId: context.workspaceId,
        status: "PENDING",
      },
      data: { status: "REVOKED" },
    });
  }

  return NextResponse.json({
    success: true,
    data: await getMemberPayload(context),
  });
}
