import { canManageWorkspace, getCurrentWorkspaceContext } from "@/lib/workspace-access";

/** For the server actions: anyone can call one, not only the buttons of the screen. */
export async function managedWorkspace() {
  const context = await getCurrentWorkspaceContext();
  if (!context || !canManageWorkspace(context.role))
    throw new Error("Only workspace owners and admins can change this.");
  return context.workspaceId;
}
