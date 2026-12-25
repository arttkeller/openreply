"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import Sidebar, { isOpenToReaders, type SidebarProps } from "@/components/sidebar";
import TopBar from "@/components/top-bar";
import { useI18n } from "@/lib/i18n/provider";
import { readOpenWorkspace } from "@/lib/workspace-actions";

interface DashboardShellProps extends Pick<SidebarProps, "workspaceId" | "workspaces" | "isReader"> {
  children: React.ReactNode;
  instagramUsername: string | null;
  instagramAccountCount: number;
}

export default function DashboardShell({
  children,
  workspaceId,
  workspaces,
  isReader,
  instagramUsername,
  instagramAccountCount,
}: DashboardShellProps) {
  const { t } = useI18n();
  const pathname = usePathname();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Another tab or the phone may have opened another workspace. This tab follows it
  // when the person comes back, before a button acts on the wrong one.
  useEffect(() => {
    const follow = async () => {
      // Without an answer nothing is lost: what is written on the screen stays.
      const open = await readOpenWorkspace().catch(() => null);
      if (open && open !== workspaceId) window.location.reload();
    };
    window.addEventListener("focus", follow);
    return () => window.removeEventListener("focus", follow);
  }, [workspaceId]);
  // The routes behind these screens refuse on their own. This only says why.
  const isClosed = isReader && !isOpenToReaders(pathname);

  return (
    // h-dvh, not h-screen: on mobile browsers the URL bar eats into 100vh, which
    // would push the composer and pagination controls below the fold.
    <div className="flex h-dvh overflow-hidden bg-background">
      <Sidebar
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        workspaceId={workspaceId}
        workspaces={workspaces}
        isReader={isReader}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar
          onMenuClick={() => setSidebarOpen(true)}
          instagramUsername={instagramUsername}
          instagramAccountCount={instagramAccountCount}
        />

        {/* overflow-x-hidden: enabling vertical scrolling makes the browser
            allow horizontal scrolling too, which lets a wide child drag the
            whole page sideways on a phone. */}
        <main className="flex-1 overflow-y-auto overflow-x-hidden">
          <div className="px-4 lg:px-8 py-5 sm:py-6 max-w-7xl mx-auto">
            {isClosed ? (
              <p className="panel rounded p-8 text-center text-sm">
                {t("Your access is read only. You see the sums, but not this screen.")}
              </p>
            ) : (
              children
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
