"use client";

import { Bot, Database, LayoutDashboard, MessageCircle, MessageSquare, Users } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

export function WorkspaceNavigation({ businessId, role }: { businessId: string; role: string }) {
  const pathname = usePathname();
  const base = `/workspaces/${businessId}`;
  const owner = role === "Owner";
  const managesAssistants = owner || role === "Assistant manager";
  const items = [
    { label: "Overview", href: `/dashboard?businessId=${businessId}`, path: "/dashboard", icon: LayoutDashboard },
    ...(owner ? [{ label: "WhatsApp", href: base + "/whatsapp", path: base + "/whatsapp", icon: MessageCircle }] : []),
    ...(managesAssistants ? [
      { label: "AI assistants", href: base + "/assistant", path: base + "/assistant", icon: Bot },
      { label: "Business Connect", href: base + "/knowledge", path: base + "/knowledge", icon: Database },
      { label: "Staff handoffs", href: base + "/inbox", path: base + "/inbox", icon: MessageSquare },
    ] : []),
    { label: "Team", href: base + "/team", path: base + "/team", icon: Users },
  ];

  return (
    <nav aria-label="Workspace">
      {items.map(({ label, href, path, icon: Icon }) => {
        const active = pathname === path || pathname.startsWith(path + "/");
        return <Link key={label} href={href} className={active ? "nav-active" : undefined} aria-current={active ? "page" : undefined}>
          <Icon size={18} aria-hidden="true" />{label}
        </Link>;
      })}
    </nav>
  );
}
