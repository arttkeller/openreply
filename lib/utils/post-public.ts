import { Resolver } from "node:dns/promises";
import { request } from "node:https";
import { BlockList } from "node:net";

const LIMIT_MS = 5_000;

/** Everything that is not a public IPv4 address, from the IANA registry. */
const internal = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  internal.addSubnet(network, prefix);

// Not the lookup of the system: that one holds a thread of Node until the name
// server answers, and the Directs use the same few threads.
const resolver = new Resolver({ timeout: 1_500, tries: 2 });

/** Refuses what is not https on the internet. The address someone typed could
 * point to the database or to another service of this server.
 * shortcut: IPv4 only, until a tool answers only on IPv6. */
export async function resolvePublic(address: string) {
  const url = new URL(address);
  const hosts = url.protocol === "https:" ? await resolver.resolve4(url.hostname) : [];
  if (!hosts.length || hosts.some((host) => internal.check(host)))
    throw new Error("The address is not open on the internet.");
  return { url, host: hosts[0] };
}

/** Answers with the status, and leaves the rest unread. It connects to the very
 * address that was checked, as the name could point somewhere else a moment
 * later, and does not follow redirects. */
export async function postPublic(address: string, body: string, headers: Record<string, string> = {}) {
  const signal = AbortSignal.timeout(LIMIT_MS);
  const { url, host } = await resolvePublic(address);
  return new Promise<number>((resolve, reject) => {
    request(
      {
        method: "POST",
        host,
        servername: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        headers: { ...headers, host: url.host, "content-length": Buffer.byteLength(body) },
        agent: false,
        signal,
      },
      (response) => {
        resolve(response.statusCode ?? 0);
        response.destroy();
      }
    )
      .on("error", reject)
      // A 101 ends in this alone: no answer, no error, and no time limit.
      .on("close", () => reject(new Error("The tool closed without an answer.")))
      .end(body);
  });
}
