import { parseMediaId } from "@/lib/tracking/server";

type PostbackAction = "reveal" | "followcheck";

/**
 * What a DM button sends back: `<action>:<campaign>[:<marker>[:<post>]]`.
 * The "open" marker tells the opening DM's button from the follow prompt's. The
 * post goes last, and the marker keeps its place even when empty, so buttons
 * sent before posts were added still work.
 */
export function buildPostbackPayload(
  action: PostbackAction,
  automationId: string,
  mediaId?: string | null,
  marker: "open" | "" = ""
) {
  const payload = `${action}:${automationId}`;
  if (mediaId) return `${payload}:${marker}:${mediaId}`;
  return marker ? `${payload}:${marker}` : payload;
}

/**
 * Null for a button that is not ours or names no campaign: an undefined id would
 * match any campaign. Automation ids are cuids, with no colon.
 */
export function parsePostbackPayload(payload: string) {
  const [action, automationId, marker, post] = payload.split(":");
  if (!automationId || (action !== "reveal" && action !== "followcheck")) return null;
  return {
    isFollowCheck: action === "followcheck",
    automationId,
    fromOpeningDm: marker === "open",
    mediaId: parseMediaId(post),
  };
}
