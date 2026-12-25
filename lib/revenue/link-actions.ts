"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { markLink, PLACES } from "@/lib/revenue/links";
import { managedWorkspace } from "@/lib/revenue/managed-workspace";

const linkSchema = z.object({
  funnelId: z.string(),
  name: z.string().trim().min(1).max(80),
  place: z.enum(PLACES),
  page: z.string().trim().max(500),
});

/** A link is a content that exists before its first arrival. */
export async function createLink(fields: unknown) {
  const workspaceId = await managedWorkspace();
  const { funnelId, name, place, page } = linkSchema.parse(fields);
  const { siteUrl } = await prisma.funnel.findFirstOrThrow({
    where: { id: funnelId, workspaceId },
    select: { siteUrl: true },
  });
  const { url, origin } = markLink({ page, siteUrl, place, name });
  await prisma.content.create({ data: { funnelId, ...origin, title: name, linkUrl: url } });
  revalidatePath("/revenue", "layout");
}
