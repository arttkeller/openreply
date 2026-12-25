"use server";

import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { managedWorkspace } from "@/lib/revenue/managed-workspace";
import { sendSample } from "@/lib/revenue/outgoing-notice";

/** The status the other tool answered, or null when nothing did. */
export async function sendTest(funnelId: string) {
  const workspaceId = await managedWorkspace();
  const funnel = await prisma.funnel.findFirstOrThrow({
    where: { id: z.string().parse(funnelId), workspaceId },
  });
  return sendSample(funnel).catch(() => null);
}
