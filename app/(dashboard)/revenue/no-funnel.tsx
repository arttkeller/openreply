import Link from "next/link";
import { getI18n } from "@/lib/i18n/server";

export async function NoFunnel() {
  const { t } = await getI18n();
  return (
    <div className="panel rounded p-8 text-center">
      <p className="text-sm">{t("Tell OpenReply about your site and your Stripe products to see which content sells.")}</p>
      <Link href="/settings" className="mt-4 inline-block text-sm text-accent hover:underline">
        {t("Set up in Settings")}
      </Link>
    </div>
  );
}
