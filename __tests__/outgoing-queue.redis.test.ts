/** Both workers of worker/dm-worker.ts on a real queue, with a tool that accepts
 * the connection and never answers. Skipped without TEST_REDIS_URL. */
import { request as plainRequest } from "node:http";
import { createServer, type AddressInfo, type Server } from "node:net";
import type { Worker } from "bullmq";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const redisUrl = process.env.TEST_REDIS_URL;
const COMMENTS = 50;
/** The queue can still hold jobs of another run. */
const MEDIA = `m-${process.pid}-${Date.now()}`;
const state = vi.hoisted(() => ({ port: 0, answered: 0, tries: 0 }));
vi.mock("@/lib/db/client", () => ({
  prisma: {
    automation: {
      findMany: async ({ where }: { where: { OR: { postId?: string }[] } }) => {
        if (where.OR[0].postId === MEDIA) state.answered += 1;
        return [];
      },
    },
    conversion: {
      findUnique: async () => ({
        id: "sale", type: "PURCHASE", amountCents: 4900, currency: "BRL", occurredAt: new Date(), isTest: false,
        firstSource: "DIRECT", lastSource: "DIRECT", contact: null, firstContent: null, lastContent: null,
        funnel: { name: "Shop", outgoingUrl: "https://dead.example/", outgoingSecret: "secret" },
      }),
    },
  },
}));
vi.mock("@/lib/meta/oauth", () => ({ decryptToken: (value: string) => value }));
vi.mock("node:dns/promises", () => ({
  Resolver: class {
    resolve4 = async () => ["52.1.2.3"];
  },
}));
vi.mock("node:https", () => ({
  request: (options: object, answer: () => void) => plainRequest({ ...options, host: "127.0.0.1", port: state.port }, answer),
}));

import type { Funnel } from "@/app/generated/prisma/client";
import { getDMQueue, getRedisConnection } from "@/lib/queue/client";
import { createDMWorker } from "@/lib/queue/dm-worker";
import { announce, createOutgoingWorker } from "@/lib/revenue/outgoing";

let dead: Server;
let workers: Worker[] = [];
beforeAll(async () => {
  if (!redisUrl) return;
  vi.stubEnv("REDIS_URL", redisUrl);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  dead = createServer((socket) => {
    state.tries += 1;
    socket.on("error", () => {});
  });
  await new Promise<void>((ready) => dead.listen(0, "127.0.0.1", ready));
  state.port = (dead.address() as AddressInfo).port;
});
afterAll(async () => {
  await Promise.all(workers.map((worker) => worker.close()));
  if (redisUrl) getRedisConnection().disconnect();
  dead?.close();
  vi.unstubAllEnvs();
}, 30_000);

it.skipIf(!redisUrl)("answers the comments while the other tool does not answer", { timeout: 30_000 }, async () => {
  workers = [createDMWorker(), createOutgoingWorker()];
  for (let sale = 0; sale < 10; sale += 1) await announce({ outgoingUrl: "on" } as Funnel, `sale-${sale}`);
  await vi.waitFor(() => expect(state.tries).toBe(1), 5_000);

  await getDMQueue().addBulk(
    Array.from({ length: COMMENTS }, (_, index) => ({
      name: "process-comment",
      data: { instagramAccountId: "ig", commentId: `c${index}`, commentText: "oi", commenterId: "u", mediaId: MEDIA },
    }))
  );
  await vi.waitFor(() => expect(state.answered).toBe(COMMENTS), { timeout: 4_000, interval: 20 });
  // The first send is still waiting, alone.
  expect(state.tries).toBe(1);
  // It gives up after five seconds, and the next one goes.
  await vi.waitFor(() => expect(state.tries).toBe(2), 7_000);
});
