import { createHmac } from "node:crypto";

type Options = {
  secret: string;
  header: string;
  /** Seconds from now. */
  age?: number;
  /** What is really sent, when it is not what was signed. */
  sent?: string;
};

/** The request a site or Stripe would send, signed the way both sign. */
export function signedNotice(body: unknown, { secret, header, age = 0, sent }: Options) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const time = Math.floor(Date.now() / 1000) - age;
  const signature = createHmac("sha256", secret).update(`${time}.${raw}`).digest("hex");
  return new Request("https://open.example/api/revenue", {
    method: "POST",
    headers: { "content-type": "application/json", [header]: `t=${time},v1=${signature}` },
    body: sent ?? raw,
  });
}
