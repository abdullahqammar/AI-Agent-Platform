import { Building2, ChevronsUpDown } from "lucide-react";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { Logout } from "@/components/logout";
import { WorkspaceNavigation } from "@/components/workspace-navigation";

export function WorkspaceSidebar({ business, role, user }: {
  business: { id: string; name: string };
  role: string;
  user: { name: string; email: string };
}) {
  return (
    <aside className="sidebar workspace-sidebar">
      <a className="workspace-skip" href="#workspace-content">Skip to workspace content</a>
      <Brand dark />
      <Link className="workspace-switch" aria-label="Switch workspace" href="/workspaces">
        <Building2 size={20} aria-hidden="true" />
        <div><strong>{business.name}</strong><span>{role}</span></div>
        <ChevronsUpDown className="workspace-switch-icon" size={16} aria-hidden="true" />
      </Link>
      <WorkspaceNavigation businessId={business.id} role={role} />
      <div className="sidebar-account"><strong>{user.name}</strong><span>{user.email}</span><Logout /></div>
    </aside>
  );
}
