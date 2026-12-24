import { expect, it, vi } from "vitest";

const { findAccounts } = vi.hoisted(() => ({ findAccounts: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  getCurrentUserId: async () => null,
  getCurrentWorkspaceId: async () => "workspace",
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
      workspace: empty,
      instagramAccount: { ...empty, findMany: findAccounts },
    },
  };
});

import { NextRequest } from "next/server";
import { GET } from "@/app/api/dashboard/stats/route";
import { createI18n } from "@/lib/i18n";

it("gives the settings page how much each account would lose", async () => {
  const account = { id: "account", _count: { automations: 2, dmLogs: 122 } };
  findAccounts.mockResolvedValue([account]);
  const response = await GET(new NextRequest("https://open.example/api/dashboard/stats"));
  expect((await response.json()).data.instagramAccounts).toEqual([account]);
  expect(findAccounts.mock.calls[0][0].select._count).toEqual({
    select: { automations: true, dmLogs: true },
  });
});

it("says that disconnecting deletes, and how much", () => {
  const text = createI18n("pt-BR").t(
    "Disconnect @{username}? OpenReply will permanently delete its campaigns ({campaigns}), message records ({records}), links, clicks and follower history.",
    { username: "shop", campaigns: 2, records: 122 }
  );
  expect(text).toContain("@shop");
  expect(text).toContain("apagar para sempre as campanhas (2), os registros de mensagens (122)");
});
