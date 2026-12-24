import { describe, expect, it } from "vitest";
import { resolveOrigin } from "@/lib/revenue/origin";

describe("where a visit came from", () => {
  it.each([
    // An ad carries utm_source=instagram too: the ad wins
    [{ source: "instagram", medium: "anuncio", content: "ad-relogio" }, "META_ADS", null, "ad-relogio"],
    [{ content: "ad-relogio" }, "META_ADS", null, "ad-relogio"],
    [{ source: "meta", medium: "paid", content: "m1a_cf0102" }, "META_ADS", null, "m1a_cf0102"],
    [{ source: "facebook", medium: "cpc" }, "META_ADS", null, "facebook-cpc"],
    // A post, with or without the rest of the link
    [{ source: "instagram", medium: "dm", content: "ig-18005743815103254" }, "INSTAGRAM", "dm", "ig-18005743815103254"],
    [{ content: "ig-18005743815103254" }, "INSTAGRAM", "dm", "ig-18005743815103254"],
    // The links of the bio and the highlights have no utm_content
    [{ source: "instagram", medium: "bio" }, "INSTAGRAM", "bio", "instagram-bio"],
    [{ source: "instagram", medium: "destaque" }, "INSTAGRAM", "destaque", "instagram-destaque"],
    [{ source: "instagram", medium: "story" }, "INSTAGRAM", "story", "instagram-story"],
    [{ source: "instagram", medium: "dm" }, "INSTAGRAM", "dm", "instagram-dm"],
    [{ source: "instagram" }, "INSTAGRAM", null, "instagram"],
    // Seen on profile links that nobody tagged
    [{ source: "ig", medium: "social", content: "link_in_bio" }, "INSTAGRAM", "social", "link_in_bio"],
    [{ source: "instagram", medium: "bio", content: "vitrine" }, "INSTAGRAM", "bio", "vitrine"],
    [{ source: "youtube", medium: "descricao" }, "YOUTUBE", "descricao", "youtube-descricao"],
    [{ source: "x" }, "X", null, "x"],
    [{ source: "Twitter", medium: "Bio" }, "X", "bio", "twitter-bio"],
    [{ source: "facebook" }, "FACEBOOK", null, "facebook"],
    [{ source: "linkedin" }, "LINKEDIN", null, "linkedin"],
    [{ source: "newsletter", medium: "email" }, "OTHER", "newsletter", "newsletter-email"],
    [{ source: "chatgpt.com" }, "OTHER", "chatgpt-com", "chatgpt-com"],
    [{ source: "constructor" }, "OTHER", "constructor", "constructor"],
    [{ content: "promo10" }, "OTHER", null, "promo10"],
  ])("%j", (utm, source, channel, key) => {
    expect(resolveOrigin(utm)).toEqual({ source, channel, key });
  });

  it.each([
    ["nothing", {}],
    ["blank values", { source: " ", medium: "", content: null }],
    ["a medium alone", { medium: "email" }],
    ["an e-mail address", { source: "maria@example.com", content: "maria%40example.com" }],
    ["only symbols", { source: "???" }],
  ])("is unknown with %s", (_label, utm) => {
    expect(resolveOrigin(utm)).toBeNull();
  });

  it("keeps a key short and plain", () => {
    expect(resolveOrigin({ content: `Post de Natal / ${"x".repeat(90)}` })?.key).toMatch(
      /^post-de-natal-x{50}$/
    );
  });
});
