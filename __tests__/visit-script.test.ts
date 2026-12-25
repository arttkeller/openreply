import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";

const SITE = "https://shop.example";
const code = readFileSync(path.join(__dirname, "..", "public", "visit.js"), "utf8").replace(/\r\n/g, "\n");

type Page = { opened?: string; now?: string; referrer?: string; type?: string };
type Visits = { allow: () => boolean | undefined; deny: () => void };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const currentScript = { src: "https://open.example/visit.js", dataset: { funnel: "shop" } };

/** Runs the script the way a page of the site would. Nothing else exists there,
 * so reading the storage would throw, and so does a cookie before its time. */
function run({ opened = "/", now = opened, referrer = "", type = "navigate" }: Page = {}, change: object = {}) {
  const fetch = vi.fn((...request: [URL, RequestInit]) => Promise.resolve(request));
  const window = {} as { openreplyVisits: Visits };
  runInNewContext(code, {
    URL,
    JSON,
    fetch,
    window,
    crypto: { randomUUID },
    location: new URL(now, SITE),
    document: {
      referrer,
      currentScript,
      get cookie() {
        throw new Error("Nobody allowed this");
      },
    },
    performance: { getEntriesByType: () => [{ name: new URL(opened, SITE).href, type }] },
    ...change,
  });
  return {
    visits: window.openreplyVisits,
    requests: () =>
      fetch.mock.calls.map(([url, options]) => ({ url: String(url), options, body: JSON.parse(String(options.body)) })),
  };
}

/** The arrival it told, without the id that tells one arrival from another. */
function open(...page: Parameters<typeof run>) {
  const [request] = run(...page).requests();
  if (!request) return undefined;
  const { id, ...body } = request.body;
  return { ...request, id, body };
}

/** A page with a cookie jar like the one of the browser. */
function withCookies(cookies = "", change: object = {}) {
  const jar = new Map(cookies.split("; ").filter(Boolean).map((pair) => pair.split("=") as [string, string]));
  const written: string[] = [];
  const document = {
    referrer: "",
    currentScript,
    get cookie() {
      return [...jar].map((pair) => pair.join("=")).join("; ");
    },
    set cookie(line: string) {
      written.push(line);
      const [name, value] = line.split(";")[0].split("=");
      if (/max-age=0/.test(line)) jar.delete(name);
      else jar.set(name, value);
    },
    ...change,
  };
  return { document, jar, written };
}

describe("the script a site installs", () => {
  it("tells the page, the campaign and the site the person came from", () => {
    const visit = open({
      opened: "/planos?utm_source=instagram&utm_medium=bio&utm_content=summer#top",
      referrer: "https://l.instagram.com/?u=secret",
    });
    expect(visit?.id).toMatch(UUID);
    expect(visit?.url).toBe("https://open.example/api/revenue/visits/shop");
    expect(visit?.body).toEqual({
      path: "/planos",
      source: "instagram",
      medium: "bio",
      content: "summer",
      referrer: "l.instagram.com",
    });
  });

  it("sends no cookie, and nothing else of the address", () => {
    const visit = open({ opened: "/reset-password?token=abc&fbclid=1#t=abc" });
    expect(visit?.options).toMatchObject({
      method: "POST", mode: "no-cors", credentials: "omit", keepalive: true,
      // With the policy of some sites, the iPhone would not say which site this is.
      referrerPolicy: "origin",
    });
    expect(visit?.body).toEqual({ path: "/reset-password" });
  });

  it("counts the page that was opened, not the one the site already moved to", () => {
    expect(open({ opened: "/?utm_source=x", now: "/app" })?.body).toEqual({ path: "/", source: "x" });
  });

  it("does not count who was already on the site", () => {
    expect(open({ type: "reload" })).toBeUndefined();
    expect(open({ type: "back_forward" })).toBeUndefined();
    expect(open({ opened: "/planos?utm_source=x", referrer: `${SITE}/` })).toBeUndefined();
  });

  it("waits for the person when the browser opens the page ahead of time", () => {
    const fetch = vi.fn(() => Promise.resolve());
    const addEventListener = vi.fn();
    const page = { referrer: "", currentScript: currentScript as object | null, prerendering: true, addEventListener };
    open({}, { fetch, document: page });
    expect(fetch).not.toHaveBeenCalled();
    page.currentScript = null;
    const [name, send, options] = addEventListener.mock.calls[0];
    expect([name, options.once]).toEqual(["prerenderingchange", true]);
    send();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("works on a browser that does not tell how the page was opened", () => {
    expect(open({ now: "/planos" }, { performance: { getEntriesByType: () => [] } })?.body).toEqual({ path: "/planos" });
  });

  it("never breaks the page", async () => {
    const refused = vi.fn(() => Promise.reject(new Error("offline")));
    expect(() => open({}, { fetch: refused })).not.toThrow();
    expect(refused).toHaveBeenCalled();
    for (const change of [{ performance: undefined }, { fetch: undefined }, { document: { referrer: "::", currentScript: null } }])
      expect(() => open({}, change)).not.toThrow();
  });

  describe("for who accepted being recognized", () => {
    const CODE = "11111111-2222-4333-8444-555555555555";

    it("ties the arrival already told to a code kept for 12 months", () => {
      const { document, jar, written } = withCookies("session=abc");
      const { visits, requests } = run({ opened: "/?utm_source=x" }, { document });
      expect(written).toEqual([]);
      expect(visits.allow()).toBe(true);
      const [first, second] = requests();
      const visitor = jar.get("openreply_visitor");
      expect(visitor).toMatch(UUID);
      expect(written).toEqual([`openreply_visitor=${visitor}; max-age=31536000; path=/; samesite=lax; secure`]);
      // The same id: one arrival, not two.
      expect(second.body).toEqual({ ...first.body, visitor, ago: 0 });
      expect(visits.allow()).toBe(false);
      expect(requests()).toHaveLength(2);
    });

    it("keeps the code of the last time, and its term", () => {
      const { document, written } = withCookies(`a=1; openreply_visitor=${CODE}; b=2`);
      const { visits, requests } = run({}, { document });
      expect(requests()[0].body).not.toHaveProperty("visitor");
      expect(visits.allow()).toBe(false);
      expect(requests()[1].body).toMatchObject({ visitor: CODE });
      expect(written).toEqual([]);
    });

    it("begins again with another code for who refused and then accepted", () => {
      const { document, jar } = withCookies(`openreply_visitor=${CODE}`);
      const { visits, requests } = run({}, { document });
      visits.allow();
      visits.deny();
      // The server of the site deletes the cookie, after telling OpenReply.
      jar.delete("openreply_visitor");
      expect(requests()).toHaveLength(2);
      expect(visits.allow()).toBe(true);
      expect(requests()[2].body.visitor).toBe(jar.get("openreply_visitor"));
      expect(requests()[2].body.visitor).not.toBe(CODE);
    });

    it("tells nothing more when there was no arrival", () => {
      const { document, jar } = withCookies();
      const { visits, requests } = run({ type: "reload" }, { document });
      visits.allow();
      expect(jar.has("openreply_visitor")).toBe(true);
      expect(requests()).toEqual([]);
    });

    it("waits for the person on a page opened ahead of time too", () => {
      const addEventListener = vi.fn();
      const { document } = withCookies(`openreply_visitor=${CODE}`, { prerendering: true, addEventListener });
      const { visits, requests } = run({}, { document });
      visits.allow();
      expect(requests()).toEqual([]);
      addEventListener.mock.calls[0][1]();
      expect(requests().map(({ body }) => body)).toMatchObject([{ path: "/", visitor: CODE }]);
    });

    it("ties nothing on a browser that keeps no cookie, or cannot make a code", () => {
      const refusing = { referrer: "", currentScript, get cookie() { return ""; }, set cookie(_line: string) {} };
      const refused = run({}, { document: refusing });
      refused.visits.allow();
      refused.visits.deny();
      expect(refused.requests()).toHaveLength(1);

      const { document, written } = withCookies();
      const old = run({}, { document, crypto: {} });
      old.visits.allow();
      expect(old.requests().map(({ body }) => body)).toEqual([{ path: "/" }]);
      expect(written).toEqual([]);
    });
  });

  it("stays small, and the same one the sites pinned", () => {
    expect(gzipSync(code).length).toBeLessThan(2048);
    // The sites refuse a script with another hash, and the counting stops there.
    // Change it here and in the `integrity` of each site in the same release.
    expect(createHash("sha384").update(code).digest("base64")).toBe(
      "Sj+icABjkgIlfpFBJNJbAmirEhT2E440kbpVVby9+q9yXTOR4pd5eQo2k7cwAZJT"
    );
  });
});
