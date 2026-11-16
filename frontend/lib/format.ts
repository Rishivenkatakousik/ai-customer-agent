const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const integer = new Intl.NumberFormat("en-US");
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export const formatMoney = (value: number) => currency.format(value);
export const formatNumber = (value: number) => integer.format(value);
export const formatCompact = (value: number) => compact.format(value);
export const formatPercent = (ratio: number) => `${(ratio * 100).toFixed(ratio > 0 && ratio < 0.1 ? 1 : 0)}%`;

export function formatDate(value: string | Date, options: Intl.DateTimeFormatOptions = { dateStyle: "medium" }) {
  return new Intl.DateTimeFormat("en-US", options).format(new Date(value));
}

export const formatDateTime = (value: string | Date) =>
  formatDate(value, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export const formatTime = (value: string | Date) => formatDate(value, { hour: "numeric", minute: "2-digit" });

/** "just now", "5 min ago", "3 h ago", "2 days ago", or a date for anything older than a week. */
export function formatRelative(value: string | Date, now = Date.now()) {
  const seconds = Math.round((now - new Date(value).getTime()) / 1000);
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`;
  if (seconds < 7 * 86_400) {
    const days = Math.round(seconds / 86_400);
    return `${days} day${days === 1 ? "" : "s"} ago`;
  }
  return formatDate(value);
}

export function formatDuration(ms: number | null | undefined) {
  if (ms === null || ms === undefined) return "—";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const ACRONYMS: Record<string, string> = { FAQ: "FAQ" };

/** "in_transit" -> "In transit", "ORDER_TRACKING" -> "Order tracking", "FAQ" -> "FAQ" */
export function humanize(value: string) {
  if (ACRONYMS[value]) return ACRONYMS[value];
  const text = value.replace(/_/g, " ").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
