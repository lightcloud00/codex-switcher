//! Smart Router / Quota Manager client. All routing logic and state live in the `aos-smart-router`
//! helper (one stdlib-only Python CLI that owns the ledger); this module only runs it with a fixed
//! argv, never through a shell, and relays its JSON. It sees no key, token or CredVault value: the
//! contract (docs/smart-router/SPEC.md) keeps those out of the helper's output, and the status
//! schema is checked before anything reaches the renderer.
//!
//! The UI can enable or disable a route, change its priority, switch auto-routing and the
//! "estimated quota is acceptable" setting. It can never allow prepaid or pay-as-you-go funding:
//! `allow_prepaid` is deliberately absent from the setting whitelist.
use super::api_credits::{run_capture, CaptureError};
use super::provider_access::find_binary;
use serde::Deserialize;
use serde_json::Value;
use std::path::PathBuf;

const STATUS_SCHEMA: &str = "aos.smart-router.status.v1";
const BIN_NAME: &str = "aos-smart-router";
const BIN_ENV: &str = "AOS_SMART_ROUTER_BIN";
const NOT_INSTALLED: &str = "aos-smart-router is not installed on this computer";
const UNEXPECTED: &str = "Smart Router returned an unexpected result";
const TOO_LARGE: &str = "Smart Router returned too much output";
const TIMED_OUT: &str = "Smart Router timed out";
const HELPER_TIMEOUT_SECS: u64 = 15;
const HELPER_OUTPUT_CAP: u64 = 2 * 1024 * 1024;

/// The helper accepts a priority above 0 and at most 100 (`route-set --priority`). The panel offers 0.5
/// to 10, so the client never sends the 0 the helper rejects.
const MIN_PRIORITY: f64 = 0.5;
const MAX_PRIORITY: f64 = 10.0;
const MIN_DISABLE_SECS: u64 = 60;
const MAX_DISABLE_SECS: u64 = 2_592_000;
const MAX_REASON_CHARS: usize = 200;
/// Settings the UI may change. `allow_prepaid` is intentionally not here and never will be.
const SETTING_WHITELIST: [&str; 2] = ["auto_routing_enabled", "estimated_ok"];

/// `^[a-z0-9][a-z0-9._:-]{0,95}$`, checked by hand so the crate needs no regex dependency.
pub fn valid_route_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.is_empty() || bytes.len() > 96 {
        return false;
    }
    let lead = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    lead(bytes[0])
        && bytes[1..]
            .iter()
            .all(|&b| lead(b) || matches!(b, b'.' | b'_' | b':' | b'-'))
}

fn build_route_set_args(
    route_id: &str,
    enabled: Option<bool>,
    priority: Option<f64>,
    disable_for_seconds: Option<u64>,
    reason: Option<&str>,
) -> Result<Vec<String>, String> {
    if !valid_route_id(route_id) {
        return Err("Invalid route id".into());
    }
    if enabled.is_some() && disable_for_seconds.is_some() {
        return Err("Choose either enable/disable or a timed disable, not both".into());
    }
    let mut args = vec!["route-set".to_string(), route_id.to_string()];
    match enabled {
        Some(true) => args.push("--enable".into()),
        Some(false) => args.push("--disable".into()),
        None => {}
    }
    if let Some(p) = priority {
        // NaN and infinities fail `contains`.
        if !(MIN_PRIORITY..=MAX_PRIORITY).contains(&p) {
            return Err(format!(
                "Priority must be between {MIN_PRIORITY} and {MAX_PRIORITY}"
            ));
        }
        args.push(format!("--priority={p}"));
    }
    if let Some(secs) = disable_for_seconds {
        if !(MIN_DISABLE_SECS..=MAX_DISABLE_SECS).contains(&secs) {
            return Err(format!(
                "Disable time must be between {MIN_DISABLE_SECS} and {MAX_DISABLE_SECS} seconds"
            ));
        }
        args.push(format!("--disable-for={secs}"));
    }
    if let Some(text) = reason.map(str::trim).filter(|t| !t.is_empty()) {
        if text.chars().count() > MAX_REASON_CHARS || text.chars().any(char::is_control) {
            return Err("Reason is too long or contains control characters".into());
        }
        // `--reason=TEXT` keeps a leading dash in the text from being read as an option.
        args.push(format!("--reason={text}"));
    }
    if args.len() == 2 {
        return Err("Nothing to change".into());
    }
    Ok(args)
}

fn build_setting_args(key: &str, value: bool) -> Result<Vec<String>, String> {
    if !SETTING_WHITELIST.contains(&key) {
        return Err("That setting cannot be changed here".into());
    }
    Ok(vec![
        "settings".into(),
        "set".into(),
        key.into(),
        if value { "1" } else { "0" }.into(),
    ])
}

/// The explicit override must be an absolute path to an existing file; anything else is ignored and
/// normal discovery (`~/.local/bin`, PATH) applies.
fn resolve_helper(env_value: Option<std::ffi::OsString>) -> Option<PathBuf> {
    env_value
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_file())
        .or_else(|| find_binary(BIN_NAME))
}

fn last_json(stdout: &str) -> Option<Value> {
    stdout
        .lines()
        .rev()
        .find(|l| l.starts_with('{'))
        .and_then(|l| serde_json::from_str(l).ok())
}

/// A helper failure like `{"ok":false,"error":"no_eligible_route"}` becomes one short readable line,
/// but only when the error is a plain slug. Anything else is the fixed generic message, so stray
/// text never reaches the renderer.
fn failure_text(value: &Value) -> String {
    let slug = value["error"].as_str().filter(|e| {
        !e.is_empty()
            && e.len() <= 64
            && e.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    });
    match (value["ok"].as_bool(), slug) {
        (Some(false), Some(s)) => format!("Smart Router: {}", s.replace('_', " ")),
        _ => UNEXPECTED.into(),
    }
}

/// Last JSON line, accepted only with the status schema and a `providers` array.
pub fn parse_smart_router_status(stdout: &str) -> Result<Value, String> {
    let value = last_json(stdout).ok_or(UNEXPECTED)?;
    if value["schema"] == STATUS_SCHEMA && value["providers"].is_array() {
        Ok(value)
    } else {
        Err(failure_text(&value))
    }
}

/// Last JSON line, accepted only as `{"ok":true,...}`.
pub fn parse_smart_router_ack(stdout: &str) -> Result<Value, String> {
    let value = last_json(stdout).ok_or(UNEXPECTED)?;
    if value["ok"] == true {
        Ok(value)
    } else {
        Err(failure_text(&value))
    }
}

/// How to launch the helper. `prefix` exists so tests can run a fake helper script through `/bin/sh`.
struct Helper {
    binary: PathBuf,
    prefix: Vec<String>,
    secs: u64,
    cap: u64,
}

impl Helper {
    fn production(binary: PathBuf) -> Self {
        Self {
            binary,
            prefix: Vec::new(),
            secs: HELPER_TIMEOUT_SECS,
            cap: HELPER_OUTPUT_CAP,
        }
    }

    /// Fixed argv, no stdin, stdout capped, hard deadline with the whole process tree killed.
    async fn run(&self, args: &[String]) -> Result<String, String> {
        let argv: Vec<&str> = self
            .prefix
            .iter()
            .chain(args.iter())
            .map(String::as_str)
            .collect();
        // One byte over the cap tells "exactly at the cap" from "more than the cap".
        match run_capture(self.binary.clone(), &argv, self.secs, self.cap + 1).await {
            Ok((_, out)) if out.len() as u64 > self.cap => Err(TOO_LARGE.into()),
            Ok((_, out)) => Ok(out),
            Err(CaptureError::TimedOut) => Err(TIMED_OUT.into()),
            Err(CaptureError::Failed) => Err(UNEXPECTED.into()),
        }
    }

    async fn status(&self, refresh: bool) -> Result<Value, String> {
        let mut args = vec!["status".to_string(), "--json".into()];
        if refresh {
            args.push("--refresh".into());
        }
        parse_smart_router_status(&self.run(&args).await?)
    }

    async fn mutate(&self, args: Vec<String>) -> Result<Value, String> {
        parse_smart_router_ack(&self.run(&args).await?)
    }
}

fn helper() -> Result<Helper, String> {
    resolve_helper(std::env::var_os(BIN_ENV))
        .map(Helper::production)
        .ok_or_else(|| NOT_INSTALLED.into())
}

/// `refresh` also lets the helper re-read the existing quota exporter files (cheap, rate limited by
/// the helper itself); it never calls a provider API.
#[tauri::command]
pub async fn get_smart_router_status(refresh: Option<bool>) -> Result<Value, String> {
    helper()?.status(refresh.unwrap_or(false)).await
}

#[tauri::command]
pub async fn smart_router_route_set(
    route_id: String,
    enabled: Option<bool>,
    priority: Option<f64>,
    disable_for_seconds: Option<u64>,
    reason: Option<String>,
) -> Result<Value, String> {
    // Validate first: a bad argument fails the same way whether or not the helper is installed.
    let args = build_route_set_args(
        &route_id,
        enabled,
        priority,
        disable_for_seconds,
        reason.as_deref(),
    )?;
    helper()?.mutate(args).await
}

#[tauri::command]
pub async fn smart_router_set_setting(key: String, value: bool) -> Result<Value, String> {
    let args = build_setting_args(&key, value)?;
    helper()?.mutate(args).await
}

/// Payloads for the LAN/browser route in `web.rs` (loopback, same-origin callers only).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusArgs {
    #[serde(default)]
    pub refresh: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteSetArgs {
    #[serde(alias = "route_id")]
    pub route_id: String,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub priority: Option<f64>,
    #[serde(default, alias = "disable_for_seconds")]
    pub disable_for_seconds: Option<u64>,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingArgs {
    pub key: String,
    pub value: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOOD: &str = r#"{"schema":"aos.smart-router.status.v1","providers":[{"provider_id":"deepseek","routes":[]}]}"#;

    #[test]
    fn route_ids_follow_the_contract_pattern() {
        for ok in [
            "a",
            "0",
            "deepseek-v4",
            "openrouter:foo.bar_baz-1",
            &"a".repeat(96),
        ] {
            assert!(valid_route_id(ok), "{ok}");
        }
        for bad in [
            "",
            "-a",
            ".a",
            ":a",
            "_a",
            "A",
            "ab c",
            "a/b",
            "a;b",
            "a$b",
            "a\nb",
            "é",
            &"a".repeat(97),
        ] {
            assert!(!valid_route_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn route_set_builds_a_fixed_argv() {
        let args =
            build_route_set_args("r-1", Some(false), Some(2.5), None, Some("  too slow ")).unwrap();
        assert_eq!(
            args,
            [
                "route-set",
                "r-1",
                "--disable",
                "--priority=2.5",
                "--reason=too slow"
            ]
        );
        let args = build_route_set_args("r-1", None, None, Some(3600), None).unwrap();
        assert_eq!(args, ["route-set", "r-1", "--disable-for=3600"]);
        let args =
            build_route_set_args("r-1", Some(true), Some(0.5), None, Some("-x --enable")).unwrap();
        assert_eq!(
            args,
            [
                "route-set",
                "r-1",
                "--enable",
                "--priority=0.5",
                "--reason=-x --enable"
            ]
        );
    }

    #[test]
    fn route_set_rejects_bad_arguments() {
        let bad = |id: &str, en, pr, df, re: Option<&str>| build_route_set_args(id, en, pr, df, re);
        assert!(bad("Bad Id", Some(true), None, None, None).is_err());
        assert!(bad("r", None, None, None, None).is_err(), "no change");
        assert!(
            bad("r", None, None, None, Some("   ")).is_err(),
            "blank reason is no change"
        );
        // 0 and anything under 0.5 are refused here because the helper itself rejects a priority of 0 or less.
        for p in [
            -0.1,
            0.0,
            0.49,
            10.1,
            f64::NAN,
            f64::INFINITY,
            f64::NEG_INFINITY,
        ] {
            assert!(bad("r", None, Some(p), None, None).is_err(), "{p}");
        }
        assert!(bad("r", None, Some(0.5), None, None).is_ok());
        assert!(bad("r", None, Some(10.0), None, None).is_ok());
        assert_eq!(
            bad("r", None, Some(0.0), None, None).unwrap_err(),
            "Priority must be between 0.5 and 10"
        );
        for d in [0, 59, 2_592_001, u64::MAX] {
            assert!(bad("r", None, None, Some(d), None).is_err(), "{d}");
        }
        assert!(bad("r", None, None, Some(60), None).is_ok());
        assert!(bad("r", None, None, Some(2_592_000), None).is_ok());
        assert!(
            bad("r", Some(true), None, Some(3600), None).is_err(),
            "enable plus timed disable is ambiguous"
        );
        assert!(bad("r", Some(false), None, Some(3600), None).is_err());
        assert!(bad("r", Some(true), None, None, Some("a\nb")).is_err());
        assert!(bad("r", Some(true), None, None, Some(&"x".repeat(201))).is_err());
        assert!(bad("r", Some(true), None, None, Some(&"x".repeat(200))).is_ok());
    }

    #[test]
    fn only_whitelisted_settings_can_change_and_prepaid_never_can() {
        assert_eq!(
            build_setting_args("auto_routing_enabled", true).unwrap(),
            ["settings", "set", "auto_routing_enabled", "1"]
        );
        assert_eq!(
            build_setting_args("estimated_ok", false).unwrap(),
            ["settings", "set", "estimated_ok", "0"]
        );
        for key in [
            "allow_prepaid",
            "max_attempts",
            "estimate_safety",
            "freshness_ttl_s",
            "",
            "auto_routing_enabled ",
            "AUTO_ROUTING_ENABLED",
        ] {
            assert!(build_setting_args(key, true).is_err(), "{key:?}");
        }
    }

    #[test]
    fn helper_override_must_be_an_absolute_existing_file() {
        let here = std::env::current_exe().unwrap();
        assert_eq!(resolve_helper(Some(here.clone().into())), Some(here));
        // A relative or missing override is ignored; discovery decides (and may find nothing).
        assert_ne!(
            resolve_helper(Some("relative/aos-smart-router".into())),
            Some(PathBuf::from("relative/aos-smart-router"))
        );
        assert_ne!(
            resolve_helper(Some("/no/such/aos-smart-router".into())),
            Some(PathBuf::from("/no/such/aos-smart-router"))
        );
    }

    #[test]
    fn status_after_noise_is_accepted_and_the_last_json_line_wins() {
        let v = parse_smart_router_status(&format!("warming up\n{GOOD}\n")).unwrap();
        assert_eq!(v["providers"][0]["provider_id"], "deepseek");
        let out = format!("{GOOD}\n{{\"schema\":\"other\"}}");
        assert_eq!(parse_smart_router_status(&out).unwrap_err(), UNEXPECTED);
    }

    #[test]
    fn the_optional_ledger_block_passes_through_and_may_be_absent() {
        let with = r#"{"schema":"aos.smart-router.status.v1","providers":[],"ledger":{"path":"~/.local/state/aos-smart-router/ledger.sqlite3","host":"mac1","schema_version":1}}"#;
        let v = parse_smart_router_status(with).unwrap();
        assert_eq!(v["ledger"]["host"], "mac1");
        assert_eq!(v["ledger"]["schema_version"], 1);
        // An older helper has no ledger block: still a valid status, and the renderer sees no key.
        let v = parse_smart_router_status(GOOD).unwrap();
        assert!(v.get("ledger").is_none());
    }

    #[test]
    fn wrong_schema_or_shape_is_rejected_with_the_generic_message() {
        for out in [
            r#"{"schema":"aos.smart-router.status.v2","providers":[]}"#,
            r#"{"schema":"aos.smart-router.status.v1","providers":{}}"#,
            r#"{"schema":"aos.smart-router.status.v1"}"#,
            r#"{"providers":[]}"#,
            "{not json",
            "",
            "no json here",
            "  {\"indented\":true}",
        ] {
            assert_eq!(
                parse_smart_router_status(out).unwrap_err(),
                UNEXPECTED,
                "{out:?}"
            );
        }
    }

    #[test]
    fn helper_errors_become_one_short_line_only_for_plain_slugs() {
        assert_eq!(
            parse_smart_router_status(r#"{"ok":false,"error":"ledger_error"}"#).unwrap_err(),
            "Smart Router: ledger error"
        );
        assert_eq!(
            parse_smart_router_ack(r#"{"ok":false,"error":"no_eligible_route","why":[]}"#)
                .unwrap_err(),
            "Smart Router: no eligible route"
        );
        for out in [
            r#"{"ok":false,"error":"Traceback (most recent call last): sk-abc"}"#,
            r#"{"ok":false,"error":""}"#,
            r#"{"ok":false,"error":42}"#,
            r#"{"ok":false}"#,
            r#"{"error":"fine_slug"}"#,
            r#"{"ok":"false","error":"fine_slug"}"#,
        ] {
            assert_eq!(
                parse_smart_router_ack(out).unwrap_err(),
                UNEXPECTED,
                "{out}"
            );
        }
        let long = format!(r#"{{"ok":false,"error":"{}"}}"#, "a".repeat(65));
        assert_eq!(parse_smart_router_ack(&long).unwrap_err(), UNEXPECTED);
    }

    #[test]
    fn ack_needs_ok_true() {
        assert!(parse_smart_router_ack(r#"{"ok":true,"route_id":"r"}"#).is_ok());
        assert!(parse_smart_router_ack(r#"{"ok":"true"}"#).is_err());
        assert!(parse_smart_router_ack("").is_err());
    }

    // --- fake helper script, run through /bin/sh so no exec bit or write/exec race is involved ---

    #[cfg(not(windows))]
    struct Fake {
        dir: PathBuf,
        helper: Helper,
    }

    #[cfg(not(windows))]
    impl Fake {
        fn new(script: &str, secs: u64, cap: u64) -> Self {
            let dir = std::env::temp_dir()
                .join(format!("switcher-smart-router-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&dir).unwrap();
            let path = dir.join("aos-smart-router.sh");
            std::fs::write(&path, script).unwrap();
            let helper = Helper {
                binary: "/bin/sh".into(),
                prefix: vec![path.display().to_string()],
                secs,
                cap,
            };
            Self { dir, helper }
        }
    }

    #[cfg(not(windows))]
    impl Drop for Fake {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[cfg(not(windows))]
    #[tokio::test]
    async fn status_runs_the_helper_with_json_and_optional_refresh() {
        let script = format!(
            "if [ \"$1 $2\" = \"status --json\" ]; then echo 'banner'; echo '{{\"schema\":\"aos.smart-router.status.v1\",\"providers\":[],\"argv\":\"'\"$*\"'\"}}'; else exit 9; fi"
        );
        let fake = Fake::new(&script, 10, 64 * 1024);
        let v = fake.helper.status(false).await.unwrap();
        assert_eq!(v["argv"], "status --json");
        let v = fake.helper.status(true).await.unwrap();
        assert_eq!(v["argv"], "status --json --refresh");
    }

    #[cfg(not(windows))]
    #[tokio::test]
    async fn oversize_output_is_refused_and_exactly_at_the_cap_is_not() {
        let body = r#"{"schema":"aos.smart-router.status.v1","providers":[]}"#;
        let script = format!("echo '{body}'");
        let exact = body.len() as u64 + 1; // the line plus its newline
        let fake = Fake::new(&script, 10, exact);
        assert!(fake.helper.status(false).await.is_ok());
        let fake = Fake::new(&script, 10, exact - 1);
        assert_eq!(fake.helper.status(false).await.unwrap_err(), TOO_LARGE);
        // A helper that never stops writing is cut off at the cap instead of filling memory.
        let fake = Fake::new("yes aaaaaaaaaaaaaaaa", 10, 4096);
        assert_eq!(fake.helper.status(false).await.unwrap_err(), TOO_LARGE);
    }

    #[cfg(not(windows))]
    #[tokio::test]
    async fn a_hung_helper_times_out_at_the_deadline() {
        let fake = Fake::new("exec sleep 30", 1, 1024);
        let started = std::time::Instant::now();
        assert_eq!(fake.helper.status(false).await.unwrap_err(), TIMED_OUT);
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
    }

    #[cfg(not(windows))]
    #[tokio::test]
    async fn missing_binary_garbage_and_wrong_schema_are_generic_failures() {
        let missing = Helper {
            binary: "/no/such/aos-smart-router".into(),
            prefix: vec![],
            secs: 5,
            cap: 1024,
        };
        assert_eq!(missing.status(false).await.unwrap_err(), UNEXPECTED);
        let fake = Fake::new("echo 'Traceback: boom'", 5, 1024);
        assert_eq!(fake.helper.status(false).await.unwrap_err(), UNEXPECTED);
        let fake = Fake::new(
            r#"echo '{"schema":"aos.api-credit-probe.v1","providers":[]}'"#,
            5,
            1024,
        );
        assert_eq!(fake.helper.status(false).await.unwrap_err(), UNEXPECTED);
    }

    #[cfg(not(windows))]
    #[tokio::test]
    async fn helper_failure_json_is_relayed_even_with_a_nonzero_exit() {
        let fake = Fake::new(
            r#"echo '{"ok":false,"error":"auto_routing_disabled"}'; exit 4"#,
            5,
            1024,
        );
        assert_eq!(
            fake.helper.status(false).await.unwrap_err(),
            "Smart Router: auto routing disabled"
        );
        assert_eq!(
            fake.helper
                .mutate(vec!["settings".into()])
                .await
                .unwrap_err(),
            "Smart Router: auto routing disabled"
        );
    }

    /// Arguments are separate argv entries: shell metacharacters in a reason are never interpreted.
    #[cfg(not(windows))]
    #[tokio::test]
    async fn mutations_pass_arguments_without_a_shell() {
        let id = uuid::Uuid::new_v4().to_string();
        let marker = std::env::temp_dir().join(format!("sr-pwned-{}", &id[..8]));
        let script = "printf '{\"ok\":true,\"count\":%s,\"last\":\"%s\"}\\n' \"$#\" \"$*\"";
        let fake = Fake::new(script, 5, 4096);
        let reason = format!(
            "x; touch {} ; $(touch {}) `id` y",
            marker.display(),
            marker.display()
        );
        let args = build_route_set_args("r-1", Some(false), None, None, Some(&reason)).unwrap();
        let v = fake.helper.mutate(args).await.unwrap();
        assert_eq!(v["count"], 4, "route-set, id, --disable, --reason=...");
        assert!(v["last"].as_str().unwrap().contains("$(touch"));
        assert!(!marker.exists(), "a reason was executed by a shell");
    }

    #[test]
    fn web_payloads_accept_camel_and_snake_case() {
        let a: RouteSetArgs = serde_json::from_value(serde_json::json!({
            "routeId": "r-1", "disableForSeconds": 3600
        }))
        .unwrap();
        assert_eq!(
            (a.route_id.as_str(), a.disable_for_seconds),
            ("r-1", Some(3600))
        );
        let a: RouteSetArgs = serde_json::from_value(serde_json::json!({
            "route_id": "r-1", "enabled": true, "priority": 3.0, "reason": null
        }))
        .unwrap();
        assert_eq!(
            (a.enabled, a.priority, a.reason),
            (Some(true), Some(3.0), None)
        );
        assert!(
            serde_json::from_value::<RouteSetArgs>(serde_json::json!({"enabled": true})).is_err()
        );
        assert!(serde_json::from_value::<SettingArgs>(
            serde_json::json!({"key": "estimated_ok", "value": "1"})
        )
        .is_err());
        let s: StatusArgs = serde_json::from_value(serde_json::json!({})).unwrap();
        assert_eq!(s.refresh, None);
    }
}
