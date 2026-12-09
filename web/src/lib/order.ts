/** Display helpers for plans, subscriptions and amounts. */

export function short(value: string, head = 6, tail = 4): string {
  return value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

/** tUSD8 base units (6 decimals) → "5.00". */
export function formatPrice(amount: bigint, decimals = 6): string {
  const whole = amount / 10n ** BigInt(decimals);
  const frac = amount % 10n ** BigInt(decimals);
  return `${whole}.${frac.toString().padStart(decimals, "0").slice(0, 2)}`;
}

/** Period seconds → "30 days", "7 days", "1 hour", "90 days". */
export function formatPeriod(seconds: number | bigint): string {
  const s = Number(seconds);
  if (s % 86400 === 0) {
    const d = s / 86400;
    return `${d} day${d === 1 ? "" : "s"}`;
  }
  if (s % 3600 === 0) {
    const h = s / 3600;
    return `${h} hour${h === 1 ? "" : "s"}`;
  }
  if (s % 60 === 0) return `${s / 60} minutes`;
  return `${s} seconds`;
}

/** Unix timestamp (seconds) → "Jan 5, 2027, 04:05 UTC" (UTC, so everyone sees the same). */
export function formatDate(ts: number | bigint): string {
  const d = new Date(Number(ts) * 1000);
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
    timeZoneName: "short",
  });
}

/** Seconds until `ts` from `now` → "in 12 days", "due now", "3 days ago". */
export function formatDueIn(ts: number | bigint, nowSeconds: number): string {
  const diff = Number(ts) - nowSeconds;
  if (diff <= 0) return "due now";
  const days = Math.floor(diff / 86400);
  if (days >= 1) return `in ${days} day${days === 1 ? "" : "s"}`;
  const hours = Math.floor(diff / 3600);
  if (hours >= 1) return `in ${hours} hour${hours === 1 ? "" : "s"}`;
  return `in ${Math.max(1, Math.floor(diff / 60))} min`;
}

export const GRACE_DAYS = 7;
