import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { failedCheckText, failedSaveText } from "../src/lib/withTimeout.ts";
import {
  agoText,
  allowanceLine,
  barTone,
  billingLabel,
  cooldownLabel,
  disabledLabel,
  durationText,
  expiryLabel,
  freshnessLabel,
  healthLabel,
  healthTone,
  isHelperMissing,
  ledgerText,
  nextPriority,
  operatorBlock,
  operatorEnableCommand,
  PRIORITY_MAX,
  PRIORITY_MIN,
  routeActions,
  WINDOWS_HINT,
  parseSmartRouterStatus,
  percentRemaining,
  percentUsed,
  quantityText,
  reasonText,
  recentDecisions,
  resetCountdown,
  settingOn,
  sortAllowances,
  sortProviders,
  summaryCounts,
  summaryText,
  verificationBadge,
  whyNotEligible,
  type SmartAllowance,
  type SmartRoute,
} from "../src/lib/smartRouter.ts";

const raw = (): any => JSON.parse(readFileSync(new URL("./fixtures/smart-router-status.json", import.meta.url), "utf8"));
const status = () => parseSmartRouterStatus(raw());
const NOW = new Date("2026-12-10T12:00:00Z");
const route = (id: string) => status().providers.flatMap((p) => p.routes).find((r) => r.route_id === id)!;
const allowance = (over: Partial<SmartAllowance> = {}): SmartAllowance => ({
  window: "day", quota_type: "requests", unit: "requests", total: 50, used: 12, remaining: 38, held: 0, percent_used: 24,
  reset_at: null, subscription_expires_at: null, verification: "VERIFIED", source: "provider_api", last_verified_at: "2026-12-10T11:59:00Z",
  freshness: "fresh", pool_id: "p", ...over,
});

test("the fixture parses and keeps every provider and route", () => {
  const s = status();
  assert.equal(s.schema, "aos.smart-router.status.v1");
  assert.equal(s.providers.length, 7);
  assert.equal(s.providers.flatMap((p) => p.routes).length, 9);
  assert.equal(s.auto_routing_enabled, true);
  assert.equal(s.recent_decisions.length, 3);
});

test("a wrong schema, missing providers or a non-object is refused with one fixed message", () => {
  for (const bad of [null, undefined, 3, "x", [], {}, { schema: "aos.smart-router.status.v2", providers: [] }, { schema: "aos.smart-router.status.v1" }, { schema: "aos.smart-router.status.v1", providers: {} }, { schema: "aos.api-credit-probe.v1", providers: [] }]) {
    assert.throws(() => parseSmartRouterStatus(bad), { message: "Smart Router returned an unexpected result" });
  }
});

test("UNKNOWN quota never carries a number, even if the helper sent one", () => {
  // The fixture's Z.ai day window is UNKNOWN but arrives with total 1000000.
  const r = route("zai:glm");
  const a = r.allowances[0];
  assert.equal(a.verification, "UNKNOWN");
  assert.equal(a.total, null);
  assert.equal(a.used, null);
  assert.equal(a.remaining, null);
  assert.equal(a.percent_used, null);
  const forged = raw();
  forged.providers[0].routes[0].allowances[0] = { ...forged.providers[0].routes[0].allowances[0], verification: "UNKNOWN", total: 100, used: 1, remaining: 99, percent_used: 1 };
  const b = parseSmartRouterStatus(forged).providers[0].routes[0].allowances[0];
  assert.deepEqual([b.total, b.used, b.remaining, b.percent_used], [null, null, null, null]);
  assert.equal(quantityText(b), "UNKNOWN");
  assert.equal(allowanceLine(b), "5-hour session · UNKNOWN");
  assert.equal(percentUsed(b), null);
  assert.equal(percentRemaining(b), null);
  assert.equal(barTone(percentUsed(b)), "none");
  assert.equal(verificationBadge(b), "UNKNOWN");
});

test("quantity text uses the unit: requests, tokens, dollars, and an unknown unit is shown as sent", () => {
  assert.equal(quantityText(allowance({ remaining: 412, total: 1000 })), "412 / 1,000 requests");
  assert.equal(quantityText(allowance({ unit: "tokens", remaining: 1500000, total: 2000000 })), "1,500,000 / 2,000,000 tokens");
  assert.equal(quantityText(allowance({ unit: "usd", quota_type: "usd", remaining: 51.95, total: 55.95 })), "$51.95 / $55.95");
  assert.equal(quantityText(allowance({ unit: "percent", remaining: 40, total: 100 })), "40 / 100%");
  assert.equal(quantityText(allowance({ unit: "", quota_type: "credits", remaining: 3, total: 10 })), "3 / 10 credits");
  assert.equal(quantityText(allowance({ remaining: 7, total: null })), "7 requests left");
  assert.equal(quantityText(allowance({ remaining: null, total: null })), "UNKNOWN");
});

test("percent bars: used, remaining, clamping and tone", () => {
  assert.equal(percentUsed(allowance({ percent_used: 24 })), 24);
  assert.equal(percentUsed(allowance({ percent_used: null, used: 25, total: 100 })), 25);
  assert.equal(percentUsed(allowance({ percent_used: null, used: null, total: 200, remaining: 150 })), 25);
  assert.equal(percentUsed(allowance({ percent_used: null, used: null, remaining: null, total: 100 })), null);
  assert.equal(percentUsed(allowance({ percent_used: null, used: 5, total: 0 })), null);
  assert.equal(percentUsed(allowance({ percent_used: 140 })), 100);
  assert.equal(percentUsed(allowance({ percent_used: -3 })), 0);
  assert.equal(percentRemaining(allowance({ percent_used: 18 })), 82);
  assert.equal(percentRemaining(allowance({ percent_used: 33.3 })), 66.7);
  assert.deepEqual([null, 0, 74.9, 75, 89.9, 90, 100].map(barTone), ["none", "ok", "ok", "warn", "warn", "bad", "bad"]);
});

test("badges: VERIFIED, ESTIMATED and UNKNOWN; a stale VERIFIED reading counts as ESTIMATED", () => {
  assert.equal(verificationBadge(allowance()), "VERIFIED");
  assert.equal(verificationBadge(allowance({ freshness: "stale" })), "ESTIMATED");
  assert.equal(verificationBadge(allowance({ freshness: "unknown" })), "ESTIMATED");
  assert.equal(verificationBadge(allowance({ verification: "ESTIMATED", freshness: "unknown" })), "ESTIMATED");
  assert.equal(verificationBadge(allowance({ verification: "UNKNOWN" })), "UNKNOWN");
  assert.equal(verificationBadge(allowance({ remaining: null, total: null })), "UNKNOWN", "no number means UNKNOWN even if labelled VERIFIED");
});

test("an allowance line reads window, amount and percent, or just UNKNOWN", () => {
  assert.equal(allowanceLine(allowance({ window: "week", remaining: 588, total: 1000, used: 412, percent_used: 41.2 })), "Weekly · 588 / 1,000 requests · 41% used");
  assert.equal(allowanceLine(allowance({ verification: "UNKNOWN", total: null, used: null, remaining: null, percent_used: null })), "Daily · UNKNOWN");
  assert.equal(allowanceLine(allowance({ window: "balance", unit: "usd", remaining: 9.5, total: 10, percent_used: 5 })), "Balance · $9.50 / $10.00 · 5% used");
});

test("windows sort smallest first and unknown names go last", () => {
  const order = sortAllowances(["balance", "zzz", "month", "day", "session5h", "week"].map((window) => allowance({ window }))).map((a) => a.window);
  assert.deepEqual(order, ["session5h", "day", "week", "month", "balance", "zzz"]);
});

test("durations and freshness are plain words", () => {
  assert.equal(durationText(30), "under 1 min");
  assert.equal(durationText(5 * 60), "5 min");
  assert.equal(durationText(3 * 3600 + 20 * 60), "3 h 20 min");
  assert.equal(durationText(2 * 3600), "2 h");
  assert.equal(durationText(2 * 86400 + 4 * 3600), "2 d 4 h");
  assert.equal(durationText(86400), "1 d");
  assert.equal(durationText(-50), "under 1 min");
  assert.equal(agoText("2026-12-10T11:59:40Z", NOW), "just now");
  assert.equal(agoText("2026-12-10T11:15:00Z", NOW), "45 min ago");
  assert.equal(agoText("garbage", NOW), "time unknown");
  assert.equal(freshnessLabel("2026-12-10T11:55:00Z", "fresh", NOW), "verified 5 min ago");
  assert.equal(freshnessLabel("2026-12-10T08:00:00Z", "stale", NOW), "stale · verified 4 h ago");
  assert.equal(freshnessLabel("2026-12-10T11:55:00Z", "unknown", NOW), "freshness unknown · verified 5 min ago");
  assert.equal(freshnessLabel(null, "unknown", NOW), "never verified");
  assert.equal(freshnessLabel("nonsense", "fresh", NOW), "never verified");
});

test("reset countdown and subscription expiry", () => {
  assert.equal(resetCountdown("2026-12-10T15:20:00Z", NOW), "resets in 3 h 20 min");
  assert.equal(resetCountdown("2026-12-14T00:00:00Z", NOW), "resets in 3 d 12 h");
  assert.equal(resetCountdown("2026-12-10T11:00:00Z", NOW), "reset due");
  assert.equal(resetCountdown(null, NOW), "no reset time");
  assert.equal(resetCountdown("junk", NOW), "no reset time");
  assert.equal(expiryLabel("2026-12-31T00:00:00Z", NOW), "expires in 20 d 12 h");
  assert.equal(expiryLabel("2026-12-05T00:00:00Z", NOW), "expired 5 d 12 h ago");
  assert.equal(expiryLabel(null, NOW), "");
});

test("a running cooldown says when to retry and a finished one says nothing", () => {
  assert.equal(cooldownLabel("2026-12-10T12:20:00Z", NOW), "retry in 20 min");
  assert.equal(cooldownLabel("2026-12-10T11:59:00Z", NOW), "");
  assert.equal(cooldownLabel(null, NOW), "");
  assert.equal(cooldownLabel("junk", NOW), "");
});

test("billing labels and health words", () => {
  assert.deepEqual((["free", "subscription", "prepaid", "paid", "unknown"] as const).map(billingLabel), ["Free", "Subscription-included", "Prepaid", "Paid", "Billing unknown"]);
  assert.equal(healthLabel("payment_blocked"), "payment blocked");
  assert.equal(healthLabel("cooldown"), "cooling down");
  assert.equal(healthLabel("something_new"), "something new");
  assert.equal(healthTone("ok"), "good");
  assert.equal(healthTone("degraded"), "warn");
  assert.equal(healthTone("auth_failed"), "bad");
  assert.equal(healthTone("something_new"), "neutral");
});

test("why a route is not eligible: the router's real reason codes in plain English", () => {
  assert.equal(whyNotEligible(route("minimax:m3"), NOW), "");
  assert.equal(whyNotEligible(route("openrouter:gpt-5"), NOW), "Not eligible: OpenRouter routes are only used for :free models; pay-as-you-go funding is never used automatically");
  assert.equal(whyNotEligible(route("gemini:2.5-flash"), NOW), "Not eligible: quota used up (Daily)");
  assert.equal(whyNotEligible(route("deepseek:v4-flash"), NOW), "Not eligible: prepaid (topped-up) funding is not allowed for automatic use");
  assert.equal(whyNotEligible(route("kimi:k2"), NOW), "Not eligible: payment blocked until funding is verified");
  assert.equal(whyNotEligible(route("zai:glm"), NOW), "Not eligible: sign-in failed");
  assert.equal(whyNotEligible(route("zai:glm-air"), NOW), "Not eligible: cooling down after errors; paused until 2026-12-10 12:20 UTC");
  assert.equal(whyNotEligible(route("cursor:composer"), NOW), "Not eligible: turned off; provider is not connected to a gateway yet (catalog only)");
  assert.equal(reasonText("brand_new_reason"), "brand new reason");
  assert.equal(reasonText("brand_new_reason:x:y"), "brand new reason (x:y)");
  const bare = { eligible: false, ineligible_reasons: [], enabled: false, disabled_until: null };
  assert.equal(whyNotEligible(bare, NOW), "Not eligible: disabled");
  assert.equal(whyNotEligible({ ...bare, enabled: true }, NOW), "Not eligible: no reason reported");
  assert.equal(whyNotEligible({ ...bare, enabled: true, disabled_until: "2026-12-10T13:00:00Z" }, NOW), "Not eligible: paused for 1 h");
});

test("every reason code evaluate() can emit has its own plain text, and nothing leaks a raw code", () => {
  const cases: Record<string, string> = {
    "i2_openrouter_requires_free_model": "OpenRouter routes are only used for :free models",
    "not_integrated:catalog_only": "provider is not connected to a gateway yet (catalog only)",
    "disabled": "turned off",
    "disabled_until:2026-12-10T12:20:00Z": "paused until 2026-12-10 12:20 UTC",
    "manual_only": "manual use only",
    "health:payment_blocked": "payment blocked until funding is verified",
    "health:auth_failed": "sign-in failed",
    "health:config_error": "configuration error",
    "health:exhausted": "quota used up",
    "health:something_new": "not healthy (something new)",
    "cooldown_until:2026-12-10T12:20:00Z": "cooling down until 2026-12-10 12:20 UTC",
    "funding:billing_paid": "paid billing is never used automatically",
    "funding:pay_as_you_go": "pay-as-you-go funding is never used automatically",
    "funding:topped_up": "prepaid (topped-up) funding is not allowed for automatic use",
    "funding:unknown": "how it is funded is unknown",
    "funding:odd_kind": "funding not allowed for automatic use (odd kind)",
    "privacy:data_policy_public_only": "not approved for private repos (data policy public only)",
    "privacy:data_policy_unknown": "not approved for private repos (data policy unknown)",
    "capability_missing:vision": "missing a needed capability (vision)",
    "strength_below_difficulty:2<4": "model is too weak for this task (strength 2, task needs 4)",
    "strength_below_difficulty": "model is too weak for this task",
    "context_too_small": "context window too small for this request",
    "subscription_expired:month": "subscription expired (Monthly)",
    "quota_exhausted:session5h": "quota used up (5-hour session)",
    "estimated_not_allowed:day": "quota is only ESTIMATED and estimates are switched off (Daily)",
    "estimate_margin:week": "ESTIMATED quota is too low to trust (Weekly)",
    "quota_unknown": "quota is UNKNOWN",
    "payment_blocked": "payment blocked until funding is verified",
    "auth_failed": "sign-in failed",
    "config_error": "configuration error",
    "cooldown": "cooling down after errors",
  };
  for (const [code, text] of Object.entries(cases)) assert.equal(reasonText(code), text, code);
  // Inherited object keys are not reason codes.
  assert.equal(reasonText("constructor"), "constructor");
  assert.equal(reasonText("health:constructor"), "not healthy (constructor)");
  assert.equal(reasonText("funding:toString"), "funding not allowed for automatic use (toString)");
});

test("a paused route says how long, a plainly disabled one says disabled", () => {
  assert.equal(disabledLabel(route("zai:glm-air"), NOW), "paused for 20 min");
  assert.equal(disabledLabel(route("cursor:composer"), NOW), "disabled");
  assert.equal(disabledLabel(route("minimax:m3"), NOW), "");
  assert.equal(disabledLabel({ enabled: true, disabled_until: "2026-12-10T11:00:00Z" }, NOW), "", "an expired pause is not shown");
});

test("providers with an eligible route sort first, then enabled, then by name; routes by eligibility then priority", () => {
  const sorted = sortProviders(status().providers);
  assert.deepEqual(sorted.map((p) => p.provider_id), ["minimax", "openrouter", "deepseek", "gemini", "kimi", "zai", "cursor"]);
  const routes: SmartRoute[] = [
    { ...route("minimax:m3"), route_id: "b", priority: 1, eligible: true },
    { ...route("minimax:m3"), route_id: "a", priority: 1, eligible: true },
    { ...route("minimax:m3"), route_id: "c", priority: 3, eligible: true },
    { ...route("minimax:m3"), route_id: "d", priority: 9, eligible: false },
  ];
  const ids = sortProviders([{ ...status().providers[0], routes }])[0].routes.map((r) => r.route_id);
  assert.deepEqual(ids, ["c", "a", "b", "d"]);
});

test("summary counts come from the rows and name every blocked reason", () => {
  const c = summaryCounts(status());
  assert.equal(c.eligibleRoutes, 2);
  assert.equal(c.totalRoutes, 9);
  assert.equal(c.providers, 7);
  // 10 windows: minimax x2 VERIFIED fresh, qwen ESTIMATED, gpt-5 UNKNOWN, deepseek VERIFIED, gemini VERIFIED,
  // cursor UNKNOWN, kimi VERIFIED but stale -> ESTIMATED, zai glm UNKNOWN, glm-air VERIFIED.
  assert.equal(c.unknownWindows, 3);
  assert.equal(c.estimatedWindows, 2);
  assert.equal(c.verifiedWindows, 5);
  assert.deepEqual(c.blocked[0], { reason: "health", count: 3 });
  assert.deepEqual(c.blocked[1], { reason: "funding", count: 2 });
  assert.ok(c.blocked.some((b) => b.reason === "quota_exhausted" && b.count === 1));
  assert.equal(summaryText(c), "2 of 9 routes eligible · 3 UNKNOWN quota windows · 2 ESTIMATED");
  assert.equal(summaryText({ ...c, unknownWindows: 1, estimatedWindows: 0 }), "2 of 9 routes eligible · 1 UNKNOWN quota window");
});

test("recent decisions keep the explanation, newest first, capped", () => {
  const d = recentDecisions(status(), 2);
  assert.deepEqual(d.map((x) => x.decision_id), ["d-0003", "d-0002"]);
  assert.equal(d[0].chosen_route_id, "minimax:m3");
  assert.equal(d[0].reasons.length, 3);
  const none = recentDecisions(status(), 8).at(-1)!;
  assert.equal(none.chosen_route_id, null);
  assert.deepEqual(none.reasons, ["no eligible route", "gemini:2.5-flash exhausted until reset"]);
  const withExplain = raw();
  withExplain.recent_decisions = [{ decision_id: "x", ts: "2026-12-10T11:00:00Z", client_id: "c", chosen_route_id: "r", reasons: ["old"], explain: ["new"] }];
  assert.deepEqual(parseSmartRouterStatus(withExplain).recent_decisions[0].reasons, ["new"]);
});

test("priority steps by half a point and stays in 0.5 to 10, never reaching the 0 the helper rejects", () => {
  assert.equal(PRIORITY_MIN, 0.5);
  assert.equal(PRIORITY_MAX, 10);
  assert.equal(nextPriority(1, "up"), 1.5);
  assert.equal(nextPriority(1, "down"), 0.5);
  assert.equal(nextPriority(0.5, "down"), 0.5);
  assert.equal(nextPriority(0.2, "down"), 0.5);
  assert.equal(nextPriority(0, "down"), 0.5);
  assert.equal(nextPriority(0, "up"), 0.5);
  assert.equal(nextPriority(9.8, "up"), 10);
  assert.equal(nextPriority(10, "up"), 10);
  assert.equal(nextPriority(0.1 + 0.2, "up"), 0.8);
  // Whatever the starting value, no step ever produces 0 or less.
  for (const start of [0, 0.1, 0.5, 0.7, 1, 10, 50, -3]) for (const d of ["up", "down"] as const) assert.ok(nextPriority(start, d) >= PRIORITY_MIN, `${start} ${d}`);
});

test("settings read bools and the ledger's 1/0 text, with a default for a missing key", () => {
  assert.equal(settingOn({ a: "1" }, "a", false), true);
  assert.equal(settingOn({ a: "0" }, "a", true), false);
  assert.equal(settingOn({ a: true }, "a", false), true);
  assert.equal(settingOn({ a: false }, "a", true), false);
  assert.equal(settingOn({}, "a", true), true);
  assert.equal(settingOn({ a: "weird" }, "a", false), false);
  assert.equal(settingOn(status().settings, "allow_prepaid", true), false);
  assert.equal(settingOn(status().settings, "estimated_ok", false), true);
});

test("the helper-missing message is recognised", () => {
  assert.equal(isHelperMissing("aos-smart-router is not installed on this computer"), true);
  assert.equal(isHelperMissing("Smart Router timed out"), false);
  assert.equal(isHelperMissing("Couldn't check · aos-smart-router is not installed on this computer"), true);
});

test("the helper-missing hint covers the Windows PC: remote to the Mac through a .cmd wrapper", () => {
  assert.match(WINDOWS_HINT, /AOS_SMART_ROUTER_REMOTE=mac/);
  assert.match(WINDOWS_HINT, /aos-smart-router\.cmd/);
  assert.match(WINDOWS_HINT, /docs\/smart-router-switcher\.md/);
});

test("a failed change says it couldn't save, a failed read says it couldn't check", () => {
  assert.equal(failedSaveText(new Error("Smart Router timed out")), "Couldn't save · Smart Router timed out");
  assert.equal(failedSaveText("Error: Smart Router: no eligible route"), "Couldn't save · Smart Router: no eligible route");
  assert.equal(failedSaveText(undefined), "Couldn't save");
  assert.equal(failedCheckText(new Error("Smart Router timed out")), "Couldn't check · Smart Router timed out");
  assert.equal(failedCheckText(null), "Couldn't check");
});

test("a payment, sign-in or config problem never offers Enable: the panel shows the operator command as text", () => {
  for (const [id, state, flag] of [["kimi:k2", "payment_blocked", true], ["zai:glm", "auth_failed", false]] as const) {
    const r = route(id);
    assert.equal(operatorBlock(r), state);
    const a = routeActions({ ...r, enabled: false }, NOW);
    assert.equal(a.canEnable, false, `${id} must not offer Enable`);
    assert.equal(a.canDisable, false);
    assert.match(a.operator!.text, /^Needs operator action: (verify funding|re-authenticate) first, then run on the Mac:$/);
    assert.equal(a.operator!.command, `AOS_SMART_ROUTER_OPERATOR=1 aos-smart-router route-set ${id} --enable${flag ? " --confirm-funding-verified" : ""}`);
    // Still enabled: the pause and disable buttons stay, the note is shown as well, Enable is not.
    const on = routeActions({ ...r, enabled: true }, NOW);
    assert.deepEqual([on.canEnable, on.canDisable, on.operator !== null], [false, true, true]);
  }
  // Paused by hand AND blocked: still no Enable.
  const paused = routeActions({ ...route("kimi:k2"), disabled_until: "2026-12-10T13:00:00Z" }, NOW);
  assert.deepEqual([paused.canEnable, paused.canDisable], [false, false]);
  // The state may arrive only as a reason, with or without the health: prefix.
  for (const reason of ["config_error", "health:config_error"]) {
    const r = { ...route("minimax:m3"), enabled: false, ineligible_reasons: [reason] };
    assert.equal(operatorBlock(r), "config_error");
    assert.equal(routeActions(r, NOW).canEnable, false);
    assert.equal(routeActions(r, NOW).operator!.command, "AOS_SMART_ROUTER_OPERATOR=1 aos-smart-router route-set minimax:m3 --enable");
  }
  // A route someone turned off by hand, with nothing to clear, keeps Enable and shows no note.
  const manual = routeActions(route("cursor:composer"), NOW);
  assert.deepEqual([manual.canEnable, manual.canDisable, manual.operator], [true, false, null]);
  const paused2 = routeActions(route("zai:glm-air"), NOW);
  assert.deepEqual([paused2.canEnable, paused2.canDisable, paused2.operator], [true, false, null]);
  const healthy = routeActions(route("minimax:m3"), NOW);
  assert.deepEqual([healthy.canEnable, healthy.canDisable, healthy.operator], [false, true, null]);
});

test("the operator command only carries a route id that is safe to paste into a shell", () => {
  assert.equal(operatorEnableCommand("a;rm -rf x", "auth_failed"), "AOS_SMART_ROUTER_OPERATOR=1 aos-smart-router route-set <route-id> --enable");
  assert.equal(operatorEnableCommand("$(id)", "payment_blocked"), "AOS_SMART_ROUTER_OPERATOR=1 aos-smart-router route-set <route-id> --enable --confirm-funding-verified");
  assert.equal(operatorEnableCommand("openrouter:foo.bar_baz-1", "config_error"), "AOS_SMART_ROUTER_OPERATOR=1 aos-smart-router route-set openrouter:foo.bar_baz-1 --enable");
});

test("the optional ledger block is parsed, shown as one line and may be absent", () => {
  const s = status();
  assert.deepEqual(s.ledger, { path: "~/.local/state/aos-smart-router/ledger.sqlite3", host: "mac1", schema_version: "1" });
  assert.equal(ledgerText(s), "Ledger: ~/.local/state/aos-smart-router/ledger.sqlite3 on mac1");
  const noLedger = raw();
  delete noLedger.ledger;
  const n = parseSmartRouterStatus(noLedger);
  assert.equal(n.ledger, null);
  assert.equal(ledgerText(n), "Ledger on mac1", "falls back to the status host");
  noLedger.host = null;
  assert.equal(ledgerText(parseSmartRouterStatus(noLedger)), "");
  const odd = raw();
  odd.ledger = { path: "/x/\u0007ledger.sqlite3\n", host: 7, schema_version: "2" };
  const o = parseSmartRouterStatus(odd);
  assert.deepEqual(o.ledger, { path: "/x/ledger.sqlite3", host: null, schema_version: "2" });
  assert.equal(ledgerText(o), "Ledger: /x/ledger.sqlite3 on mac1");
  for (const bad of ["x", 3, [], {}, { path: 1 }]) {
    const b = raw();
    b.ledger = bad;
    assert.equal(parseSmartRouterStatus(b).ledger, null);
  }
  const long = raw();
  long.ledger = { path: "p".repeat(500) };
  assert.equal(parseSmartRouterStatus(long).ledger!.path!.length, 200);
});

test("the parser tolerates missing optional fields and drops rows without ids", () => {
  const s = parseSmartRouterStatus({
    schema: "aos.smart-router.status.v1",
    providers: [{ provider_id: "p", routes: [{ route_id: "r" }, { model_id: "no id" }, 7] }, { display: "no id" }, null],
  });
  assert.equal(s.providers.length, 1);
  assert.equal(s.providers[0].display, "p");
  assert.equal(s.providers[0].routes.length, 1);
  const r = s.providers[0].routes[0];
  assert.deepEqual([r.enabled, r.eligible, r.priority, r.billing, r.allowances.length, r.health.state], [false, false, 1, "unknown", 0, "ok"]);
  assert.deepEqual(s.summary, { eligible_routes: 0, total_routes: 1, blocked_reason_counts: {} });
  assert.equal(s.auto_routing_enabled, false);
});

test("the panel source keeps the accessibility fixes: labelled decisions region, readable route id, no Enable for operator routes", () => {
  const src = readFileSync(new URL("../src/components/SmartRouterPanel.tsx", import.meta.url), "utf8");
  assert.match(src, /role="region" aria-labelledby="smart-router-decisions-heading"/);
  assert.match(src, /<h3 id="smart-router-decisions-heading"/);
  assert.doesNotMatch(src, /(?<!dark:)text-gray-400/, "no light-mode gray-400 text");
  assert.match(src, /failedSaveText\(e\)/);
  // The Enable button is only rendered behind canEnable; the operator command is plain text, not a button handler.
  assert.match(src, /actions\.canEnable && <button/);
  assert.doesNotMatch(src, /operator[^\n]*onClick/);
});
