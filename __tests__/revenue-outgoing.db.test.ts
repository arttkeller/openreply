/** Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts). */
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { dispute, invoicePaid, invoicePaymentPaid, refund } from "./helpers/stripe-notices";
import { createTestDatabase, databaseUrl } from "./helpers/test-database";

type Failed = (job: { data: { conversionId: string }; attemptsMade: number }, error: Error) => void;
const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../app/generated/prisma/client").PrismaClient,
  context: null as { workspaceId: string; role: string } | null,
  queued: [] as string[],
  add: undefined as undefined | (() => Promise<void>),
  queue: { name: "", options: {} as { defaultJobOptions?: object } },
  worker: { name: "", options: {}, failed: undefined as unknown as Failed },
  posts: [] as { address: string; body: string; headers: Record<string, string> }[],
  answer: 200 as number | Error,
}));
vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("@/lib/workspace-access", () => ({
  canManageWorkspace: (role: string) => role !== "MEMBER",
  getCurrentWorkspaceContext: async () => state.context,
}));
vi.mock("@/lib/queue/client", () => ({ getRedisConnection: () => ({}) }));
vi.mock("bullmq", () => ({
  Queue: class {
    constructor(name: string, options: object) {
      state.queue = { name, options };
    }
    async add(_name: string, { conversionId }: { conversionId: string }) {
      await state.add?.();
      state.queued.push(conversionId);
    }
  },
  Worker: class {
    constructor(name: string, _process: unknown, options: object) {
      state.worker = { ...state.worker, name, options };
    }
    on(event: string, listener: Failed) {
      if (event === "failed") state.worker.failed = listener;
    }
  },
}));
vi.mock("@/lib/utils/post-public", () => ({
  postPublic: async (address: string, body: string, headers: Record<string, string>) => {
    state.posts.push({ address, body, headers });
    if (state.answer instanceof Error) throw state.answer;
    return state.answer;
  },
}));

import { encryptToken } from "@/lib/meta/oauth";
import { excludeContact } from "@/lib/revenue/contact-actions";
import { createOutgoingWorker } from "@/lib/revenue/outgoing";
import { sendTest } from "@/lib/revenue/outgoing-actions";
import { sendConversion } from "@/lib/revenue/outgoing-notice";
import { recordSignup } from "@/lib/revenue/signup";
import { recordStripeEvent } from "@/lib/revenue/stripe";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const ADDRESS = "https://hooks.example/catch/secret-path";
const SECRET = "secret-of-the-tool";
const SIGNUP = {
  type: "lead",
  externalId: "usr-1",
  name: "Maria",
  email: "maria@example.com",
  occurredAt: "2026-12-24T18:00:00.000Z",
  first: { source: "instagram", medium: "bio" },
  last: { source: "instagram", medium: "bio" },
};

describe.skipIf(!databaseUrl)("conversions to another tool on a real Postgres", () => {
  let drop: () => Promise<void>;
  const funnel = () => state.db.funnel.findUniqueOrThrow({ where: { id: "funnel" } });
  const signUp = async (change: object = {}) => recordSignup(await funnel(), { ...SIGNUP, ...change });
  const pay = async (...notices: object[]) => {
    for (const notice of notices) await recordStripeEvent(await funnel(), notice);
  };
  /** What the tool gets when the queue runs. */
  async function deliver() {
    state.posts = [];
    for (const id of state.queued.splice(0)) await sendConversion(id);
    return state.posts.map(({ body }) => JSON.parse(body));
  }

  beforeAll(async () => {
    vi.stubEnv("ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
    const database = await createTestDatabase("revenue_outgoing");
    ({ drop } = database);
    state.db = database.db;
    await state.db.user.create({ data: { id: "user" } });
    for (const id of ["workspace", "other"])
      await state.db.workspace.create({ data: { id, name: id, ownerId: "user" } });
  });
  beforeEach(async () => {
    Object.assign(state, { queued: [], posts: [], answer: 200, add: undefined, context: { workspaceId: "workspace", role: "OWNER" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await state.db.operationalEvent.deleteMany();
    await state.db.funnel.deleteMany();
    await state.db.funnel.create({
      data: {
        id: "funnel",
        workspaceId: "workspace",
        name: "Shop",
        siteUrl: "https://shop.example",
        siteSecret: "unused",
        stripeProductIds: ["prod_shop"],
        outgoingUrl: encryptToken(ADDRESS),
        outgoingSecret: encryptToken(SECRET),
      },
    });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await drop();
  });

  it("sends a signup once, signed, with who it is and where they came from", async () => {
    await signUp();
    await signUp();
    expect(state.queued).toHaveLength(1);
    const [notice] = await deliver();
    expect(notice).toEqual({
      id: expect.any(String),
      event: "lead",
      test: false,
      business: "Shop",
      occurredAt: "2026-12-24T18:00:00.000Z",
      amount: 0,
      currency: "BRL",
      contact: { id: "usr-1", name: "Maria", email: "maria@example.com" },
      firstTouch: { source: "instagram", title: expect.any(String), link: null },
      lastTouch: { source: "instagram", title: expect.any(String), link: null },
    });

    const [{ address, body, headers }] = state.posts;
    expect(address).toBe(ADDRESS);
    const [, time, signature] = headers["x-openreply-signature"].match(/^t=(\d+),v1=([a-f0-9]{64})$/)!;
    expect(signature).toBe(createHmac("sha256", SECRET).update(`${time}.${body}`).digest("hex"));
    expect(Math.abs(Date.now() / 1000 - Number(time))).toBeLessThan(5);
    expect((await funnel()).lastSentAt).toBeInstanceOf(Date);
  });

  it("sends a purchase and its refund, in the money people read", async () => {
    await pay(invoicePaid(), invoicePaid(), invoicePaymentPaid(), refund("created", { amount: 1900 }), refund("created", { amount: 1900 }));
    expect(await deliver()).toMatchObject([
      { event: "purchase", amount: 49, currency: "BRL", contact: { id: "usr-1", email: "maria@example.com" } },
      { event: "refund", amount: -19, contact: { id: "usr-1" } },
    ]);
  });

  it("counts the cents of each currency", async () => {
    await pay(invoicePaid({ currency: "jpy", amount: 4900 }));
    expect(await deliver()).toMatchObject([{ amount: 4900, currency: "JPY" }]);
  });

  it("tells again, with the same id, when the money of a refund comes back", async () => {
    await pay(invoicePaid(), invoicePaymentPaid(), refund("created"));
    const [, taken] = await deliver();
    expect(taken).toMatchObject({ event: "refund", amount: -49 });
    await pay(refund("failed", { status: "failed" }), refund("failed", { status: "failed" }));
    expect(await deliver()).toMatchObject([{ id: taken.id, event: "refund", amount: 0 }]);
  });

  it("tells again when a dispute is won", async () => {
    await pay(invoicePaid(), invoicePaymentPaid(), dispute("funds_withdrawn"));
    await deliver();
    await pay(dispute("funds_reinstated", { status: "won", moved: [-4900, 4900] }));
    expect(await deliver()).toMatchObject([{ event: "dispute", amount: 0 }]);
  });

  it("does not send an invoice of nothing, a refund that never happened nor a test", async () => {
    await pay(invoicePaid({ amount: 0 }), invoicePaymentPaid(), refund("failed", { status: "failed" }));
    expect(state.queued).toEqual([]);
    await pay(invoicePaid({ id: "in_2", subscription: "sub_2", metadata: { userId: "usr-2" } }, { livemode: false }));
    expect(await deliver()).toEqual([]);
    expect((await funnel()).lastSentAt).toBeNull();
  });

  it("does not take a person who left to the other tool", async () => {
    await signUp();
    await pay(invoicePaid());
    await excludeContact("funnel", "usr-1");
    const sent = await deliver();
    expect(sent).toMatchObject([{ event: "purchase", contact: null }]);
    expect(JSON.stringify(sent)).not.toMatch(/usr-1|maria/i);
  });

  it("queues nothing without an address, and sends nothing when it is taken out", async () => {
    await signUp();
    await state.db.funnel.update({ where: { id: "funnel" }, data: { outgoingUrl: null, outgoingSecret: null } });
    await signUp({ externalId: "usr-2" });
    expect(state.queued).toHaveLength(1);
    expect(await deliver()).toEqual([]);
    await expect(sendConversion("gone")).resolves.toBeUndefined();
  });

  it("keeps the signup, and does not hold the site, when the queue is down", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    state.add = () => new Promise(() => {});
    const done = signUp();
    await vi.waitFor(async () => expect(await state.db.conversion.count()).toBe(1));
    await vi.advanceTimersByTimeAsync(2_000);
    await done;
    vi.useRealTimers();

    state.add = () => Promise.reject(new Error("Redis is down"));
    await signUp({ externalId: "usr-2" });
    expect(await state.db.conversion.count()).toBe(2);
  });

  it.each([404, 302, 500])("tries again when the tool answers %s", async (status) => {
    await signUp();
    state.answer = status;
    await expect(sendConversion(state.queued[0])).rejects.toThrow(String(status));
    expect((await funnel()).lastSentAt).toBeNull();
  });

  it("has a queue of its own, with one send at a time and five tries", () => {
    createOutgoingWorker();
    expect(state.worker).toMatchObject({ name: "outgoing-conversions", options: { concurrency: 1 } });
    expect(state.queue).toMatchObject({ name: state.worker.name, options: { defaultJobOptions: { attempts: 5 } } });
  });

  it("shows in Diagnostics only what the last try did not deliver, without the person or the address", async () => {
    await signUp();
    createOutgoingWorker();
    const data = { conversionId: state.queued[0] };
    const problems = () => state.db.operationalEvent.findMany();
    state.worker.failed({ data, attemptsMade: 4 }, new Error("The tool answered 500."));
    state.worker.failed({ data, attemptsMade: 5 }, new Error("The tool answered 500."));
    await vi.waitFor(async () => expect(await problems()).toHaveLength(1));
    const [problem] = await problems();
    expect(problem).toMatchObject({ workspaceId: "workspace", level: "ERROR", payload: { funnelId: "funnel", id: data.conversionId } });
    expect(JSON.stringify([problem, vi.mocked(console.error).mock.calls])).not.toMatch(/maria|usr-1|secret/i);
  });

  it("sends a test in the same shape, and tells what the tool answered", async () => {
    await pay(invoicePaid());
    const [real] = await deliver();
    expect(await sendTest("funnel")).toBe(200);
    const test = JSON.parse(state.posts[1].body);
    expect(test).toMatchObject({ test: true, contact: { email: "test@example.com" } });
    expect(Object.keys(test)).toEqual(Object.keys(real));
    expect(state.posts[1].headers["x-openreply-signature"]).toMatch(/^t=\d+,v1=/);

    state.answer = 404;
    expect(await sendTest("funnel")).toBe(404);
    state.answer = new Error("Timed out");
    expect(await sendTest("funnel")).toBeNull();
  });

  it("lets only who manages this workspace send a test", async () => {
    state.context = { workspaceId: "workspace", role: "MEMBER" };
    await expect(sendTest("funnel")).rejects.toThrow();
    state.context = { workspaceId: "other", role: "OWNER" };
    await expect(sendTest("funnel")).rejects.toThrow();
    expect(state.posts).toEqual([]);
  });
});
