import type { StaticMessageKey } from "@/lib/i18n";

/** Which posts start a campaign. "none" is a campaign that only answers stories. */
export type TriggerScope = "specific" | "any" | "next" | "none";

type StoryTriggers = {
  storyReplyEnabled: boolean;
  storyMentionEnabled: boolean;
};
type DirectTriggers = StoryTriggers & { dmTriggerEnabled: boolean };

const hasStoryTrigger = (campaign: StoryTriggers) =>
  campaign.storyReplyEnabled || campaign.storyMentionEnabled;

/** Whether the person may write first, which skips the opening message. */
export const answersInDirect = (campaign: DirectTriggers) =>
  campaign.dmTriggerEnabled || hasStoryTrigger(campaign);

export function getTriggerScope(
  campaign: StoryTriggers & {
    matchAnyPost: boolean;
    pendingNextReel: boolean;
    postId: string | null;
  }
): TriggerScope {
  if (campaign.matchAnyPost) return "any";
  if (campaign.pendingNextReel) return "next";
  return !campaign.postId && hasStoryTrigger(campaign) ? "none" : "specific";
}

/** Title of the words of a campaign, which without a post are never in a comment. */
export const wordsTitle = (scope: TriggerScope) =>
  scope === "none" ? "And the reply has" : "And this comment has";

/** The first trigger setting that still has to be chosen, as a message. */
export function findTriggerProblem({
  triggerScope,
  postId,
  triggers,
  hasWords,
}: {
  triggerScope: TriggerScope;
  postId: string | null;
  triggers: DirectTriggers;
  hasWords: boolean;
}): StaticMessageKey | null {
  if (triggerScope === "specific" && !postId)
    return "Pick a post or reel to trigger the campaign.";
  if (triggerScope === "none" && !hasStoryTrigger(triggers))
    return "Turn on a story trigger, or choose a post or reel.";
  // A story mention carries no text, so alone it needs no word.
  const readsWords =
    triggerScope !== "none" ||
    triggers.dmTriggerEnabled ||
    triggers.storyReplyEnabled;
  return readsWords && !hasWords
    ? "Add at least one keyword, or switch to any word."
    : null;
}
