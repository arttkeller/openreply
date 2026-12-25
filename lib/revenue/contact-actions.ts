"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { forgetVisitor } from "@/lib/revenue/arrivals";
import { canManageWorkspace, getCurrentWorkspaceContext } from "@/lib/workspace-access";

// Anyone can call these with anything, not only the buttons of the screen.
const code = z.string().trim().min(1).max(200);

async function managedWorkspace() {
  const context = await getCurrentWorkspaceContext();
  if (!context || !canManageWorkspace(context.role))
    throw new Error("Only workspace owners and admins can change contacts.");
  return context.workspaceId;
}

/** A test contact and everything it did leave the sums. */
export async function setContactTest(contactId: string, isTest: boolean) {
  const workspaceId = await managedWorkspace();
  const data = { isTest: z.boolean().parse(isTest) };
  const { id } = await prisma.contact.findFirstOrThrow({
    where: { id: code.parse(contactId), funnel: { workspaceId } },
    select: { id: true },
  });
  await prisma.$transaction([
    prisma.contact.update({ where: { id }, data }),
    prisma.conversion.updateMany({ where: { contactId: id }, data }),
  ]);
  revalidatePath("/revenue", "layout");
}

/** Deletes the person behind an account of the site, for good: no later notice
 * records them again. What they did stays, without the person, and stays marked
 * when it was a test, for what the same subscription brings later. */
export async function excludeContact(funnelId: string, account: string) {
  const workspaceId = await managedWorkspace();
  const externalId = code.parse(account);
  const funnel = await prisma.funnel.findFirstOrThrow({
    where: { id: code.parse(funnelId), workspaceId },
    select: { id: true },
  });
  const contact = { funnelId: funnel.id, externalId };
  const known = await prisma.contact.findFirst({ where: contact, select: { visitorId: true } });
  await prisma.$transaction([
    prisma.funnel.updateMany({
      where: { id: funnel.id, NOT: { excludedContacts: { has: externalId } } },
      data: { excludedContacts: { push: externalId } },
    }),
    ...(known?.visitorId ? forgetVisitor(funnel.id, known.visitorId) : []),
    prisma.contact.deleteMany({ where: contact }),
  ]);
  revalidatePath("/revenue", "layout");
}
