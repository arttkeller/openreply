import { expect, it } from "vitest";
import { INSTAGRAM_PLACES, markLink, OTHER_PLACES } from "@/lib/revenue/links";
import { resolveOrigin } from "@/lib/revenue/origin";

const SITE = "https://shop.example";
const mark = (page: string, place: Parameters<typeof markLink>[0]["place"] = "bio", name = "Bio") =>
  markLink({ page, siteUrl: SITE, place, name });
const utmOf = (address: string) => {
  const { searchParams } = new URL(address);
  return {
    source: searchParams.get("utm_source"),
    medium: searchParams.get("utm_medium"),
    content: searchParams.get("utm_content"),
  };
};

it.each([
  ["bio", "INSTAGRAM", "bio"],
  ["story", "INSTAGRAM", "story"],
  ["destaque", "INSTAGRAM", "destaque"],
  ["YOUTUBE", "YOUTUBE", "link"],
  ["X", "X", "link"],
  ["FACEBOOK", "FACEBOOK", "link"],
  ["LINKEDIN", "LINKEDIN", "link"],
  ["OTHER", "OTHER", "link"],
] as const)("marks a link for %s as the site will read it", (place, source, channel) => {
  // These names alone would turn the link into an ad, a Direct or a test visit.
  for (const name of ["ad-relogio", "ig-123", "teste", "Promoção de Natal 🎄", "🎁", "@shop", "a".repeat(80)]) {
    const { url, origin } = mark(`${SITE}/planos`, place, name);
    expect(origin).toMatchObject({ source, channel });
    expect(origin.key).toMatch(/^[a-z0-9_-]{1,64}$/);
    expect(resolveOrigin(utmOf(url))).toEqual(origin);
    expect(utmOf(url).source).not.toBe("teste");
  }
});

it("covers every place the screen offers", () => {
  expect([...INSTAGRAM_PLACES, ...OTHER_PLACES]).toHaveLength(8);
});

it("keeps the name readable and two links of the same name apart", () => {
  const [one, other] = [1, 2].map(() => mark(SITE, "story", "Promoção de Natal").origin.key);
  expect(one).toMatch(/^story-promocao-de-natal-\w{6}$/);
  expect(other).not.toBe(one);
});

it("keeps the rest of the address and replaces the marks it already had", () => {
  const { url } = mark(`${SITE}/planos?cupom=natal&utm_source=teste&utm_campaign=dezembro#mcp`);
  expect(url).toMatch(/^https:\/\/shop\.example\/planos\?cupom=natal&utm_source=instagram&utm_campaign=dezembro&utm_medium=bio&utm_content=bio-bio-\w{6}#mcp$/);
});

it.each(["https://other.example/", "https://shop.example.evil.com/", "http://shop.example/", "javascript:alert(1)", "/planos", "shop.example",
  "blob:https://shop.example/x", "https://user:secret@shop.example/"])(
  "refuses %s, that is not the address of a page of the site",
  (page) => expect(() => mark(page)).toThrow()
);
