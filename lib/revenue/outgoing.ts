import { Queue, Worker } from "bullmq";
import type { Funnel, Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { getRedisConnection } from "@/lib/queue/client";
import { sendConversion } from "@/lib/revenue/outgoing-notice";
import { reportProblem } from "@/lib/revenue/report-problem";
import { withinTimeout } from "@/lib/utils/within-timeout";

/** Not the queue of the Directs: a tool that does not answer holds only this one. */
const QUEUE = "outgoing-conversions";
const ATTEMPTS = 5;
/** Doubles at each try. The last one comes 75 minutes after the first. */
const RETRY_MS = 5 * 60_000;

/** Only the id goes to Redis, never the person. */
type Outgoing = { conversionId: string };
let queue: Queue<Outgoing> | undefined;

/** Never in the way of what brought it: the conversion is already recorded, and
 * the site or Stripe is waiting for the answer. */
export async function announce({ outgoingUrl }: Funnel, conversionId: string) {
  if (!outgoingUrl) return;
  try {
    queue ??= new Queue<Outgoing>(QUEUE, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: ATTEMPTS,
        backoff: { type: "exponential", delay: RETRY_MS },
        removeOnComplete: true,
        removeOnFail: true,
      },
    });
    await withinTimeout(queue.add("send", { conversionId }));
  } catch (error) {
    console.error(
      "[Revenue] Conversion not queued for the other tool:",
      error instanceof Error ? error.message : "unknown"
    );
  }
}

/** Once, no matter how many notices tell of it. False when it was already there. */
export async function recordConversion(funnel: Funnel, data: Prisma.ConversionCreateManyInput) {
  const [created] = await prisma.conversion.createManyAndReturn({ data, skipDuplicates: true });
  if (!created) return false;
  // An invoice of nothing is not a sale, and a refund that failed took nothing.
  if (created.amountCents || created.type === "LEAD" || created.type === "CALL")
    await announce(funnel, created.id);
  return true;
}

async function reportUnsent(conversionId: string) {
  const conversion = await prisma.conversion.findUnique({
    where: { id: conversionId },
    select: { funnel: { select: { id: true, workspaceId: true } } },
  });
  if (conversion)
    await reportProblem(conversion.funnel, `The other tool did not take a conversion in ${ATTEMPTS} tries. Check its address in Settings.`, conversionId);
}

export function createOutgoingWorker() {
  const worker = new Worker<Outgoing>(QUEUE, ({ data }) => sendConversion(data.conversionId), {
    connection: getRedisConnection(),
    concurrency: 1,
  });
  const log = (error: Error) => console.error("[Outgoing]", error.message);
  worker.on("error", log);
  worker.on("failed", (job, error) => {
    log(error);
    if (job && job.attemptsMade >= ATTEMPTS) reportUnsent(job.data.conversionId).catch(log);
  });
  return worker;
}
