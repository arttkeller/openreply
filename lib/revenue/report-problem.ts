import type { Funnel } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";

/** Shows up in Diagnostics. Never with the person's data. */
export function reportProblem(
  { id: funnelId, workspaceId }: Pick<Funnel, "id" | "workspaceId">,
  message: string,
  id: string
) {
  return prisma.operationalEvent.create({
    data: {
      workspaceId,
      source: "SYSTEM",
      level: "ERROR",
      message,
      payload: { funnelId, id },
    },
  });
}
