import { useEffect, useRef, useState } from "react";
import { invokeBackend } from "../lib/platform";
import { CHECK_LIMITS_MS, failedCheckText, failedSaveText, withTimeout } from "../lib/withTimeout.ts";
import {
  DISABLE_CHOICES,
  INSTALL_HINT,
  PRIORITY_MAX,
  PRIORITY_MIN,
  UNKNOWN_TEXT,
  WINDOWS_HINT,
  agoText,
  barTone,
  billingLabel,
  cooldownLabel,
  disabledLabel,
  expiryLabel,
  freshnessLabel,
  healthLabel,
  healthTone,
  isHelperMissing,
  ledgerText,
  nextPriority,
  parseSmartRouterStatus,
  percentRemaining,
  percentUsed,
  quantityText,
  recentDecisions,
  resetCountdown,
  routeActions,
  settingOn,
  sortAllowances,
  sortProviders,
  summaryCounts,
  summaryText,
  verificationBadge,
  whyNotEligible,
  windowLabel,
  type SmartAllowance,
  type SmartDecision,
  type SmartProvider,
  type SmartRoute,
  type SmartRouterStatus,
  type Tone,
  type Verification,
} from "../lib/smartRouter";

const TONE_TEXT: Record<Tone, string> = {
  good: "text-green-700 dark:text-green-300",
  warn: "text-amber-700 dark:text-amber-300",
  bad: "text-red-700 dark:text-red-300",
  neutral: "text-gray-600 dark:text-gray-400",
};
const BADGE_TEXT: Record<Verification, string> = {
  VERIFIED: TONE_TEXT.good,
  ESTIMATED: TONE_TEXT.warn,
  UNKNOWN: TONE_TEXT.neutral,
};
const BAR_FILL = { ok: "bg-green-600", warn: "bg-amber-500", bad: "bg-red-600", none: "bg-gray-300 dark:bg-gray-600" };
const BUTTON = "rounded-lg border px-3 py-1.5 text-sm disabled:opacity-50";

type Mutation = { command: "smart_router_route_set"; args: Record<string, unknown> } | { command: "smart_router_set_setting"; args: Record<string, unknown> };

// All routing logic and state live in the aos-smart-router helper. This panel only shows its status and
// sends it explicit operator changes; it cannot allow prepaid or pay-as-you-go routes (there is no control for it).
export function SmartRouterPanel() {
  const [data, setData] = useState<SmartRouterStatus | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const latest = useRef(0);

  // A newer refresh supersedes an older one; a failed refresh keeps the last cards on screen.
  async function refresh(ingest: boolean) {
    const run = ++latest.current;
    const current = () => run === latest.current;
    setLoading(true);
    setError("");
    try {
      const raw = await withTimeout(invokeBackend<unknown>("get_smart_router_status", { refresh: ingest }), CHECK_LIMITS_MS.smartRouter);
      const next = parseSmartRouterStatus(raw);
      if (current()) setData(next);
    } catch (e) {
      if (current()) setError(failedCheckText(e));
    } finally {
      if (current()) setLoading(false);
    }
  }
  useEffect(() => { void refresh(false); }, []);

  async function change(key: string, done: string, mutation: Mutation) {
    setBusy(key);
    setError("");
    setMessage("");
    try {
      await withTimeout(invokeBackend(mutation.command, mutation.args), CHECK_LIMITS_MS.smartRouter);
      setMessage(done);
    } catch (e) {
      setError(failedSaveText(e));
      setBusy("");
      return;
    }
    await refresh(false);
    setBusy("");
  }
  const routeSet = (route: SmartRoute, key: string, done: string, args: Record<string, unknown>) =>
    change(`${route.route_id}:${key}`, done, { command: "smart_router_route_set", args: { routeId: route.route_id, ...args } });
  const setSetting = (key: string, value: boolean, done: string) =>
    change(`setting:${key}`, done, { command: "smart_router_set_setting", args: { key, value } });

  const now = new Date();
  const missing = !data && isHelperMissing(error);
  const counts = data ? summaryCounts(data) : null;
  const providers = data ? sortProviders(data.providers) : [];
  const decisions = data ? recentDecisions(data) : [];
  const locked = loading || busy !== "";

  return <section aria-label="Smart Router and Quota Manager" className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold">Smart Router / Quota Manager</h2>
        {data && counts && <p className="text-xs text-gray-500">{summaryText(counts)}{data.generated_at ? ` · updated ${agoText(data.generated_at, now)}` : ""}</p>}
        {data && ledgerText(data) && <p className="break-all text-[11px] text-gray-600 dark:text-gray-400">{ledgerText(data)}</p>}
      </div>
      <button onClick={() => void refresh(true)} disabled={locked} className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50">{loading ? "Checking…" : "Refresh"}</button>
    </div>

    {missing && <div role="alert" className="space-y-2 rounded-xl border border-amber-300 p-4 text-sm dark:border-amber-700">
      <p className="font-medium">aos-smart-router is not installed on this computer.</p>
      <p className="text-gray-600 dark:text-gray-400">{INSTALL_HINT}</p>
      <p className="text-gray-600 dark:text-gray-400">{WINDOWS_HINT}</p>
    </div>}
    {error && !missing && <p role="alert" className="flex flex-wrap items-center gap-3 text-red-600 dark:text-red-300">{error}<button onClick={() => void refresh(false)} className="rounded-lg border px-3 py-1.5 text-sm">Retry</button></p>}
    {message && <p role="status" className="text-sm text-green-700 dark:text-green-300">{message}</p>}
    {loading && !data && !error && <p role="status" className="text-sm text-gray-500">Reading the Smart Router ledger…</p>}

    {data && <>
      <div className="space-y-2 rounded-xl border border-gray-200 p-4 dark:border-gray-700">
        <label className="flex items-center gap-3 text-sm">
          <input type="checkbox" role="switch" checked={data.auto_routing_enabled} disabled={locked}
            aria-label="Auto-routing"
            onChange={(e) => void setSetting("auto_routing_enabled", e.target.checked, e.target.checked ? "Auto-routing turned on." : "Auto-routing turned off.")} />
          <span><span className="font-medium">Auto-routing</span> <span className="text-gray-500">{data.auto_routing_enabled ? "on: clients may ask the router to pick a provider" : "off: the router refuses automatic picks"}</span></span>
        </label>
        <label className="flex items-center gap-3 text-sm">
          <input type="checkbox" role="switch" checked={settingOn(data.settings, "estimated_ok", true)} disabled={locked}
            aria-label="Allow ESTIMATED quota"
            onChange={(e) => void setSetting("estimated_ok", e.target.checked, e.target.checked ? "ESTIMATED quota allowed." : "ESTIMATED quota no longer used.")} />
          <span><span className="font-medium">Allow ESTIMATED quota</span> <span className="text-gray-500">routes whose numbers are estimates rather than provider readings</span></span>
        </label>
        <p className="text-xs text-gray-500">Prepaid and pay-as-you-go routes are never used automatically, and this panel cannot change that. UNKNOWN quota is never shown as a number.</p>
      </div>

      {providers.length === 0 && <p className="text-sm text-gray-500">No providers in the ledger yet. Run <code>aos-smart-router seed</code> to load the catalog, then press Refresh.</p>}
      <div className="grid gap-3 lg:grid-cols-2">{providers.map((p) => <ProviderCard key={p.provider_id} provider={p} now={now} locked={locked} busy={busy} routeSet={routeSet} />)}</div>

      <div role="region" aria-labelledby="smart-router-decisions-heading" className="space-y-2">
        <h3 id="smart-router-decisions-heading" className="font-semibold">Recent decisions</h3>
        {decisions.length === 0 ? <p className="text-sm text-gray-500">No routing decisions recorded yet.</p>
          : <ul className="space-y-2">{decisions.map((d) => <DecisionRow key={d.decision_id || d.ts} decision={d} now={now} />)}</ul>}
      </div>
    </>}
  </section>;
}

function ProviderCard({ provider: p, now, locked, busy, routeSet }: {
  provider: SmartProvider; now: Date; locked: boolean; busy: string;
  routeSet: (route: SmartRoute, key: string, done: string, args: Record<string, unknown>) => Promise<void>;
}) {
  return <article aria-label={`${p.display} routes`} className="space-y-3 rounded-xl border border-gray-200 p-4 dark:border-gray-700">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{p.display}</h3>
      <span className={`rounded-full border px-2 py-0.5 text-xs ${TONE_TEXT[healthTone(p.health)]}`}>{healthLabel(p.health)}</span>
    </div>
    <p className="text-xs text-gray-500">
      {billingLabel(p.billing_type)}{p.classification ? ` · ${p.classification.replace(/_/g, " ")}` : ""}
      {p.integration && p.integration !== "integrated" ? ` · ${p.integration.replace(/_/g, " ")}` : ""}
      {!p.enabled ? " · provider off" : ""}
    </p>
    {p.health_detail && <p className="text-xs text-gray-500">{p.health_detail}</p>}
    <p className="text-xs text-gray-500">{freshnessLabel(p.last_verified_at, p.freshness, now)}</p>
    <ul className="space-y-3">{p.routes.map((r) => <RouteRow key={r.route_id} route={r} now={now} locked={locked} busy={busy} routeSet={routeSet} />)}</ul>
    {p.routes.length === 0 && <p className="text-xs text-gray-500">No routes for this provider.</p>}
  </article>;
}

function RouteRow({ route: r, now, locked, busy, routeSet }: {
  route: SmartRoute; now: Date; locked: boolean; busy: string;
  routeSet: (route: SmartRoute, key: string, done: string, args: Record<string, unknown>) => Promise<void>;
}) {
  const off = disabledLabel(r, now);
  const actions = routeActions(r, now);
  const why = whyNotEligible(r, now);
  const here = (key: string) => busy === `${r.route_id}:${key}`;
  return <li className="space-y-2 rounded-lg border border-gray-100 p-3 dark:border-gray-800">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0"><p className="break-all text-sm font-medium">{r.model_id}</p><p className="break-all text-[11px] text-gray-600 dark:text-gray-400">{r.route_id}</p></div>
      <span className={`rounded-full border px-2 py-0.5 text-xs ${r.eligible ? TONE_TEXT.good : TONE_TEXT.warn}`}>{r.eligible ? "eligible" : off || "not eligible"}</span>
    </div>
    <p className="text-xs text-gray-500">
      {billingLabel(r.billing)} · funding {r.funding_kind.replace(/_/g, " ")} · data {r.data_policy.replace(/_/g, " ")}
      {" · "}<span className={TONE_TEXT[healthTone(r.health.state)]}>{healthLabel(r.health.state)}</span>
      {cooldownLabel(r.health.cooldown_until, now) ? ` · ${cooldownLabel(r.health.cooldown_until, now)}` : ""}
    </p>
    {why && <p className="text-xs text-amber-700 dark:text-amber-300">{why}</p>}
    {r.allowances.length === 0 ? <p className="text-xs text-gray-500">Quota: {UNKNOWN_TEXT}</p>
      : <ul className="space-y-2">{sortAllowances(r.allowances).map((a) => <AllowanceRow key={a.window} allowance={a} now={now} />)}</ul>}
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-gray-500">Priority {r.priority}</span>
      <button className={BUTTON} disabled={locked || r.priority <= PRIORITY_MIN} aria-label={`Lower priority of ${r.model_id}`}
        onClick={() => void routeSet(r, "priority", `Priority of ${r.model_id} lowered.`, { priority: nextPriority(r.priority, "down") })}>{here("priority") ? "…" : "−"}</button>
      <button className={BUTTON} disabled={locked || r.priority >= PRIORITY_MAX} aria-label={`Prefer ${r.model_id}: raise priority`}
        onClick={() => void routeSet(r, "priority", `Priority of ${r.model_id} raised.`, { priority: nextPriority(r.priority, "up") })}>+</button>
      {actions.canEnable && <button className={BUTTON} disabled={locked} aria-label={`Enable ${r.model_id}`}
        onClick={() => void routeSet(r, "enable", `${r.model_id} enabled.`, { enabled: true })}>{here("enable") ? "…" : "Enable"}</button>}
      {actions.canDisable && <>
        <button className={BUTTON} disabled={locked} aria-label={`Disable ${r.model_id}`}
          onClick={() => void routeSet(r, "disable", `${r.model_id} disabled.`, { enabled: false })}>{here("disable") ? "…" : "Disable"}</button>
        {DISABLE_CHOICES.map((c) => <button key={c.seconds} className={BUTTON} disabled={locked} aria-label={`Disable ${r.model_id} for ${c.label}`}
          onClick={() => void routeSet(r, `pause${c.seconds}`, `${r.model_id} paused for ${c.label}.`, { disableForSeconds: c.seconds })}>{here(`pause${c.seconds}`) ? "…" : `Pause ${c.label}`}</button>)}
      </>}
    </div>
    {actions.operator && <div className="space-y-1 rounded-lg border border-amber-300 p-2 text-xs dark:border-amber-700">
      <p className="font-medium text-amber-700 dark:text-amber-300">{actions.operator.text}</p>
      <p className="break-all font-mono text-gray-700 dark:text-gray-300">{actions.operator.command}</p>
    </div>}
  </li>;
}

function AllowanceRow({ allowance: a, now }: { allowance: SmartAllowance; now: Date }) {
  const badge = verificationBadge(a);
  const used = percentUsed(a);
  const left = percentRemaining(a);
  const label = windowLabel(a.window);
  const expiry = expiryLabel(a.subscription_expires_at, now);
  return <li className="space-y-1">
    <div className="flex items-center justify-between gap-2 text-xs">
      <span className="font-medium">{label}</span>
      <span className={BADGE_TEXT[badge]}>{badge}</span>
    </div>
    {badge === "UNKNOWN"
      ? <p className="text-sm text-gray-500">{UNKNOWN_TEXT}</p>
      : <>
          {used !== null && <div role="progressbar" aria-label={`${label} quota used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used)}
            className="h-2 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800"><div className={`h-full ${BAR_FILL[barTone(used)]}`} style={{ width: `${used}%` }} /></div>}
          <p className="text-sm">{quantityText(a)}{left !== null ? ` · ${left}% left` : ""}</p>
        </>}
    <p className="text-[11px] text-gray-500">
      {resetCountdown(a.reset_at, now)}{expiry ? ` · subscription ${expiry}` : ""} · {freshnessLabel(a.last_verified_at, a.freshness, now)}
    </p>
  </li>;
}

function DecisionRow({ decision: d, now }: { decision: SmartDecision; now: Date }) {
  return <li className="rounded-lg border border-gray-200 p-3 text-sm dark:border-gray-700">
    <details>
      <summary className="cursor-pointer">
        <span className="font-medium">{d.chosen_route_id ?? "no route chosen"}</span>
        <span className="text-xs text-gray-500"> · {d.client_id || "unknown client"} · {agoText(d.ts, now)}</span>
      </summary>
      <div className="mt-2 space-y-1">
        <p className="text-xs font-medium">{d.chosen_route_id ? "Why this provider" : "Why nothing was chosen"}</p>
        {d.reasons.length === 0 ? <p className="text-xs text-gray-500">No explanation recorded.</p>
          : <ul className="list-disc space-y-0.5 pl-5 text-xs text-gray-600 dark:text-gray-300">{d.reasons.map((reason, i) => <li key={i}>{reason}</li>)}</ul>}
      </div>
    </details>
  </li>;
}
