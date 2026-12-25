import { receiveNotices } from "@/lib/revenue/receive-notice";
import { recordSiteNotice } from "@/lib/revenue/signup";

export const POST = receiveNotices({
  secret: "siteSecret",
  receivedAt: "lastSiteEventAt",
  header: "x-openreply-signature",
  maxBytes: 64 * 1024,
  record: recordSiteNotice,
});
