import { getI18n } from "@/lib/i18n/server";

export async function OnlyManagers() {
  const { t } = await getI18n();
  return (
    <p className="panel rounded p-8 text-center text-sm">
      {t("Only the owner and the admins of the workspace see the contacts.")}
    </p>
  );
}
