import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RevenueHeader } from "@/app/(dashboard)/revenue/controls";
import { DayChart } from "@/app/(dashboard)/revenue/day-chart";
import { OtherCurrencies } from "@/app/(dashboard)/revenue/other-currencies";
import { SumCards } from "@/app/(dashboard)/revenue/sum-cards";
import { prisma } from "@/lib/db/client";
import { getI18n } from "@/lib/i18n/server";
import { readPeriod } from "@/lib/revenue/period";
import { reportDays, sumConversions, type Scope } from "@/lib/revenue/report";
import type { Query } from "@/lib/revenue/view";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("Revenue"), robots: { index: false, follow: false } };
}

type PublicPanelProps = { params: Promise<{ token: string }>; searchParams: Query };

/** Open to whoever has the link, so only sums may enter here. */
export default async function PublicPanelPage({ params, searchParams }: PublicPanelProps) {
  const { token } = await params;
  const funnel = await prisma.funnel.findUnique({
    where: { publicToken: token },
    select: { id: true, name: true, currency: true, instagramAccountId: true },
  });
  if (!funnel) notFound();

  const period = readPeriod(await searchParams);
  const scope: Scope = {
    funnelId: funnel.id,
    currency: funnel.currency,
    accountId: funnel.instagramAccountId,
    from: period.from,
    to: period.to,
    touch: "last",
  };
  const [[total], days] = await Promise.all([sumConversions(scope, "total"), reportDays(scope)]);

  return (
    <main className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 lg:px-8">
      <h1 className="text-2xl font-bold">{funnel.name}</h1>
      <RevenueHeader {...period} funnels={[]} funnelId="" touch={null} />
      <div className="grid grid-cols-2 gap-3 *:first:col-span-2 sm:grid-cols-3 sm:gap-4 sm:*:first:col-span-1">
        <SumCards sums={total} currency={funnel.currency} />
      </div>
      <OtherCurrencies scope={scope} />
      <DayChart metrics={["revenueCents", "leads"]} days={days} currency={funnel.currency} />
    </main>
  );
}
