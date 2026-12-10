// Pure helpers for the Smart Router / Quota Manager panel. The contract is docs/smart-router/SPEC.md
// (schema aos.smart-router.status.v1). Hard rule from the contract (I3): a quota whose verification is
// UNKNOWN is never turned into a number. Every helper here returns the word UNKNOWN for it, and the
// parser strips any number an upstream bug might have attached to it.

export const STATUS_SCHEMA = "aos.smart-router.status.v1";
export const UNKNOWN_TEXT = "UNKNOWN";

export type Verification = "VERIFIED" | "ESTIMATED" | "UNKNOWN";
export type Freshness = "fresh" | "stale" | "unknown";
export type Billing = "free" | "subscription" | "prepaid" | "paid" | "unknown";

export interface SmartAllowance {
  window: string;
  quota_type: string;
  unit: string;
  total: number | null;
  used: number | null;
  remaining: number | null;
  held: number;
  percent_used: number | null;
  reset_at: string | null;
  subscription_expires_at: string | null;
  verification: Verification;
  source: string;
  last_verified_at: string | null;
  freshness: Freshness;
  pool_id: string;
}

export interface SmartRouteHealth {
  state: string;
  consecutive_failures: number;
  cooldown_until: string | null;
  last_error_class: string | null;
  last_success_at: string | null;
  ewma_success: number | null;
}

export interface SmartRoute {
  route_id: string;
  model_id: string;
  enabled: boolean;
  priority: number;
  disabled_until: string | null;
  eligible: boolean;
  ineligible_reasons: string[];
  funding_kind: string;
  billing: Billing;
  data_policy: string;
  gateway_alias: string | null;
  allowances: SmartAllowance[];
  health: SmartRouteHealth;
}

export interface SmartProvider {
  provider_id: string;
  display: string;
  classification: string;
  integration: string;
  billing_type: Billing;
  enabled: boolean;
  health: string;
  health_detail: string;
  last_verified_at: string | null;
  freshness: Freshness;
  routes: SmartRoute[];
}

export interface SmartDecision {
  decision_id: string;
  ts: string;
  client_id: string;
  chosen_route_id: string | null;
  /** `explain` (from a route call) wins over `reasons` (the status summary) when both exist. */
  reasons: string[];
}

/** Which ledger the numbers come from, so Codex and Hermes can be confirmed to share one. Optional in the status. */
export interface SmartLedgerInfo {
  path: string | null;
  host: string | null;
  schema_version: string | null;
}

export interface SmartRouterStatus {
  schema: string;
  generated_at: string | null;
  host: string | null;
  ledger: SmartLedgerInfo | null;
  auto_routing_enabled: boolean;
  settings: Record<string, unknown>;
  summary: { eligible_routes: number; total_routes: number; blocked_reason_counts: Record<string, number> };
  providers: SmartProvider[];
  recent_decisions: SmartDecision[];
}

const VERIFICATIONS: readonly string[] = ["VERIFIED", "ESTIMATED", "UNKNOWN"];
const FRESHNESS: readonly string[] = ["fresh", "stale", "unknown"];
const BILLING: readonly string[] = ["free", "subscription", "prepaid", "paid", "unknown"];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const oneOf = <T extends string>(v: unknown, allowed: readonly string[], fallback: T): T => (typeof v === "string" && allowed.includes(v) ? (v as T) : fallback);

function parseAllowance(raw: unknown): SmartAllowance | null {
  if (!isObject(raw)) return null;
  const verification = oneOf<Verification>(raw.verification, VERIFICATIONS, "UNKNOWN");
  const known = verification !== "UNKNOWN";
  const total = known ? num(raw.total) : null;
  const used = known ? num(raw.used) : null;
  return {
    window: str(raw.window, "unknown"),
    quota_type: str(raw.quota_type, "unknown"),
    unit: str(raw.unit),
    total,
    used,
    remaining: known ? num(raw.remaining) : null,
    held: num(raw.held) ?? 0,
    percent_used: known ? num(raw.percent_used) : null,
    reset_at: strOrNull(raw.reset_at),
    subscription_expires_at: strOrNull(raw.subscription_expires_at),
    verification,
    source: str(raw.source, "unknown"),
    last_verified_at: strOrNull(raw.last_verified_at),
    freshness: oneOf<Freshness>(raw.freshness, FRESHNESS, "unknown"),
    pool_id: str(raw.pool_id),
  };
}

/** Display text from the helper: control characters dropped, length capped. */
const shown = (v: unknown, max = 200): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return t ? t.slice(0, max) : null;
};

function parseLedger(raw: unknown): SmartLedgerInfo | null {
  if (!isObject(raw)) return null;
  const version = typeof raw.schema_version === "number" && Number.isFinite(raw.schema_version) ? String(raw.schema_version) : shown(raw.schema_version, 20);
  const info = { path: shown(raw.path), host: shown(raw.host, 64), schema_version: version };
  return info.path || info.host || info.schema_version ? info : null;
}

function parseRoute(raw: unknown): SmartRoute | null {
  if (!isObject(raw) || typeof raw.route_id !== "string" || !raw.route_id) return null;
  const health = isObject(raw.health) ? raw.health : {};
  return {
    route_id: raw.route_id,
    model_id: str(raw.model_id, raw.route_id),
    enabled: raw.enabled === true,
    priority: num(raw.priority) ?? 1,
    disabled_until: strOrNull(raw.disabled_until),
    eligible: raw.eligible === true,
    ineligible_reasons: strings(raw.ineligible_reasons),
    funding_kind: str(raw.funding_kind, "unknown"),
    billing: oneOf<Billing>(raw.billing, BILLING, "unknown"),
    data_policy: str(raw.data_policy, "unknown"),
    gateway_alias: strOrNull(raw.gateway_alias),
    allowances: (Array.isArray(raw.allowances) ? raw.allowances : []).map(parseAllowance).filter((a): a is SmartAllowance => a !== null),
    health: {
      state: str(health.state, "ok"),
      consecutive_failures: num(health.consecutive_failures) ?? 0,
      cooldown_until: strOrNull(health.cooldown_until),
      last_error_class: strOrNull(health.last_error_class),
      last_success_at: strOrNull(health.last_success_at),
      ewma_success: num(health.ewma_success),
    },
  };
}

function parseProvider(raw: unknown): SmartProvider | null {
  if (!isObject(raw) || typeof raw.provider_id !== "string" || !raw.provider_id) return null;
  return {
    provider_id: raw.provider_id,
    display: str(raw.display, raw.provider_id),
    classification: str(raw.classification),
    integration: str(raw.integration),
    billing_type: oneOf<Billing>(raw.billing_type, BILLING, "unknown"),
    enabled: raw.enabled !== false,
    health: str(raw.health, "ok"),
    health_detail: str(raw.health_detail),
    last_verified_at: strOrNull(raw.last_verified_at),
    freshness: oneOf<Freshness>(raw.freshness, FRESHNESS, "unknown"),
    routes: (Array.isArray(raw.routes) ? raw.routes : []).map(parseRoute).filter((r): r is SmartRoute => r !== null),
  };
}

function parseDecision(raw: unknown): SmartDecision | null {
  if (!isObject(raw)) return null;
  const explain = strings(raw.explain);
  return {
    decision_id: str(raw.decision_id),
    ts: str(raw.ts),
    client_id: str(raw.client_id),
    chosen_route_id: strOrNull(raw.chosen_route_id),
    reasons: explain.length ? explain : strings(raw.reasons),
  };
}

/** Throws a short fixed message for anything that is not a status.v1 document. */
export function parseSmartRouterStatus(raw: unknown): SmartRouterStatus {
  if (!isObject(raw) || raw.schema !== STATUS_SCHEMA || !Array.isArray(raw.providers)) {
    throw new Error("Smart Router returned an unexpected result");
  }
  const summary = isObject(raw.summary) ? raw.summary : {};
  const blocked: Record<string, number> = {};
  if (isObject(summary.blocked_reason_counts)) {
    for (const [k, v] of Object.entries(summary.blocked_reason_counts)) if (typeof v === "number" && Number.isFinite(v)) blocked[k] = v;
  }
  const providers = raw.providers.map(parseProvider).filter((p): p is SmartProvider => p !== null);
  const routes = providers.flatMap((p) => p.routes);
  return {
    schema: STATUS_SCHEMA,
    generated_at: strOrNull(raw.generated_at),
    host: strOrNull(raw.host),
    ledger: parseLedger(raw.ledger),
    auto_routing_enabled: raw.auto_routing_enabled === true,
    settings: isObject(raw.settings) ? raw.settings : {},
    summary: {
      eligible_routes: num(summary.eligible_routes) ?? routes.filter((r) => r.eligible).length,
      total_routes: num(summary.total_routes) ?? routes.length,
      blocked_reason_counts: blocked,
    },
    providers,
    recent_decisions: (Array.isArray(raw.recent_decisions) ? raw.recent_decisions : []).map(parseDecision).filter((d): d is SmartDecision => d !== null),
  };
}

// ---------- time ----------

function parseTime(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/** "5 min", "3 h 20 min", "2 d 4 h": two units at most, never negative. */
export function durationText(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  if (s < 60) return "under 1 min";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return h > 0 ? `${d} d ${h} h` : `${d} d`;
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`;
  return `${m} min`;
}

export function agoText(iso: string | null, now = new Date()): string {
  const t = parseTime(iso);
  if (t === null) return "time unknown";
  const seconds = (now.getTime() - t) / 1000;
  if (seconds < 60) return "just now";
  return `${durationText(seconds)} ago`;
}

/** What the last check says, never more: stale and never-verified are said out loud. */
export function freshnessLabel(lastVerifiedAt: string | null, freshness: Freshness, now = new Date()): string {
  if (!parseTime(lastVerifiedAt)) return "never verified";
  const ago = agoText(lastVerifiedAt, now);
  if (freshness === "stale") return `stale · verified ${ago}`;
  if (freshness === "unknown") return `freshness unknown · verified ${ago}`;
  return `verified ${ago}`;
}

export function resetCountdown(resetAt: string | null, now = new Date()): string {
  const t = parseTime(resetAt);
  if (t === null) return "no reset time";
  const seconds = (t - now.getTime()) / 1000;
  return seconds <= 0 ? "reset due" : `resets in ${durationText(seconds)}`;
}

/** "retry in 20 min" while a cooldown is running, empty once it has passed or when there is none. */
export function cooldownLabel(until: string | null, now = new Date()): string {
  const t = parseTime(until);
  if (t === null || t <= now.getTime()) return "";
  return `retry in ${durationText((t - now.getTime()) / 1000)}`;
}

/** Subscription expiry: empty when not set, so callers can skip the line. */
export function expiryLabel(expiresAt: string | null, now = new Date()): string {
  const t = parseTime(expiresAt);
  if (t === null) return "";
  const seconds = (t - now.getTime()) / 1000;
  return seconds <= 0 ? `expired ${durationText(-seconds)} ago` : `expires in ${durationText(seconds)}`;
}

export function disabledLabel(route: Pick<SmartRoute, "enabled" | "disabled_until">, now = new Date()): string {
  const t = parseTime(route.disabled_until);
  if (t !== null && t > now.getTime()) return `paused for ${durationText((t - now.getTime()) / 1000)}`;
  return route.enabled ? "" : "disabled";
}

// ---------- allowances ----------

const WINDOW_LABELS: Record<string, string> = {
  minute: "Per minute",
  session5h: "5-hour session",
  day: "Daily",
  week: "Weekly",
  month: "Monthly",
  lifetime: "Lifetime",
  balance: "Balance",
};
const WINDOW_ORDER = ["minute", "session5h", "day", "week", "month", "lifetime", "balance"];

export const windowLabel = (window: string): string => (Object.prototype.hasOwnProperty.call(WINDOW_LABELS, window) ? WINDOW_LABELS[window] : window);

/** Smallest window first, unknown windows last, so the UI order never depends on the helper's. */
export function sortAllowances(list: SmartAllowance[]): SmartAllowance[] {
  const rank = (w: string) => { const i = WINDOW_ORDER.indexOf(w); return i < 0 ? WINDOW_ORDER.length : i; };
  return [...list].sort((a, b) => rank(a.window) - rank(b.window) || a.window.localeCompare(b.window));
}

/** The badge a window wears. A stale VERIFIED reading counts as ESTIMATED (SPEC step 2); a missing number as UNKNOWN. */
export function verificationBadge(a: Pick<SmartAllowance, "verification" | "freshness" | "remaining" | "total">): Verification {
  if (a.verification === "UNKNOWN") return "UNKNOWN";
  if (a.remaining === null && a.total === null) return "UNKNOWN";
  if (a.verification === "VERIFIED" && a.freshness !== "fresh") return "ESTIMATED";
  return a.verification;
}

/** Percent used, 0-100, or null when no honest number exists. */
export function percentUsed(a: Pick<SmartAllowance, "verification" | "total" | "used" | "remaining" | "percent_used">): number | null {
  if (a.verification === "UNKNOWN") return null;
  let p: number | null = a.percent_used;
  if (p === null && a.total !== null && a.total > 0) {
    if (a.used !== null) p = (a.used / a.total) * 100;
    else if (a.remaining !== null) p = ((a.total - a.remaining) / a.total) * 100;
  }
  return p === null ? null : Math.min(100, Math.max(0, p));
}

export const percentRemaining = (a: Parameters<typeof percentUsed>[0]): number | null => {
  const used = percentUsed(a);
  return used === null ? null : Math.round((100 - used) * 10) / 10;
};

/** Green below 75% used, amber to 90%, red above. */
export function barTone(used: number | null): "ok" | "warn" | "bad" | "none" {
  if (used === null) return "none";
  return used >= 90 ? "bad" : used >= 75 ? "warn" : "ok";
}

const isUsd = (unit: string) => unit === "usd" || unit === "USD";

function formatAmount(n: number, unit: string): string {
  const decimals = isUsd(unit) ? 2 : Number.isInteger(n) ? 0 : 1;
  const text = n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return isUsd(unit) ? `$${text}` : text;
}

function unitSuffix(unit: string): string {
  if (!unit || isUsd(unit)) return "";
  return unit === "percent" || unit === "pct" || unit === "%" ? "%" : ` ${unit}`;
}

/** "412 / 1,000 requests", "$12.34 / $50.00", or the word UNKNOWN. */
export function quantityText(a: Pick<SmartAllowance, "verification" | "remaining" | "total" | "unit" | "quota_type">): string {
  if (a.verification === "UNKNOWN") return UNKNOWN_TEXT;
  const unit = a.unit || a.quota_type;
  const suffix = unitSuffix(unit);
  if (a.remaining !== null && a.total !== null) return `${formatAmount(a.remaining, unit)} / ${formatAmount(a.total, unit)}${suffix}`;
  if (a.remaining !== null) return `${formatAmount(a.remaining, unit)}${suffix} left`;
  return UNKNOWN_TEXT;
}

/** One line for a window: "Daily · 41 / 50 requests · 18% used". UNKNOWN never carries a number. */
export function allowanceLine(a: SmartAllowance): string {
  const badge = verificationBadge(a);
  if (badge === "UNKNOWN") return `${windowLabel(a.window)} · ${UNKNOWN_TEXT}`;
  const used = percentUsed(a);
  return `${windowLabel(a.window)} · ${quantityText(a)}${used === null ? "" : ` · ${Math.round(used)}% used`}`;
}

// ---------- providers and routes ----------

export const BILLING_LABELS: Record<Billing, string> = {
  free: "Free",
  subscription: "Subscription-included",
  prepaid: "Prepaid",
  paid: "Paid",
  unknown: "Billing unknown",
};
export const billingLabel = (b: Billing): string => BILLING_LABELS[b] ?? BILLING_LABELS.unknown;

export type Tone = "good" | "warn" | "bad" | "neutral";
const HEALTH_TONE: Record<string, Tone> = {
  ok: "good",
  degraded: "warn",
  cooldown: "warn",
  exhausted: "bad",
  auth_failed: "bad",
  payment_blocked: "bad",
  config_error: "bad",
};
const HEALTH_LABEL: Record<string, string> = {
  ok: "healthy",
  degraded: "degraded",
  cooldown: "cooling down",
  exhausted: "quota exhausted",
  auth_failed: "sign-in failed",
  payment_blocked: "payment blocked",
  config_error: "config error",
};
export const healthTone = (state: string): Tone => HEALTH_TONE[state] ?? "neutral";
export const healthLabel = (state: string): string => HEALTH_LABEL[state] ?? state.replace(/_/g, " ");

// The router's own reason codes (scripts/aos_smart_router/router.py, evaluate()) as plain English. A code is
// "name" or "name:detail"; the detail is passed to the text function. Anything not listed is shown humanized.
const PAYMENT_BLOCKED_TEXT = "payment blocked until funding is verified";
const HEALTH_REASON: Record<string, string> = {
  payment_blocked: PAYMENT_BLOCKED_TEXT,
  auth_failed: "sign-in failed",
  config_error: "configuration error",
  exhausted: "quota used up",
  cooldown: "cooling down after errors",
};
const FUNDING_REASON: Record<string, string> = {
  billing_paid: "paid billing is never used automatically",
  pay_as_you_go: "pay-as-you-go funding is never used automatically",
  topped_up: "prepaid (topped-up) funding is not allowed for automatic use",
  unknown: "how it is funded is unknown",
};
const own = <T>(map: Record<string, T>, key: string): T | undefined => (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined);
const words = (t: string) => t.replace(/_/g, " ");
const inWindow = (detail: string) => (detail ? ` (${windowLabel(detail)})` : "");

/** An ISO time from a reason detail as "2026-12-10 12:20 UTC"; anything else is shown as sent. */
function untilText(detail: string): string {
  const t = Date.parse(detail);
  return Number.isNaN(t) ? detail : `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const REASON_TEXT: Record<string, (detail: string) => string> = {
  i2_openrouter_requires_free_model: () => "OpenRouter routes are only used for :free models",
  not_integrated: (d) => `provider is not connected to a gateway yet${d ? ` (${words(d)})` : ""}`,
  disabled: () => "turned off",
  disabled_until: (d) => `paused until ${untilText(d)}`,
  manual_only: () => "manual use only",
  health: (d) => own(HEALTH_REASON, d) ?? `not healthy (${words(d)})`,
  cooldown_until: (d) => `cooling down until ${untilText(d)}`,
  funding: (d) => own(FUNDING_REASON, d) ?? `funding not allowed for automatic use (${words(d)})`,
  privacy: (d) => `not approved for private repos (data policy ${words(d.replace(/^data_policy_/, ""))})`,
  capability_missing: (d) => `missing a needed capability (${words(d)})`,
  strength_below_difficulty: (d) => {
    const [have, need] = d.split("<");
    return have && need ? `model is too weak for this task (strength ${have}, task needs ${need})` : "model is too weak for this task";
  },
  context_too_small: () => "context window too small for this request",
  subscription_expired: (d) => `subscription expired${inWindow(d)}`,
  quota_exhausted: (d) => `quota used up${inWindow(d)}`,
  estimated_not_allowed: (d) => `quota is only ESTIMATED and estimates are switched off${inWindow(d)}`,
  estimate_margin: (d) => `ESTIMATED quota is too low to trust${inWindow(d)}`,
  quota_unknown: () => `quota is ${UNKNOWN_TEXT}`,
  // Bare health states, as a route or decision may report them without the "health:" prefix.
  payment_blocked: () => PAYMENT_BLOCKED_TEXT,
  auth_failed: () => HEALTH_REASON.auth_failed,
  config_error: () => HEALTH_REASON.config_error,
  cooldown: () => HEALTH_REASON.cooldown,
};

/** A machine reason ("quota_exhausted:day") as plain English; an unknown reason is shown humanized, never hidden. */
export function reasonText(reason: string): string {
  const [code, ...rest] = reason.split(":");
  const detail = rest.join(":").trim();
  const known = own(REASON_TEXT, code);
  if (known) return known(detail);
  return detail ? `${words(code)} (${detail})` : words(code);
}

/** The "why not eligible" sentence for a route; empty when it is eligible. */
export function whyNotEligible(route: Pick<SmartRoute, "eligible" | "ineligible_reasons" | "enabled" | "disabled_until">, now = new Date()): string {
  if (route.eligible) return "";
  const reasons = route.ineligible_reasons.map(reasonText);
  if (!reasons.length) {
    const off = disabledLabel(route, now);
    return off ? `Not eligible: ${off}` : "Not eligible: no reason reported";
  }
  return `Not eligible: ${[...new Set(reasons)].join("; ")}`;
}

/** Eligible first, then higher priority, then id, so the order is stable across refreshes. */
export function sortRoutes(routes: SmartRoute[]): SmartRoute[] {
  return [...routes].sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.priority - a.priority || a.route_id.localeCompare(b.route_id));
}

/** Providers with an eligible route first, then enabled ones, then by display name. */
export function sortProviders(providers: SmartProvider[]): SmartProvider[] {
  const eligible = (p: SmartProvider) => (p.routes.some((r) => r.eligible) ? 1 : 0);
  return [...providers]
    .map((p) => ({ ...p, routes: sortRoutes(p.routes) }))
    .sort((a, b) => eligible(b) - eligible(a) || Number(b.enabled) - Number(a.enabled) || a.display.localeCompare(b.display));
}

export interface SummaryCounts {
  eligibleRoutes: number;
  totalRoutes: number;
  providers: number;
  unknownWindows: number;
  estimatedWindows: number;
  verifiedWindows: number;
  blocked: { reason: string; count: number }[];
}

/** Counts come from the rows themselves, so the summary can never disagree with what the panel shows. */
export function summaryCounts(status: SmartRouterStatus): SummaryCounts {
  const routes = status.providers.flatMap((p) => p.routes);
  const badges = routes.flatMap((r) => r.allowances.map(verificationBadge));
  const blocked = new Map<string, number>();
  for (const r of routes) {
    if (r.eligible) continue;
    for (const reason of r.ineligible_reasons.length ? r.ineligible_reasons : ["no_reason_reported"]) {
      const code = reason.split(":")[0];
      blocked.set(code, (blocked.get(code) ?? 0) + 1);
    }
  }
  return {
    eligibleRoutes: routes.filter((r) => r.eligible).length,
    totalRoutes: routes.length,
    providers: status.providers.length,
    unknownWindows: badges.filter((b) => b === "UNKNOWN").length,
    estimatedWindows: badges.filter((b) => b === "ESTIMATED").length,
    verifiedWindows: badges.filter((b) => b === "VERIFIED").length,
    blocked: [...blocked.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
  };
}

export function summaryText(c: SummaryCounts): string {
  const parts = [`${c.eligibleRoutes} of ${c.totalRoutes} routes eligible`];
  if (c.unknownWindows) parts.push(`${c.unknownWindows} ${UNKNOWN_TEXT} quota window${c.unknownWindows === 1 ? "" : "s"}`);
  if (c.estimatedWindows) parts.push(`${c.estimatedWindows} ESTIMATED`);
  return parts.join(" · ");
}

// ---------- controls ----------

// The helper accepts a priority above 0 and at most 100 (route-set --priority); this panel offers 0.5 to 10,
// so it never sends 0, which the helper rejects.
export const PRIORITY_MIN = 0.5;
export const PRIORITY_MAX = 10;
export const PRIORITY_STEP = 0.5;
export const DISABLE_CHOICES = [
  { label: "1 h", seconds: 3600 },
  { label: "24 h", seconds: 86400 },
] as const;

/** One step up or down, clamped to the range the backend accepts and rounded to one decimal. */
export function nextPriority(current: number, direction: "up" | "down"): number {
  const stepped = current + (direction === "up" ? PRIORITY_STEP : -PRIORITY_STEP);
  return Math.round(Math.min(PRIORITY_MAX, Math.max(PRIORITY_MIN, stepped)) * 10) / 10;
}

/** A setting arrives as a bool or as the ledger's "1"/"0" text; a missing one falls back to the default. */
export function settingOn(settings: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const v = settings[key];
  if (typeof v === "boolean") return v;
  if (v === "1" || v === 1 || v === "true") return true;
  if (v === "0" || v === 0 || v === "false") return false;
  return fallback;
}

/** The helper is not installed (the backend's own message) or could not be found. */
export function isHelperMissing(message: string): boolean {
  return /not installed/i.test(message);
}

export const INSTALL_HINT =
  "Put the aos-smart-router launcher (scripts/aos-smart-router in the claudecode-workspace repo) on your PATH or in ~/.local/bin, or set AOS_SMART_ROUTER_BIN to its absolute path, then press Refresh.";

/** Shown under INSTALL_HINT: the Windows PC has no ledger of its own; the Mac owns it. */
export const WINDOWS_HINT =
  "On the Windows PC the ledger lives on the Mac: set AOS_SMART_ROUTER_REMOTE=mac and put an aos-smart-router.cmd wrapper on PATH (wrapper text in docs/smart-router-switcher.md).";

/** "Ledger: ~/.local/state/aos-smart-router/ledger.sqlite3 on mac1"; empty when the status names neither. */
export function ledgerText(status: Pick<SmartRouterStatus, "host" | "ledger">): string {
  const path = status.ledger?.path ?? null;
  const host = status.ledger?.host ?? status.host;
  if (path) return host ? `Ledger: ${path} on ${host}` : `Ledger: ${path}`;
  return host ? `Ledger on ${host}` : "";
}

// ---------- routes that need the operator ----------

const OPERATOR_STATES = ["payment_blocked", "auth_failed", "config_error"] as const;
export type OperatorState = (typeof OPERATOR_STATES)[number];

/**
 * The health state that stops the panel from re-enabling a route, or null. Funding and sign-in problems
 * are not cleared by a click: the core requires an operator on the Mac to verify them first.
 */
export function operatorBlock(route: Pick<SmartRoute, "health" | "ineligible_reasons">): OperatorState | null {
  const found = OPERATOR_STATES.find((s) => route.health.state === s || route.ineligible_reasons.some((r) => r === s || r === `health:${s}`));
  return found ?? null;
}

const SAFE_ROUTE_ID = /^[a-z0-9][a-z0-9._:-]{0,95}$/;

/** What to run on the Mac. Text only: the panel never runs it. The id is checked so it can be pasted into a shell. */
export function operatorEnableCommand(routeId: string, state: OperatorState): string {
  const id = SAFE_ROUTE_ID.test(routeId) ? routeId : "<route-id>";
  return `AOS_SMART_ROUTER_OPERATOR=1 aos-smart-router route-set ${id} --enable${state === "payment_blocked" ? " --confirm-funding-verified" : ""}`;
}

const OPERATOR_STEP: Record<OperatorState, string> = {
  payment_blocked: "verify funding",
  auth_failed: "re-authenticate",
  config_error: "fix the configuration",
};

/** The note that replaces the Enable button. */
export function operatorActionText(state: OperatorState): string {
  return `Needs operator action: ${OPERATOR_STEP[state]} first, then run on the Mac:`;
}

/** Decisions newest first, at most `limit`. */
export function recentDecisions(status: SmartRouterStatus, limit = 8): SmartDecision[] {
  return [...status.recent_decisions].sort((a, b) => (parseTime(b.ts) ?? 0) - (parseTime(a.ts) ?? 0)).slice(0, limit);
}

export interface RouteActions {
  /** Offer the Enable button: only for a route that was turned off or paused by hand and has no problem to clear. */
  canEnable: boolean;
  /** Offer Disable and the timed pauses. */
  canDisable: boolean;
  /** Instead of Enable for a payment, sign-in or config problem: what the operator does on the Mac. Text only. */
  operator: { state: OperatorState; text: string; command: string } | null;
}

export function routeActions(route: Pick<SmartRoute, "route_id" | "enabled" | "disabled_until" | "health" | "ineligible_reasons">, now = new Date()): RouteActions {
  const off = disabledLabel(route, now);
  const turnedOff = !route.enabled || off.startsWith("paused");
  const state = operatorBlock(route);
  return {
    canEnable: turnedOff && state === null,
    canDisable: !turnedOff,
    operator: state ? { state, text: operatorActionText(state), command: operatorEnableCommand(route.route_id, state) } : null,
  };
}
