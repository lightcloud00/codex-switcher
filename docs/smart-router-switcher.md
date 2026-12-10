# Smart Router panel in Codex Switcher

The panel (`src/components/SmartRouterPanel.tsx`) shows the Smart Router / Quota Manager ledger and sends a
few explicit operator changes to the `aos-smart-router` helper. All routing logic and state live in the helper;
the contract is `docs/smart-router/SPEC.md` in the claudecode-workspace repo (status schema
`aos.smart-router.status.v1`). The panel never sees a key, token or CredVault value.

## What the panel can change

- Auto-routing on/off and "Allow ESTIMATED quota" (the only two whitelisted settings; there is no control
  for prepaid or pay-as-you-go funding and there never will be).
- Priority of a route, 0.5 to 10 in steps of 0.5. The helper accepts a priority above 0 and at most 100, so the
  panel's minimum is 0.5 (`MIN_PRIORITY` in `src-tauri/src/commands/smart_router.rs`, `PRIORITY_MIN` in
  `src/lib/smartRouter.ts`); "Lower" is disabled at the minimum and the Rust side refuses anything under 0.5.
- Disable, pause for 1 h or 24 h, and Enable, for a route someone turned off or paused by hand.

## Routes that need the operator

A route whose health is `payment_blocked`, `auth_failed` or `config_error` is not re-enabled from the panel.
The core requires an operator environment for that, so the panel shows a disabled "Needs operator action" note
instead of an Enable button: verify funding (or re-authenticate, or fix the configuration) first, then run this
on the Mac. The panel renders it as text and never runs it:

```text
AOS_SMART_ROUTER_OPERATOR=1 aos-smart-router route-set <route-id> --enable [--confirm-funding-verified]
```

`--confirm-funding-verified` is only for `payment_blocked`; the panel's text includes it only for that state.

## Reason text

"Why not eligible" uses the router's own reason codes (`router.py`, `evaluate()`): `funding:*`, `privacy:*`,
`capability_missing:*`, `strength_below_difficulty:*`, `context_too_small`, `estimate_margin:*`,
`estimated_not_allowed:*`, `i2_openrouter_requires_free_model`, `quota_unknown`, `quota_exhausted:*`,
`not_integrated:*`, `disabled`, `disabled_until:*`, `cooldown_until:*`, `health:*`, `manual_only`,
`subscription_expired:*`. Each has a plain-English line in `REASON_TEXT` (`src/lib/smartRouter.ts`); a code that
is not listed is shown humanized, never hidden. A test covers every code above.

## Ledger line

When the status JSON carries `"ledger": {"path", "host", "schema_version"}` the panel shows
`Ledger: <path> on <host>` in small text, so you can confirm that Codex and Hermes use one ledger (compare the
line in both). An older helper without that block is fine: the panel falls back to `Ledger on <host>` from the
status `host`, or shows nothing.

## Windows PC

The Mac is the single writer of the ledger (SPEC: `--remote`). The Windows PC has no ledger of its own; it runs
the same helper in remote mode, which forwards every command to the Mac over ssh (`ssh -o BatchMode=yes mac
aos-smart-router ...`). Needs: an ssh alias `mac` that works without a password prompt, Python 3, and a copy of
`scripts/aos-smart-router` plus `scripts/aos_smart_router/` from the claudecode-workspace repo.

The panel finds the helper as `aos-smart-router.cmd` on `PATH` (or in `%APPDATA%\npm`, `~/.local/bin`) or through
`AOS_SMART_ROUTER_BIN` (an absolute path). Wrapper text, saved as `aos-smart-router.cmd`. This is text only: it
is not installed by the app, and it has not been run on the Windows PC from this repo.

```bat
@echo off
rem Forwards every command to the Mac ledger (the Mac is the single writer).
setlocal
set "AOS_SMART_ROUTER_REMOTE=mac"
rem Adjust the path to where the claudecode-workspace scripts folder was copied on this PC.
python "%USERPROFILE%\claudecode-workspace\scripts\aos-smart-router" %*
exit /b %ERRORLEVEL%
```

Operator-only enables (see above) are run on the Mac itself, not through this wrapper.
