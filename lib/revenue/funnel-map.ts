import { prisma } from "@/lib/db/client";
import { countArrivals, countedSince } from "@/lib/revenue/arrivals";
import { NO_SUMS, reportContents, sumConversions, type Scope, type Sums } from "@/lib/revenue/report";
import { groupRows, rateAfter } from "@/lib/revenue/sources";

export const STEPS = ["SITE", "SIGNUP", "PAYMENT"] as const;
export type Step = (typeof STEPS)[number];

/** The channels and the steps of the business, in its order, also the ones that
 * are off. A step counts every channel, as the other screens do. */
export async function readFunnelMap(scope: Scope) {
  const saved = await prisma.funnel.findUniqueOrThrow({
    where: { id: scope.funnelId },
    select: { steps: true, hiddenSteps: true },
  });
  // What was saved while the meetings were a step still names it.
  const hiddenSteps = saved.hiddenSteps.filter((key) => key !== "MEETING");
  const isOn = (key: string) => !hiddenSteps.includes(key);
  const order = STEPS.toSorted((a, b) => saved.steps.indexOf(a) - saved.steps.indexOf(b));
  const first = order.find(isOn);
  // The arrivals of a channel are the same whichever visit gets the credit.
  const touch = first === "SITE" ? null : scope.touch;
  const credited: Scope = { ...scope, touch: touch ?? "last" };
  const [rows, bySource, [total], arrivals, since] = await Promise.all([
    reportContents(credited),
    sumConversions(credited, "source"),
    sumConversions(scope, "total"),
    countArrivals(scope, "source"),
    countedSince(scope),
  ]);
  const countsOf = (sums: Sums, arrived: number): Record<Step, number | null> => ({
    SITE: since ? arrived : null,
    SIGNUP: sums.leads,
    PAYMENT: sums.customers,
  });

  const counts = countsOf(total, arrivals.reduce((sum, { count }) => sum + count, 0));
  const steps = order.map((key, index) => ({
    key,
    isOn: isOn(key),
    count: counts[key],
    rate: rateAfter(order.slice(0, index).filter(isOn).map((step) => counts[step]), counts[key]),
  }));

  const groups = new Map(groupRows("source", rows, bySource).map((group) => [group.key, group]));
  const arrived = new Map(arrivals.map(({ key, count }) => [String(key), count]));
  const channels = [...new Set([...groups.keys(), ...arrived.keys()])].map((key) => {
    const { sums = NO_SUMS, activity } = groups.get(key) ?? {};
    const views = activity?.views ?? null;
    const count = first ? countsOf(sums, arrived.get(key) ?? 0)[first] : null;
    return { key, isOn: isOn(key), views, directs: activity?.directs ?? null, count, rate: rateAfter([views], count) };
  });
  return { channels, steps, hiddenSteps, revenueCents: total.revenueCents, touch };
}
