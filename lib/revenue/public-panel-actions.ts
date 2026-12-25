"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { getCurrentWorkspaceContext } from "@/lib/workspace-access";

/** The link that was turned off never works again: the next one is another. */
export async function setPublicPanel(funnelId: string, isOn: boolean) {
  const context = await getCurrentWorkspaceContext();
  if (context?.role !== "OWNER") throw new Error("Only the owner can change the public panel.");
  await prisma.funnel.updateMany({
    where: {
      id: z.string().parse(funnelId),
      workspaceId: context.workspaceId,
      // Turned on in two tabs, the link that was already sent stays.
      ...(z.boolean().parse(isOn) ? { publicToken: null } : {}),
    },
    data: { publicToken: isOn ? randomBytes(18).toString("base64url") : null },
  });
  revalidatePath("/revenue");
}
