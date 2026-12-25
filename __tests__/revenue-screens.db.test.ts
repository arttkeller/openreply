/** Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts). */
import { createElement, type ReactNode } from "react";
import { prerenderToNodeStream } from "react-dom/static";
import { text } from "node:stream/consumers";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../app/generated/prisma/client";
import { createTestDatabase, databaseUrl } from "./helpers/test-database";

type Context = { workspaceId: string; role: "OWNER" | "ADMIN" | "MEMBER" | "VIEWER" };
const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../app/generated/prisma/client").PrismaClient,
  context: null as null | Context,
  pathname: "/revenue",
}));
vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("@/lib/workspace-actions", () => ({ openWorkspace: vi.fn() }));
vi.mock("@/lib/workspace-access", () => ({
  getCurrentWorkspaceContext: async () => state.context,
  canManageWorkspace: (role: string) => ["OWNER", "ADMIN"].includes(role),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => {
  const stop = (reason: string) => {
    throw new Error(reason);
  };
  return {
    redirect: (path: string) => stop(`redirect ${path}`),
    notFound: () => stop("not found"),
    usePathname: () => state.pathname,
    useRouter: () => ({ push: vi.fn() }),
    useSearchParams: () => new URLSearchParams("touch=first"),
  };
});

import RevenuePage from "@/app/(dashboard)/revenue/page";
import ContentPage from "@/app/(dashboard)/revenue/content/page";
import SourcesPage from "@/app/(dashboard)/revenue/sources/page";
import TrafficPage from "@/app/(dashboard)/revenue/traffic/page";
import ContactsPage from "@/app/(dashboard)/revenue/contacts/page";
import ContactPage from "@/app/(dashboard)/revenue/contacts/[id]/page";
import FunnelPage from "@/app/(dashboard)/revenue/funnel/page";
import LinksPage from "@/app/(dashboard)/revenue/links/page";
import Sidebar, { isOpenToReaders, type SidebarProps } from "@/components/sidebar";
import TopBar from "@/components/top-bar";
import { readFunnelMap } from "@/lib/revenue/funnel-map";
import { saveFunnelMap } from "@/lib/revenue/funnel-map-actions";
import PublicPanelPage from "@/app/reports/revenue/[token]/page";
import { setPublicPanel } from "@/lib/revenue/public-panel-actions";

const PERIOD = { from: "2026-12-01", to: "2026-12-24" };
const NOON = "2026-12-20T15:00:00Z";

/** What a person reads on the screen, without the tags. */
async function read(screen: ReactNode) {
  const { prelude } = await prerenderToNodeStream(createElement("main", null, screen));
  return (await text(prelude)).replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
}
const open = async (page: typeof RevenuePage, query: Record<string, string> = {}) =>
  read(await page({ searchParams: Promise.resolve({ ...PERIOD, ...query }) }));
const openContact = async (id: string) =>
  read(await ContactPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({ days: "30" }) }));

describe.skipIf(!databaseUrl)("revenue screens on a real Postgres", () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    const database = await createTestDatabase("screens");
    state.db = database.db;
    drop = database.drop;
    await state.db.user.create({ data: { id: "user", email: "owner@example.com" } });
    for (const id of ["workspace", "empty"])
      await state.db.workspace.create({ data: { id, name: id, ownerId: "user" } });
    await state.db.funnel.create({
      data: { id: "shop", workspaceId: "workspace", name: "Shop", currency: "USD", siteUrl: "https://shop.example", siteSecret: "x" },
    });
    // Views and revenue in cents of each post: the first is a gem, the last is idle.
    const posts = [[100, 9000], [1000, 1000], [1000, 500], [1000, 0], [20000, 0]];
    await state.db.content.createMany({
      data: posts.map((_, index) => ({
        id: `post${index}`, funnelId: "shop", source: "INSTAGRAM" as const, channel: "dm", key: `ig-${index}`,
        title: `Post ${index}`, publishedAt: new Date("2026-12-10T12:00:00Z"),
      })),
    });
    await state.db.contentMetric.createMany({
      data: posts.map(([views], index) => ({ contentId: `post${index}`, date: new Date("2026-12-20"), views, comments: 3 })),
    });
    for (const [index, [, amountCents]] of posts.slice(0, 3).entries()) {
      const id = `buyer${index}`;
      const origin = {
        firstSource: "INSTAGRAM" as const, firstContentId: `post${index}`,
        lastSource: "INSTAGRAM" as const, lastContentId: `post${index}`,
      };
      await state.db.contact.create({
        data: { id, funnelId: "shop", externalId: id, name: `Buyer ${index}`, email: `${id}@example.com`, firstTouchAt: "2026-12-18T15:00:00Z", ...origin },
      });
      const sale = { funnelId: "shop", contactId: id, currency: "USD", occurredAt: NOON, ...origin };
      await state.db.conversion.createMany({
        data: [
          { ...sale, type: "LEAD", provider: "site", externalId: id },
          { ...sale, type: "PURCHASE", provider: "stripe", externalId: id, amountCents },
        ] satisfies Prisma.ConversionCreateManyInput[],
      });
    }
  });
  afterAll(() => drop?.());
  beforeEach(() => {
    state.context = { workspaceId: "workspace", role: "OWNER" };
  });

  it("points at what made money, the gem and the views without money", async () => {
    const screen = await open(RevenuePage);
    expect(screen).toContain("Net revenue|$105.00|");
    expect(screen).toContain("Days until buying (median)|2|");
    expect(screen).toContain("1 content brings 80% of the revenue that has a content.|Post 0|$90.00|");
    expect(screen).toContain("Hidden gem|Post 0|$900.00 for every 1,000 views.");
    expect(screen).toContain("Views without money|Post 4|86.6% of the views and $0.00 of revenue.");
  });

  it("says there is not enough data instead of guessing", async () => {
    const screen = await open(RevenuePage, { from: "2026-12-21" });
    expect(screen).toContain("There is not enough data to point at a content yet.");
    expect(screen).toContain("No content brought revenue in this period.");
  });

  it("shows a dash, not a zero, for what nobody measured", async () => {
    const screen = await open(ContentPage);
    expect(screen).toContain("Clicks|—|Directs sent|—|");
    expect(screen).toContain("Post 0|Top earner|Hidden gem|Instagram · Direct message|$90.00|85.7%|$900.00|100|3|");
  });

  it("opens a source with its steps, its places and its contents", async () => {
    expect(await open(SourcesPage)).not.toContain("Where on Instagram");
    const screen = await open(SourcesPage, { source: "INSTAGRAM" });
    expect(screen).toContain("Instagram|$105.00|100% of the total|");
    expect(screen).toContain("Where on Instagram|Direct message|$105.00|");
    expect(screen).toContain("Signups|3|0.01%|");
    expect(screen).toContain("Customers|3|100%|");
    expect(screen).toContain("Post 2|");
  });

  describe("Meta ads", () => {
    const ads = { source: "META_ADS" };
    beforeAll(async () => {
      await state.db.content.createMany({
        data: ["ad-relogio", "ad-caro"].map((key) => ({ id: key, funnelId: "shop", source: "META_ADS" as const, key, title: key })),
      });
      const origin = { firstSource: "META_ADS" as const, firstContentId: "ad-relogio", lastSource: "META_ADS" as const, lastContentId: "ad-relogio" };
      const sale = { funnelId: "shop", currency: "USD", occurredAt: NOON, ...origin };
      await state.db.conversion.createMany({
        data: [
          ...["ana", "bia"].map((externalId) => ({ ...sale, type: "LEAD" as const, provider: "site", externalId })),
          { ...sale, type: "PURCHASE", provider: "stripe", externalId: "ana", amountCents: 4700 },
        ],
      });
    });
    afterAll(async () => {
      await state.db.conversion.deleteMany({ where: { firstSource: "META_ADS" } });
      await state.db.content.deleteMany({ where: { source: "META_ADS" } });
    });

    it("shows the revenue of each ad, and leaves the spend blank, before the access", async () => {
      const screen = await open(ContentPage, ads);
      expect(screen).toContain("ad-relogio|Top earner|$47.00|");
      expect(screen).toContain("|Spend|—|Cost per signup|—|Cost per customer|—|Return|—|");
      expect(screen).toContain("The spend of the ads is not connected yet.");
      expect(screen).not.toContain("Post 0|Top earner");
      expect(await open(SourcesPage, ads)).toContain("The spend of the ads is not connected yet.");
      // Only who asks for the ads reads about them.
      expect(await open(ContentPage)).not.toContain("not connected yet");
    });

    it("tells what each ad cost and gave back, and the totals on the card of the source", async () => {
      const spent = { funnelId: "shop", date: new Date("2026-12-20"), impressions: 4000, clicks: 9 };
      await state.db.adMetric.createMany({
        data: [
          { ...spent, adId: "1", contentId: "ad-relogio", spendCents: 2000 },
          { ...spent, adId: "2", contentId: "ad-caro", spendCents: 3000 },
        ],
      });
      await state.db.funnel.update({ where: { id: "shop" }, data: { adsToken: "x", lastAdsReadAt: new Date("2026-12-24T05:00:00Z") } });
      const content = await open(ContentPage, ads);
      expect(content).toContain("|Spend|$50.00|Cost per signup|$25.00|Cost per customer|$50.00|Return|0.94x|");
      expect(content).toMatch(/ad-relogio\|Top earner\|(?:Hidden gem\|)?\$47\.00\|[^|]+\|\$20\.00\|\$10\.00\|\$20\.00\|2\.35x\|/);
      expect(content).toMatch(/ad-caro\|\$0\.00\|0%\|\$30\.00\|—\|—\|0x\|/);
      expect(content).toContain("The spend goes up to Dec 23.");
      expect(content).not.toContain("Views count only");
      const card = await open(SourcesPage, ads);
      expect(card).toContain("Spend|$50.00|Cost per signup|$25.00|Cost per customer|$50.00|Return|0.94x|");
      expect(card).toContain("Impressions|8,000|");
      // The other sources have no spend to show.
      expect(await open(SourcesPage, { source: "INSTAGRAM" })).not.toContain("Cost per signup");
    });
  });

  it("filters the contents by source, with the totals of it", async () => {
    const screen = await open(ContentPage, { source: "INSTAGRAM" });
    expect(screen).toContain("|All|Instagram|");
    expect(screen).toContain("Post 0|");
    // A source without contents opens everything.
    expect(await open(ContentPage, { source: "YOUTUBE" })).toContain("Post 0|");
  });

  it("compares one day with the day before", async () => {
    const day = { from: "2026-12-20", to: "2026-12-20" };
    const sale = { funnelId: "shop", type: "RENEWAL" as const, provider: "stripe", currency: "USD", firstSource: "INSTAGRAM" as const, lastSource: "INSTAGRAM" as const };
    await state.db.conversion.create({ data: { ...sale, externalId: "before", amountCents: 5000, occurredAt: "2026-12-19T15:00:00Z" } });
    try {
      expect(await open(SourcesPage, day)).toContain("+110% against the day before");
    } finally {
      await state.db.conversion.deleteMany({ where: { externalId: "before" } });
    }
  });

  describe("traffic", () => {
    const arrive = (data: object) =>
      state.db.visit.createMany({ data: [{ funnelId: "shop", date: new Date("2026-12-20"), path: "/", source: "DIRECT" as const, ...data }] });
    afterEach(() => state.db.visit.deleteMany());

    it("says where the script is while nobody was counted", async () => {
      const screen = await open(TrafficPage);
      expect(screen).toContain("Nobody counted the arrivals of this period.");
      expect(screen).toContain("Settings");
      expect(screen).not.toContain("% of total");
    });

    it("splits the arrivals by source, content, page and site", async () => {
      await arrive({ source: "INSTAGRAM", contentId: "post0", path: "/planos", referrerHost: "l.instagram.com" });
      await arrive({ source: "INSTAGRAM", contentId: "post0" });
      await arrive({ referrerHost: "www.google.com" });
      await arrive({});
      const screen = await open(TrafficPage);
      expect(screen).toContain("|Arrivals|4|Arrivals with a known origin|50%|");
      expect(screen).toContain("Source|Arrivals|% of total|Direct visit|2|50%|Instagram|2|50%|");
      expect(screen).toContain("Content|Arrivals|% of total|No origin|2|50%|Post 0|2|50%|");
      expect(screen).toContain("Page|Arrivals|% of total|/|3|75%|/planos|1|25%|");
      expect(screen).toContain("Site it came from|Arrivals|% of total|Not informed|2|50%|l.instagram.com|1|25%|www.google.com|1|25%|");
      // It changes nothing here.
      expect(screen).not.toContain("Last touch");
    });

    it("says since when it counts, if the period began before", async () => {
      await arrive({});
      const since = "The arrivals on the site are counted since Dec 20.";
      for (const page of [TrafficPage, SourcesPage, ContentPage]) {
        expect(await open(page)).toContain(since);
        expect(await open(page, { from: "2026-12-20" })).not.toContain(since);
      }
    });

    it("fills the clicks of the other screens", async () => {
      await arrive({});
      await arrive({});
      expect(await open(SourcesPage)).toMatch(/Direct visit\|\$0\.00\|.*Clicks\|2\|—\|Signups\|0\|0%\|/);
      expect(await open(ContentPage)).not.toContain("No origin|—");
    });
  });

  describe("public panel", () => {
    const tokenOf = async () =>
      (await state.db.funnel.findUniqueOrThrow({ where: { id: "shop" } })).publicToken;
    const openPanel = async (token: string) =>
      read(await PublicPanelPage({ params: Promise.resolve({ token }), searchParams: Promise.resolve(PERIOD) }));
    afterEach(() => state.db.funnel.update({ where: { id: "shop" }, data: { publicToken: null } }));

    it("shows the sums to who has the link, and nothing about a post or a person", async () => {
      await setPublicPanel("shop", true);
      const token = (await tokenOf())!;
      expect(token.length).toBeGreaterThanOrEqual(24);
      state.context = null;
      const screen = await openPanel(token);
      expect(screen).toContain("Shop");
      expect(screen).toContain("Net revenue|$105.00|Customers|3|Signups|3|");
      expect(screen).not.toMatch(/Post \d|Buyer|example\.com|Last touch|Contacts/);
    });

    it("closes the link for good when the owner turns it off", async () => {
      await setPublicPanel("shop", true);
      const old = (await tokenOf())!;
      await setPublicPanel("shop", false);
      await expect(openPanel(old)).rejects.toThrow("not found");
      await setPublicPanel("shop", true);
      expect(await tokenOf()).not.toBe(old);
      await expect(openPanel(old)).rejects.toThrow("not found");
    });

    it("keeps the link that was already sent when another tab turns it on again", async () => {
      await setPublicPanel("shop", true);
      const sent = await tokenOf();
      await setPublicPanel("shop", true);
      expect(await tokenOf()).toBe(sent);
    });

    it("is only for the owner of that workspace to turn on", async () => {
      expect(await open(RevenuePage)).toContain("Public panel");
      for (const role of ["ADMIN", "MEMBER", "VIEWER"] as const) {
        state.context = { workspaceId: "workspace", role };
        expect(await open(RevenuePage)).not.toContain("Public panel");
        await expect(setPublicPanel("shop", true)).rejects.toThrow("Only the owner");
      }
      state.context = { workspaceId: "empty", role: "OWNER" };
      await setPublicPanel("shop", true);
      expect(await tokenOf()).toBeNull();
    });
  });

  it("says nothing of meetings, which no service sends", async () => {
    const pages = [RevenuePage, ContentPage, SourcesPage, ContactsPage, FunnelPage];
    for (const screen of await Promise.all(pages.map((page) => open(page)))) expect(screen).not.toMatch(/meeting|calendar/i);
  });

  it("shows the sums to who only reads, but not the contacts nor what changes something", async () => {
    state.context = { workspaceId: "workspace", role: "VIEWER" };
    expect(await open(RevenuePage)).toContain("Net revenue|$105.00|");
    expect(await open(ContactsPage)).not.toContain("Buyer");
    expect(await openContact("buyer0")).not.toContain("Buyer");
  });

  describe("funnel map", () => {
    const steps = ["SITE", "SIGNUP", "PAYMENT"];
    const map = { funnelId: "shop", steps, hiddenSteps: [] as string[] };
    const arrive = (count: number, data: object) =>
      state.db.visit.createMany({
        data: Array.from({ length: count }, () => ({ funnelId: "shop", date: new Date("2026-12-20"), path: "/", source: "DIRECT" as const, ...data })),
      });
    afterEach(async () => {
      await state.db.visit.deleteMany();
      await state.db.funnel.update({ where: { id: "shop" }, data: { steps, hiddenSteps: [] } });
    });

    it("draws the channels and the steps with the rate from one to the next", async () => {
      await arrive(10, { source: "INSTAGRAM", contentId: "post0" });
      await arrive(2, {});
      const screen = await open(FunnelPage);
      expect(screen).toContain("Instagram|Views|23.1K|Arrivals|10 · 0.04%|Direct visit|Arrivals|2|");
      expect(screen).toContain("Site|12|Arrivals|25%| Of the step before|Form|3|Signups|100%| Of the step before|Payment|3|Customers|$105.00|");
      // It would change nothing here.
      expect(screen).not.toContain("Last touch");
    });

    it("shows a dash for what nobody counted and for more than 100%", async () => {
      const screen = await open(FunnelPage);
      expect(screen).toContain("Instagram|Views|23.1K|Arrivals|—|");
      expect(screen).toContain("Site|—|Arrivals|—| Of the step before|Form|3|");
      await arrive(1, {});
      expect(await open(FunnelPage)).toContain("Site|1|Arrivals|—| Of the step before|Form|3|");
    });

    it("draws the steps in the chosen order, without what was turned off", async () => {
      await arrive(10, { source: "INSTAGRAM", contentId: "post0" });
      await arrive(2, {});
      await saveFunnelMap({ ...map, steps: ["PAYMENT", "SITE", "SIGNUP"], hiddenSteps: ["DIRECT"] });
      const screen = await open(FunnelPage);
      expect(screen).toContain("Instagram|Views|23.1K|Customers|3 · 0.01%|Payment|3|Customers|$105.00|—| Of the step before|Site|12|Arrivals|25%| Of the step before|Form|3|Signups|");
      expect(screen).not.toContain("Direct visit|Arrivals|");
      expect(screen).toContain("The steps add up every channel, also the ones you turned off.");
      expect(screen).toContain("Last touch");
    });

    it("leaves out the meetings that a business saved before, and still lets it save", async () => {
      await state.db.funnel.update({
        where: { id: "shop" },
        data: { steps: ["MEETING", "PAYMENT", "SITE", "SIGNUP"], hiddenSteps: ["MEETING", "DIRECT"] },
      });
      const saved = await readFunnelMap({ funnelId: "shop", currency: "USD", accountId: null, ...PERIOD, touch: "last" });
      const again = { steps: saved.steps.map(({ key }) => key), hiddenSteps: saved.hiddenSteps };
      expect(again).toEqual({ steps: ["PAYMENT", "SITE", "SIGNUP"], hiddenSteps: ["DIRECT"] });
      await saveFunnelMap({ funnelId: "shop", ...again });
      expect(await state.db.funnel.findUniqueOrThrow({ where: { id: "shop" } })).toMatchObject(again);
    });

    it("shows of an ad only what an ad has", async () => {
      await state.db.content.create({ data: { id: "ad", funnelId: "shop", source: "META_ADS", key: "ad-1", title: "ad-1", externalIds: ["9"] } });
      try {
        await arrive(1, { source: "META_ADS", contentId: "ad" });
        expect(await open(FunnelPage)).toContain("Meta ads|Impressions|—|Arrivals|1|");
      } finally {
        await state.db.content.delete({ where: { id: "ad" } });
      }
    });

    it("does not let the first touch of another screen change what it cannot change back", async () => {
      const sale = { funnelId: "shop", type: "RENEWAL" as const, provider: "stripe", externalId: "video", currency: "USD", occurredAt: NOON };
      await state.db.conversion.create({ data: { ...sale, firstSource: "YOUTUBE", lastSource: "INSTAGRAM" } });
      try {
        expect(await open(FunnelPage, { touch: "first" })).not.toContain("YouTube");
        await saveFunnelMap({ ...map, hiddenSteps: ["SITE"] });
        expect(await open(FunnelPage, { touch: "first" })).toContain("YouTube|Views|—|Signups|0|");
      } finally {
        await state.db.conversion.deleteMany({ where: { externalId: "video" } });
      }
    });

    it("does not say the period has no channel when they are off", async () => {
      await saveFunnelMap({ ...map, hiddenSteps: ["INSTAGRAM"] });
      expect(await open(FunnelPage)).toContain("No channel to show in this period.");
    });

    it("draws only the channels when every step is off", async () => {
      await saveFunnelMap({ ...map, hiddenSteps: steps });
      const screen = await open(FunnelPage);
      expect(screen).toContain("Instagram|Views|23.1K|");
      expect(screen).not.toContain("|Signups|");
    });

    it("names each button after what it changes", async () => {
      const { prelude } = await prerenderToNodeStream(await FunnelPage({ searchParams: Promise.resolve(PERIOD) }));
      const html = await text(prelude);
      for (const name of ["Move up: Form", "Move down: Form", "Turn off: Form", "Turn off: Instagram"])
        expect(html).toContain(`aria-label="${name}"`);
    });

    it("lets only who manages the business change it", async () => {
      const change = { ...map, hiddenSteps: ["SIGNUP"] };
      state.context = { workspaceId: "workspace", role: "MEMBER" };
      await expect(saveFunnelMap(change)).rejects.toThrow();
      const screen = await open(FunnelPage);
      expect(screen).toContain("|Payment|3|");
      expect(screen).not.toContain("Turn off");
      state.context = { workspaceId: "empty", role: "OWNER" };
      await expect(saveFunnelMap(change)).rejects.toThrow();
      state.context = { workspaceId: "workspace", role: "ADMIN" };
      for (const wrong of [{ steps: ["SITE"] }, { steps: ["SITE", "SITE", "SITE"] }, { hiddenSteps: ["TIKTOK"] }])
        await expect(saveFunnelMap({ ...map, ...wrong })).rejects.toThrow();
      expect(await state.db.funnel.findUniqueOrThrow({ where: { id: "shop" } })).toMatchObject({ steps, hiddenSteps: [] });
    });
  });

  describe("links", () => {
    const linkUrl = "https://shop.example/?utm_source=instagram&utm_medium=bio&utm_content=bio-natal-1a2b3c";
    const add = (data: object) =>
      state.db.content.create({ data: { id: "link", funnelId: "shop", source: "INSTAGRAM", channel: "bio", key: "bio-natal-1a2b3c", title: "Natal", linkUrl, ...data } });
    afterEach(() => state.db.content.deleteMany({ where: { id: "link" } }));

    it("says what a link is for while there is none", async () => {
      const screen = await open(LinksPage);
      expect(screen).toContain("No link yet. Create one for each place");
      expect(screen).toContain("Create link");
      // A post is a content too, but nobody copies it here.
      expect(screen).not.toContain("Post 0");
    });

    it("gives each link to copy, with its place", async () => {
      await add({});
      const screen = await open(LinksPage);
      expect(screen).toContain(`Natal|Instagram · Bio|${linkUrl.replaceAll("&", "&amp;")}|Copy|`);
      expect(screen).not.toContain("No link yet.");
    });

    it("names each copy button after its link", async () => {
      await add({});
      const { prelude } = await prerenderToNodeStream(await LinksPage({ searchParams: Promise.resolve({}) }));
      expect(await text(prelude)).toContain('aria-label="Copy: Natal"');
    });

    it("shows a member the links, not how to create one", async () => {
      state.context = { workspaceId: "workspace", role: "MEMBER" };
      const empty = await open(LinksPage);
      expect(empty).toContain("No link yet.");
      expect(empty).not.toContain("Create");
      await add({});
      const screen = await open(LinksPage);
      expect(screen).toContain("Natal|");
      expect(screen).not.toContain("Create link");
    });
  });

  it("tells one contact from the first visit to the payment", async () => {
    expect(await open(ContactsPage)).toContain("Buyer 0|buyer0@example.com|—|Instagram|");
    const screen = await openContact("buyer0");
    expect(screen).toContain("Buyer 0|buyer0@example.com|");
    expect(screen).toMatch(/First touch\|Instagram · Post 0\|.*Signed up\|.*Bought\|\$90\.00\|/);
  });

  it("keeps the contacts from a member and from another workspace", async () => {
    state.context = { workspaceId: "workspace", role: "MEMBER" };
    for (const screen of [await open(ContactsPage), await openContact("buyer0")]) {
      expect(screen).toContain("Only");
      expect(screen).not.toContain("Buyer");
      expect(screen).not.toContain("@example.com");
    }
    expect(await open(ContentPage)).toContain("Post 0");

    state.context = { workspaceId: "empty", role: "OWNER" };
    await expect(openContact("buyer0")).rejects.toThrow("not found");
    for (const page of [RevenuePage, ContentPage, SourcesPage, TrafficPage, FunnelPage, ContactsPage])
      expect(await open(page, { funnel: "shop" })).not.toContain("Post 0");
  });

  it("asks a visitor to log in", async () => {
    state.context = null;
    for (const page of [RevenuePage, ContentPage, SourcesPage, TrafficPage, FunnelPage, ContactsPage])
      await expect(open(page)).rejects.toThrow("redirect /login");
    await expect(openContact("buyer0")).rejects.toThrow("redirect /login");
  });
});

describe("the way to the revenue screens", () => {
  const shop = { id: "workspace", name: "Shop" };
  const sidebar = (props: Partial<SidebarProps> = {}) =>
    prerenderToNodeStream(
      createElement(Sidebar, { isOpen: true, onClose: vi.fn(), workspaceId: shop.id, workspaces: [shop], isReader: false, ...props })
    ).then(({ prelude }) => text(prelude));

  it("offers to who only reads only the screens with sums", async () => {
    const links = [...(await sidebar({ isReader: true })).matchAll(/href="(\/[^"?]*)/g)].map(([, href]) => href);
    expect([...new Set(links)]).toEqual([
      "/dashboard", "/overview", "/revenue", "/revenue/content", "/revenue/sources", "/revenue/traffic", "/revenue/funnel", "/revenue/links",
    ]);
    expect(isOpenToReaders("/revenue/contacts/buyer0")).toBe(false);
    expect(isOpenToReaders("/overviews")).toBe(false);
  });

  it("offers the change of workspace only to who has another one", async () => {
    expect(await sidebar()).not.toContain("<option value=\"workspace\"");
    expect(await sidebar({ workspaces: [shop, { id: "own", name: "Own" }] })).toContain('<option value="own">Own</option>');
  });

  it("takes the period along between the revenue screens, and only there", async () => {
    state.pathname = "/revenue/content";
    expect(await sidebar()).toContain('href="/revenue/sources?touch=first"');
    state.pathname = "/inbox";
    expect(await sidebar()).toContain('href="/revenue/sources"');
  });

  it("names the open screen", async () => {
    for (const [pathname, title] of [
      ["/revenue/sources", "Revenue by source"], ["/revenue/traffic", "Traffic"], ["/revenue/funnel", "|Funnel|"], ["/revenue/contacts/buyer0", "|Contact|"], ["/revenue/links", "|Links|"],
      ["/campaigns/1", "Campaign details"], ["/campaigns/1/edit", "Edit campaign"], ["/unknown", "Dashboard"],
    ]) {
      state.pathname = pathname;
      const bar = createElement(TopBar, { onMenuClick: vi.fn(), instagramUsername: "shop", instagramAccountCount: 1 });
      expect(await read(bar)).toContain(title);
    }
  });
});
