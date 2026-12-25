import { createServer, request as plainRequest, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  addresses: {} as Record<string, string[]>,
  port: 0,
  requests: [] as { host: string; servername: string }[],
}));
vi.mock("node:dns/promises", () => ({
  Resolver: class {
    async resolve4(name: string) {
      if (!state.addresses[name]) throw new Error("ENOTFOUND");
      return state.addresses[name];
    }
  },
}));
// The address on the internet is a server of this test, without the certificate.
vi.mock("node:https", () => ({
  request: ({ host, servername, ...options }: { host: string; servername: string }, answer: () => void) => {
    state.requests.push({ host, servername });
    return plainRequest({ ...options, host: "127.0.0.1", port: state.port }, answer);
  },
}));

import { postPublic, resolvePublic } from "@/lib/utils/post-public";

describe("a post to an address someone typed", () => {
  let server: Server;
  const listen = async (listener: RequestListener) => {
    server = createServer(listener);
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    state.port = (server.address() as AddressInfo).port;
  };

  beforeEach(() => {
    state.requests = [];
    state.addresses = { "hooks.example": ["52.1.2.3"] };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    server?.closeAllConnections();
    server?.close();
  });

  it("goes to the address that was checked, under the name of the site", async () => {
    let received = {};
    await listen((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        received = {
          method: request.method,
          url: request.url,
          host: request.headers.host,
          signature: request.headers["x-signature"],
          body: Buffer.concat(chunks).toString(),
        };
        response.writeHead(202).end("ok");
      });
    });
    expect(await postPublic("https://hooks.example/catch/1?key=a", '{"name":"João"}', { "x-signature": "abc" })).toBe(202);
    expect(received).toEqual({
      method: "POST",
      url: "/catch/1?key=a",
      host: "hooks.example",
      signature: "abc",
      body: '{"name":"João"}',
    });
    expect(state.requests).toEqual([{ host: "52.1.2.3", servername: "hooks.example" }]);
  });

  it("does not follow a redirect", async () => {
    let hits = 0;
    await listen((_request, response) => {
      hits += 1;
      response.writeHead(302, { location: "https://169.254.169.254/latest" }).end();
    });
    expect(await postPublic("https://hooks.example/", "{}")).toBe(302);
    expect(hits).toBe(1);
  });

  it("gives up on one that accepts and never answers", async () => {
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      expect(ms).toBe(5_000);
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 100);
      return controller.signal;
    });
    await listen(() => {});
    await expect(postPublic("https://hooks.example/", "{}")).rejects.toThrow();
  });

  it("does not wait for a body without end", async () => {
    await listen((_request, response) => {
      response.writeHead(200);
      const timer = setInterval(() => response.write("x".repeat(1000)), 5);
      response.on("close", () => clearInterval(timer));
    });
    expect(await postPublic("https://hooks.example/", "{}")).toBe(200);
  });

  it("does not hang on one that only changes the protocol", { timeout: 2_000 }, async () => {
    await listen(() => {});
    server.on("connection", (socket) =>
      socket.once("data", () => socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"))
    );
    await expect(postPublic("https://hooks.example/", "{}")).rejects.toThrow("without an answer");
  });

  it.each([
    "0.0.0.0", "10.11.0.5", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.17.0.1", "172.31.255.255",
    "192.0.0.1", "192.168.1.1", "198.18.0.1", "224.0.0.1", "255.255.255.255",
  ])("refuses a name that points to %s", async (address) => {
    state.addresses["inside.example"] = [address];
    await expect(postPublic("https://inside.example/", "{}")).rejects.toThrow("not open on the internet");
    state.addresses["inside.example"] = ["52.1.2.3", address];
    await expect(postPublic("https://inside.example/", "{}")).rejects.toThrow("not open on the internet");
    expect(state.requests).toEqual([]);
  });

  it.each(["https://127.0.0.1/", "https://2130706433/", "https://[::1]/", "https://[::ffff:10.0.0.1]/", "http://hooks.example/", "https://unknown.example/"])(
    "refuses %s",
    async (address) => {
      // Some name servers answer a number with itself.
      state.addresses["127.0.0.1"] = ["127.0.0.1"];
      await expect(resolvePublic(address)).rejects.toThrow();
    }
  );

  it.each(["172.15.0.1", "172.32.0.1", "192.167.1.1", "100.128.0.1", "8.8.8.8"])("accepts %s, right outside a private range", async (address) => {
    state.addresses["edge.example"] = [address];
    expect((await resolvePublic("https://edge.example/")).host).toBe(address);
  });
});
