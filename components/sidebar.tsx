"use client";

/**
 * Sidebar Navigation
 *
 * Text-only nav with active state and workspace section.
 */

import LanguageSwitcher from "@/components/language-switcher";
import { useI18n } from "@/lib/i18n/provider";
import Link from "next/link";
import Image from "next/image";
import { zernioLink } from "@/lib/zernio-links";
import { usePathname, useSearchParams } from "next/navigation";
import { openWorkspace } from "@/lib/workspace-actions";

const navItems = [
  { label: "Dashboard", href: "/dashboard" },
  { label: "Overview", href: "/overview" },
  { label: "Inbox", href: "/inbox" },
  { label: "Campaigns", href: "/campaigns" },
  { label: "DM Logs", href: "/logs" },
  { label: "Settings", href: "/settings" },
  { label: "Diagnostics", href: "/diagnostics" },
] as const;

const revenueItems = [
  { label: "Overview", href: "/revenue" },
  { label: "Content", href: "/revenue/content" },
  { label: "Sources", href: "/revenue/sources" },
  { label: "Traffic", href: "/revenue/traffic" },
  { label: "Funnel", href: "/revenue/funnel" },
  { label: "Contacts", href: "/revenue/contacts" },
  { label: "Links", href: "/revenue/links" },
] as const;

const OPEN_TO_READERS = ["/dashboard", "/overview", "/revenue"];

/** The screens that only have sums. Contacts is the one in Revenue that has people. */
export const isOpenToReaders = (path: string) =>
  OPEN_TO_READERS.some((open) => path === open || path.startsWith(`${open}/`)) &&
  !path.startsWith("/revenue/contacts");

export interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
  workspaceId: string;
  workspaces: { id: string; name: string }[];
  /** Has the read-only role. */
  isReader: boolean;
}

export default function Sidebar({
  isOpen,
  onClose,
  workspaceId,
  workspaces,
  isReader,
}: SidebarProps) {
  const { t } = useI18n();
  const pathname = usePathname();
  // The revenue screens share the business, the period and the touch.
  const params = useSearchParams().toString();
  const revenueQuery = params && pathname.startsWith("/revenue") ? `?${params}` : "";

  const isShown = ({ href }: { href: string }) => !isReader || isOpenToReaders(href);
  const renderItem = (item: (typeof navItems | typeof revenueItems)[number], query = "") => {
    const isActive =
      pathname === item.href ||
      (item.href !== "/revenue" && pathname.startsWith(item.href + "/"));
    return (
      <Link
        key={item.href}
        href={item.href + query}
        onClick={onClose}
        aria-current={isActive ? "page" : undefined}
        className={`
                  block px-3 py-2.5 rounded text-sm
                  ${
                    isActive
                      ? "bg-surface-hover text-foreground font-medium"
                      : "text-muted hover:text-foreground hover:bg-surface-hover"
                  }
                `}
      >
        {t(item.label)}
      </Link>
    );
  };

  return (
    <>
      {/* Mobile overlay */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
          onClick={onClose}
        />
      )}

      <aside
        className={`
          fixed top-0 left-0 z-50 h-dvh w-64 max-w-[85vw] shrink-0 bg-surface border-r border-border flex flex-col
          transition-transform duration-200 ease-out
          lg:h-full lg:translate-x-0 lg:static lg:z-auto
          ${isOpen ? "translate-x-0" : "-translate-x-full"}
        `}
      >
        {/* Same reason as the top bar: the drawer is full height, so the
            wordmark would otherwise land under the status bar. */}
        <div
          className="px-6 py-5 border-b border-border"
          style={{ paddingTop: "calc(1.25rem + env(safe-area-inset-top))" }}
        >
          <Link href="/dashboard" className="text-base font-semibold">
            OpenReply
          </Link>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {navItems.filter(isShown).map((item) => renderItem(item))}
          <p id="revenue-nav" className="px-3 pb-1 pt-5 text-xs font-medium text-foreground">
            {t("Revenue")}
          </p>
          <div role="group" aria-labelledby="revenue-nav" className="space-y-1">
            {revenueItems.filter(isShown).map((item) => renderItem(item, revenueQuery))}
          </div>
        </nav>

        <div className="px-5 py-4 border-t border-border">
          <div className="mb-4"><LanguageSwitcher /></div>
          <WorkspaceName workspaceId={workspaceId} workspaces={workspaces} />
          <p className="text-xs text-muted">{t("Self-hosted")}</p>
          <a
            href={zernioLink({ placement: "sidebar" })}
            target="_blank"
            rel="sponsored noopener noreferrer"
            className="mt-4 flex items-center gap-3 text-xs text-muted hover:text-foreground"
          >
            <span>{t("Supported by")}</span>
            <Image
              src="/brand/zernio-primary.svg"
              alt="Zernio"
              width={64}
              height={20}
              className="m-2"
            />
          </a>
        </div>
      </aside>
    </>
  );
}

function WorkspaceName({ workspaceId, workspaces }: Pick<SidebarProps, "workspaceId" | "workspaces">) {
  const { t } = useI18n();
  if (workspaces.length < 2)
    return <p className="text-sm text-foreground truncate">{workspaces[0]?.name}</p>;

  async function open(fields: FormData) {
    // It only fails when the person left that workspace, and the new page shows it.
    await openWorkspace(String(fields.get("workspace"))).catch(() => {});
    // A new page, so nothing of the other workspace stays on the screen.
    window.location.assign("/dashboard");
  }

  return (
    <form action={open} className="flex gap-2">
      <select
        name="workspace"
        aria-label={t("Workspace")}
        defaultValue={workspaceId}
        className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1.5 text-sm text-foreground outline-none focus:border-accent/40"
      >
        {workspaces.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
      <button className="rounded border border-border px-3 py-1.5 text-sm font-medium text-muted hover:border-border-hover hover:text-foreground">
        {t("Open")}
      </button>
    </form>
  );
}
