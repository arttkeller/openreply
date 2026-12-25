import { redirect } from "next/navigation";
import { prisma } from "@/lib/db/client";
import { readPeriod } from "@/lib/revenue/period";
import type { Scope, Touch } from "@/lib/revenue/report";
import { canManageWorkspace, getCurrentWorkspaceContext } from "@/lib/workspace-access";

export type Query = Promise<Record<string, string | string[] | undefined>>;

/** What every revenue screen shows, read from its address. Null without a funnel. */
export async function readView(searchParams: Query) {
  // The layout does not protect a page: the two render at the same time.
  const context = await getCurrentWorkspaceContext();
  if (!context) redirect("/login");
  const funnels = await prisma.funnel.findMany({
    where: { workspaceId: context.workspaceId },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, currency: true, instagramAccountId: true },
  });
  const query = await searchParams;
  const funnel = funnels.find(({ id }) => id === query.funnel) ?? funnels[0];
  if (!funnel) return null;

  const { days, from, to } = readPeriod(query);
  const touch: Touch = query.touch === "first" ? "first" : "last";
  const scope: Scope = {
    funnelId: funnel.id,
    currency: funnel.currency,
    accountId: funnel.instagramAccountId,
    from,
    to,
    touch,
  };
  return {
    scope,
    query,
    canManage: canManageWorkspace(context.role),
    isOwner: context.role === "OWNER",
    header: {
      funnels: funnels.map(({ id, name }) => ({ id, name })),
      funnelId: funnel.id,
      days,
      from,
      to,
      touch,
    },
  };
}
