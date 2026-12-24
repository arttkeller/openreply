import { after, NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { getRedisConnection } from "@/lib/queue/client";
import {
  getRequestIp,
  hashClickIp,
  parseMediaId,
  parseRecipientToken,
} from "@/lib/tracking/server";

type RedirectRouteProps = {
  params: Promise<{ slug: string }>;
};

const TIMEOUT_MS = 2_000;
const LAST_RESORT_TIMEOUT_MS = 10_000;
const REMEMBER_DESTINATION_SECONDS = 90 * 24 * 60 * 60;
// Link previews and crawlers. "Cubot" is a phone brand, not a robot.
const ROBOT_USER_AGENT =
  /facebookexternalhit|meta-external|(?<!cu)bot|crawler|spider|preview|^whatsapp\//i;

/** Gives up on a server that never answers, so the person is not left waiting. */
function withinTimeout<T>(work: Promise<T>, ms = TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Timed out")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

async function findLink(slug: string) {
  return prisma.trackedLink.findUnique({
    where: { slug },
    select: {
      id: true,
      workspaceId: true,
      automationId: true,
      destinationUrl: true,
      automation: {
        select: {
          instagramAccountId: true,
        },
      },
    },
  });
}

/** The link, or only its last known destination when the database fails. */
async function resolveLink(slug: string) {
  const rememberedKey = `link_destination:${slug}`;
  const lookup = findLink(slug);
  let link: Awaited<typeof lookup>;
  try {
    link = await withinTimeout(lookup);
  } catch (error) {
    console.error("[Tracked link] Could not read the link:", error);
    const remembered = await withinTimeout(
      getRedisConnection().get(rememberedKey)
    ).catch(() => null);
    if (remembered) return { link: null, destinationUrl: remembered };
    // Nothing remembered: a slow database can still answer, a failed one throws.
    link = await withinTimeout(lookup, LAST_RESORT_TIMEOUT_MS);
  }

  if (link) {
    // shortcut: an edited or deleted link keeps its old destination here until its
    // next click, used only if the database is down. Clear it on edit if that matters.
    void getRedisConnection()
      .set(rememberedKey, link.destinationUrl, "EX", REMEMBER_DESTINATION_SECONDS)
      .catch(() => {});
  }
  return { link, destinationUrl: link?.destinationUrl ?? null };
}

/** Tells the site which post the person came from, unless the link already does. */
function withPost(destinationUrl: string, mediaId: string | null) {
  if (!mediaId) return destinationUrl;
  const url = new URL(destinationUrl);
  // "tel:" and "mailto:" are valid destinations too, and take no UTM.
  if (!url.protocol.startsWith("http") || url.searchParams.has("utm_content"))
    return destinationUrl;
  // Appended by hand: searchParams would rewrite the rest of the query.
  url.search += `${url.search ? "&" : "?"}utm_content=ig-${mediaId}`;
  return url.toString();
}

async function resolveRedirect(
  request: NextRequest,
  { params }: RedirectRouteProps
) {
  const { slug } = await params;
  const mediaId = parseMediaId(new URL(request.url).searchParams.get("p"));
  const { link, destinationUrl } = await resolveLink(slug);
  const response = NextResponse.redirect(
    destinationUrl
      ? withPost(destinationUrl, mediaId)
      : new URL("/", request.url),
    { status: 302 }
  );
  return { link, mediaId, response };
}

// Without its own handler, Next.js answers HEAD with GET and a link check would
// be stored as a click.
export async function HEAD(request: NextRequest, props: RedirectRouteProps) {
  return (await resolveRedirect(request, props)).response;
}

export async function GET(request: NextRequest, props: RedirectRouteProps) {
  const { link, mediaId, response } = await resolveRedirect(request, props);
  if (!link) return response;

  const userAgent = request.headers.get("user-agent");
  const click = {
    workspaceId: link.workspaceId,
    automationId: link.automationId,
    instagramAccountId: link.automation.instagramAccountId,
    trackedLinkId: link.id,
    ipHash: hashClickIp(getRequestIp(request)),
    recipientHash: parseRecipientToken(
      new URL(request.url).searchParams.get("r")
    ),
    mediaId,
    isBot: ROBOT_USER_AGENT.test(userAgent ?? ""),
    userAgent,
    referrer: request.headers.get("referer"),
  };
  // After the response: storing the click never delays or loses the person.
  after(async () => {
    try {
      await withinTimeout(prisma.linkClick.create({ data: click }));
    } catch (error) {
      console.error("[Tracked link] Could not store the click:", error);
    }
  });
  return response;
}
