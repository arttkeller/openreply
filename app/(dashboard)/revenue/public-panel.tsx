import { Copyable } from "@/components/copyable";
import { prisma } from "@/lib/db/client";
import { getI18n } from "@/lib/i18n/server";
import { buildReportUrl } from "@/lib/reports/share";
import { setPublicPanel } from "@/lib/revenue/public-panel-actions";
import { BUTTON } from "./controls";

export async function PublicPanel({ funnelId }: { funnelId: string }) {
  const [{ t }, { publicToken }] = await Promise.all([
    getI18n(),
    prisma.funnel.findUniqueOrThrow({ where: { id: funnelId }, select: { publicToken: true } }),
  ]);
  return (
    <section className="panel space-y-3 rounded p-4 text-sm sm:p-6">
      <h2 className="font-semibold">{t("Public panel")}</h2>
      <p className="text-muted">
        {t("A page with the revenue, the customers, the meetings, the signups and the chart by day. Whoever has the link opens it without signing in. It shows no post and no person.")}
      </p>
      {publicToken && (
        <>
          <Copyable label={t("Link")} value={buildReportUrl(`revenue/${publicToken}`)} />
          <p className="text-muted">{t("A link that you turn off never works again. The next one is another.")}</p>
        </>
      )}
      <form action={setPublicPanel.bind(null, funnelId, !publicToken)}>
        <button className={BUTTON}>{publicToken ? t("Turn off the link") : t("Create the link")}</button>
      </form>
    </section>
  );
}
