import { describe, expect, it } from "vitest";
import { findTriggerProblem, getTriggerScope } from "@/lib/campaigns/triggers";

const off = { dmTriggerEnabled: false, storyReplyEnabled: false, storyMentionEnabled: false };
const NO_POST = "Pick a post or reel to trigger the campaign.";
const NO_STORY = "Turn on a story trigger, or choose a post or reel.";
const NO_WORD = "Add at least one keyword, or switch to any word.";

describe("getTriggerScope", () => {
  const campaign = { ...off, matchAnyPost: false, pendingNextReel: false, postId: null };

  it.each([
    ["any", { matchAnyPost: true, storyReplyEnabled: true }],
    ["next", { pendingNextReel: true, storyReplyEnabled: true }],
    ["specific", { postId: "post", storyMentionEnabled: true }],
    ["none", { storyReplyEnabled: true }],
    ["none", { storyMentionEnabled: true }],
    // A campaign from before the story triggers that lost its post.
    ["specific", {}],
  ])("opens as %s: %j", (scope, settings) => {
    expect(getTriggerScope({ ...campaign, ...settings })).toBe(scope);
  });
});

describe("findTriggerProblem", () => {
  const complete = { triggerScope: "specific" as const, postId: "post", triggers: off, hasWords: true };
  const story = { triggerScope: "none" as const, postId: null, hasWords: false };

  it.each([
    [null, complete],
    [NO_POST, { ...complete, postId: null }],
    [NO_WORD, { ...complete, hasWords: false }],
    [NO_STORY, story],
    [NO_WORD, { ...story, triggers: { ...off, storyReplyEnabled: true } }],
    [null, { ...story, triggers: { ...off, storyReplyEnabled: true }, hasWords: true }],
    [null, { ...story, triggers: { ...off, storyMentionEnabled: true } }],
    [NO_WORD, { ...story, triggers: { ...off, storyMentionEnabled: true, dmTriggerEnabled: true } }],
  ])("says %j for %j", (problem, settings) => {
    expect(findTriggerProblem({ ...complete, ...settings })).toBe(problem);
  });
});
