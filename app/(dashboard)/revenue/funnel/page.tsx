import { getI18n } from "@/lib/i18n/server";
import { formatCount, formatMoney, formatPercent } from "@/lib/revenue/format";
import { readFunnelMap } from "@/lib/revenue/funnel-map";
import { readView, type Query } from "@/lib/revenue/view";
import { ADS } from "../ads";
import { RevenueHeader } from "../controls";
import { CountedSince } from "../counted-since";
import { NoFunnel } from "../no-funnel";
import { MapEditor } from "./map-editor";
import { STEP_NAMES } from "./step-names";

export default async function FunnelPage({ searchParams }: { searchParams: Query }) {
  const view = await readView(searchParams);
  if (!view) return <NoFunnel />;
  const { scope, header, canManage } = view;
  const [{ t }, map] = await Promise.all([getI18n(), readFunnelMap(scope)]);

  return (
    <div className="space-y-6">
      <RevenueHeader {...header} touch={map.touch} />
      <CountedSince scope={scope} />
      <Drawing {...map} currency={scope.currency} />
      <ul className="space-y-1 text-xs text-muted">
        <li>
          {t("Each percentage is over the last step before it that has a number. In a channel, it is over the views or the impressions. A dash means there is nothing to compare, or that it would be above 100%.")}
        </li>
        <li>
          {t("The arrivals are the ones of Traffic. In Sources, the clicks of Instagram count the people on the link of a Direct.")}
        </li>
        {map.channels.some(({ isOn }) => !isOn) && (
          <li>{t("The steps add up every channel, also the ones you turned off.")}</li>
        )}
      </ul>
      {canManage && (
        <MapEditor
          key={scope.funnelId}
          funnelId={scope.funnelId}
          steps={map.steps.map(({ key }) => key)}
          channels={map.channels.map(({ key }) => key)}
          hiddenSteps={map.hiddenSteps}
        />
      )}
    </div>
  );
}

type FunnelMap = Awaited<ReturnType<typeof readFunnelMap>>;

/** From left to right, or from top to bottom where it does not fit. */
async function Drawing({ currency, revenueCents, ...map }: FunnelMap & { currency: string }) {
  const { t, label, locale } = await getI18n();
  const steps = map.steps.filter(({ isOn }) => isOn);
  const channels = map.channels.filter(({ isOn }) => isOn);
  return (
    <div className="@container">
      <div className="@3xl:flex @3xl:items-center">
        {channels.length === 0 ? (
          <p className="panel rounded p-4 text-center text-sm text-muted @3xl:w-44">{t("No channel to show in this period.")}</p>
        ) : (
          <div className="@3xl:flex">
            <ul className="@3xl:grid @3xl:w-44 @3xl:auto-rows-fr">
              {channels.map(({ key, views, directs, count, rate }) => (
                <li key={key} className="py-1">
                  <div className="panel h-full rounded p-3">
                    <h2 className="text-sm font-semibold">{label(key)}</h2>
                    <dl className="mt-1 text-xs">
                      {key !== "DIRECT" && <Volume name={key === ADS ? t("Impressions") : t("Views")} count={views} />}
                      {key !== ADS && directs !== null && <Volume name={t("Directs sent")} count={directs} />}
                      {steps[0] && <Volume name={t(STEP_NAMES[steps[0].key].unit)} count={count} rate={rate} />}
                    </dl>
                  </div>
                </li>
              ))}
            </ul>
            {steps.length > 0 && <Joined count={channels.length} />}
          </div>
        )}
        <ol className="@3xl:flex @3xl:flex-1">
          {steps.map(({ key, count, rate }, index) => (
            <li key={key} className="@3xl:flex @3xl:flex-1 @3xl:items-center">
              <Arrow rate={index > 0 ? formatPercent(rate, locale) : null} />
              <div className="panel rounded p-3 @3xl:min-w-0 @3xl:flex-1">
                <h2 className="text-sm font-semibold">{t(STEP_NAMES[key].name)}</h2>
                <p className="mt-1 text-2xl font-semibold tabular-nums">{formatCount(count, locale)}</p>
                <p className="text-xs text-muted">{t(STEP_NAMES[key].unit)}</p>
                {key === "PAYMENT" && (
                  <p className="mt-1 text-xs font-medium">{formatMoney(revenueCents, currency, locale)}</p>
                )}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

async function Volume({ name, count, rate = null }: { name: string; count: number | null; rate?: number | null }) {
  const { locale } = await getI18n();
  return (
    <div className="flex justify-between gap-2">
      <dt className="text-muted">{name}</dt>
      <dd className="tabular-nums">
        {formatCount(count, locale)}
        {rate !== null && ` · ${formatPercent(rate, locale)}`}
      </dd>
    </div>
  );
}

const LINE = "shrink-0 fill-none stroke-muted";

async function Arrow({ rate }: { rate: string | null }) {
  const { t } = await getI18n();
  return (
    <div className="relative flex items-center justify-center py-3 @3xl:w-11 @3xl:shrink-0 @3xl:py-0">
      <svg viewBox="0 0 24 10" aria-hidden="true" className={`w-6 rotate-90 @3xl:rotate-0 ${LINE}`}>
        <path d="M0 5h23M18 1l5 4-5 4" />
      </svg>
      {rate !== null && (
        <span className="absolute left-1/2 ml-4 text-xs tabular-nums @3xl:inset-x-0 @3xl:bottom-full @3xl:ml-0 @3xl:text-center">
          {rate}
          <span className="sr-only"> {t("Of the step before")}</span>
        </span>
      )}
    </div>
  );
}

/** One line from the middle of each channel to the first arrow. */
function Joined({ count }: { count: number }) {
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" className={`hidden w-8 @3xl:block ${LINE}`}>
      {Array.from({ length: count }, (_, index) => {
        const y = ((index + 0.5) / count) * 100;
        return <path key={y} d={`M0 ${y}C50 ${y} 50 50 100 50`} vectorEffect="non-scaling-stroke" />;
      })}
    </svg>
  );
}
