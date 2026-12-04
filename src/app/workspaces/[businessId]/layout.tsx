import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { WorkspaceSidebar } from "@/components/workspace-sidebar";
import { TenantAccessDenied } from "@/db";
import { businesses, memberships, roles } from "@/db/schema";
import { withWorkspaceRoles } from "./assistant/store";

type Props = LayoutProps<"/workspaces/[businessId]">;

async function WorkspaceLayout({ children, params }: Props) {
  const { businessId } = await params;
  const [workspace] = await withWorkspaceRoles(
    businessId,
    ["Owner", "Assistant manager", "Viewer"],
    ({ tx, membershipId, staffName, staffEmail }) =>
      tx.select({ id: businesses.id, name: businesses.name, role: roles.name })
        .from(businesses).innerJoin(memberships, eq(memberships.businessId, businesses.id))
        .innerJoin(roles, eq(roles.id, memberships.roleId))
        .where(eq(memberships.id, membershipId))
        .then(rows => rows.map(row => ({ ...row, staffName, staffEmail }))),
  ).catch((error: unknown) => {
    if (error instanceof TenantAccessDenied) notFound();
    throw error;
  });
  if (!workspace) notFound();

  return <div className="workspace workspace-interior">
    <WorkspaceSidebar business={workspace} role={workspace.role} user={{ name: workspace.staffName, email: workspace.staffEmail }} />
    <div id="workspace-content" tabIndex={-1} className="workspace-main">{children}</div>
  </div>;
}

export default function Layout(props: Props) {
  return <Suspense fallback={<p className="loading">Loading workspace…</p>}><WorkspaceLayout {...props} /></Suspense>;
}
