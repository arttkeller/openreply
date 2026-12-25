import { Copyable } from "@/components/copyable";
import { prisma } from "@/lib/db/client";
import { getI18n } from "@/lib/i18n/server";
import { readView, type Query } from "@/lib/revenue/view";
import { BusinessSelect } from "../controls";
import { NoFunnel } from "../no-funnel";
import { LinkForm } from "./link-form";

export default async function LinksPage({ searchParams }: { searchParams: Query }) {
  const view = await readView(searchParams);
  if (!view) return <NoFunnel />;
  const { funnels, funnelId } = view.header;
  const [{ t, label }, { siteUrl, contents }] = await Promise.all([
    getI18n(),
    prisma.funnel.findUniqueOrThrow({
      where: { id: funnelId },
      select: {
        siteUrl: true,
        contents: {
          where: { linkUrl: { not: null } },
          orderBy: { createdAt: "desc" },
          select: { id: true, title: true, source: true, channel: true, linkUrl: true },
        },
      },
    }),
  ]);

  return (
    <div className="space-y-6">
      <BusinessSelect funnels={funnels} funnelId={funnelId} />
      {view.canManage && <LinkForm key={funnelId} funnelId={funnelId} siteUrl={siteUrl} />}
      <section className="panel rounded p-4 sm:p-6">
        <h2 className="text-sm font-semibold">{t("Your links")}</h2>
        {contents.length === 0 ? (
          <p className="mt-2 text-sm text-muted">
            {t("No link yet.")}
            {view.canManage && ` ${t("Create one for each place, like the bio, a story or the description of a video.")}`}
          </p>
        ) : (
          <>
            <p className="mt-2 text-sm text-muted">
              {t("Each link shows up in Content with its name, as soon as someone arrives by it.")}
            </p>
            <ul className="mt-4 divide-y divide-border">
              {contents.map(({ id, title, source, channel, linkUrl }) => (
                <li key={id} className="py-4 last:pb-0">
                  <p className="break-words text-sm font-medium">{title}</p>
                  <Copyable
                    label={[label(source), channel && label(channel)].filter(Boolean).join(" · ")}
                    value={linkUrl!}
                    name={title}
                  />
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
