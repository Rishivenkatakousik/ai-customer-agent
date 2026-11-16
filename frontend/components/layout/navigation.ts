import {
  BarChart3,
  BookOpen,
  LayoutDashboard,
  MessageSquare,
  MessagesSquare,
  Package,
  Ticket,
  Users,
  type LucideIcon,
} from "lucide-react";

export type NavItem = { href: string; label: string; icon: LucideIcon; exact?: boolean };
export type Area = "customer" | "admin";

export const CUSTOMER_NAV: NavItem[] = [
  { href: "/dashboard", label: "Home", icon: LayoutDashboard },
  { href: "/chat", label: "Support chat", icon: MessageSquare },
  { href: "/orders", label: "Orders", icon: Package },
  { href: "/tickets", label: "Tickets", icon: Ticket },
];

export const ADMIN_NAV: NavItem[] = [
  { href: "/admin", label: "Overview", icon: LayoutDashboard, exact: true },
  { href: "/admin/conversations", label: "Conversations", icon: MessagesSquare },
  { href: "/admin/tickets", label: "Tickets", icon: Ticket },
  { href: "/admin/customers", label: "Customers", icon: Users },
  { href: "/admin/knowledge", label: "Knowledge base", icon: BookOpen },
  { href: "/admin/metrics", label: "Agent performance", icon: BarChart3 },
];

export const AREAS: Record<Area, { label: string; nav: NavItem[] }> = {
  customer: { label: "Customer support", nav: CUSTOMER_NAV },
  admin: { label: "Support admin", nav: ADMIN_NAV },
};
