"use server";

import { z } from "zod";
import { getCurrentUserId } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { getCurrentWorkspaceContext } from "@/lib/workspace-access";

/** The person's own choice, so any role may make it. */
export async function openWorkspace(workspaceId: string) {
  const userId = await getCurrentUserId();
  if (!userId) throw new Error("Sign in first.");
  await prisma.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId: z.string().parse(workspaceId), userId } },
    data: { openedAt: new Date() },
  });
}

/** For a tab to notice that another one changed the workspace. */
export async function readOpenWorkspace() {
  return (await getCurrentWorkspaceContext())?.workspaceId ?? null;
}
