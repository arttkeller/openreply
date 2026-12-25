import { expect, it, vi } from "vitest";

const { findAccounts } = vi.hoisted(() => ({ findAccounts: vi.fn() }));
vi.mock("@/lib/workspace-access", () => ({
  hasWorkspaceRole: () => true,
  getCurrentWorkspaceContext: async () => ({ workspaceId: "workspace", userId: "user", role: "OWNER" }),
}));
vi.mock("@/lib/db/client", () => {
  const empty = {
    count: async () => 0,
    findFirst: async () => null,
    findMany: async () => [],
    findUnique: async () => null,
    groupBy: async () => [],
  };
  return {
    prisma: {
      automation: empty,
      dmLog: empty,
      linkClick: empty,
      user: empty,
      workspace: empty,
      instagramAccount: { ...empty, findMany: findAccounts },
    },
  };
});

import { NextRequest } from "next/server";
import { GET } from "@/app/api/dashboard/stats/route";
import { createI18n } from "@/lib/i18n";

it("gives the settings page how much each account would lose", async () => {
  const account = { id: "account", _count: { automations: 2, dmLogs: 122, linkClicks: 40, followerSnapshots: 9 } };
  findAccounts.mockResolvedValue([account]);
  const response = await GET(new NextRequest("https://open.example/api/dashboard/stats"));
  expect((await response.json()).data.instagramAccounts).toEqual([account]);
  expect(findAccounts.mock.calls[0][0].select._count).toEqual({
    select: { automations: true, dmLogs: true, linkClicks: true, followerSnapshots: true },
  });
});

it("lists what disconnecting deletes, and what stays", () => {
  const text = createI18n("pt-BR").t(
    "Disconnect @{username}? This is deleted for good:\n\n• Campaigns, with their links: {campaigns}\n• Message records: {messages}\n• Click records: {clicks}\n• Days of follower history: {days}\n\nThe signups, sales, contacts, contents and the links made in Revenue stay. The Directs and clicks of this account leave the Revenue screens. If you connect it again, choose it in the business too, here in Settings.",
    { username: "shop", campaigns: 2, messages: 122, clicks: 40, days: 9 }
  );
  expect(text.split("\n").filter((line) => line.startsWith("•"))).toEqual([
    "• Campanhas, com os links delas: 2",
    "• Registros de mensagens: 122",
    "• Registros de cliques: 40",
    "• Dias do histórico de seguidores: 9",
  ]);
  expect(text).toContain("Desconectar @shop?");
  expect(text).toContain("Os cadastros, as vendas, os contatos, os conteúdos e os links criados em Receita ficam.");
});
