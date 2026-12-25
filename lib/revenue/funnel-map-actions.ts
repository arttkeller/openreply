"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { RevenueSource } from "@/app/generated/prisma/enums";
import { prisma } from "@/lib/db/client";
import { STEPS } from "@/lib/revenue/funnel-map";
import { managedWorkspace } from "@/lib/revenue/managed-workspace";

const mapSchema = z.object({
  funnelId: z.string(),
  steps: z.array(z.enum(STEPS)).refine((steps) => steps.length === STEPS.length && new Set(steps).size === STEPS.length),
  hiddenSteps: z.array(z.enum([...STEPS, ...Object.values(RevenueSource)])).max(20),
});

export async function saveFunnelMap(fields: unknown) {
  const workspaceId = await managedWorkspace();
  const { funnelId, ...map } = mapSchema.parse(fields);
  await prisma.funnel.update({ where: { id: funnelId, workspaceId }, data: map, select: { id: true } });
  revalidatePath("/revenue/funnel");
}
