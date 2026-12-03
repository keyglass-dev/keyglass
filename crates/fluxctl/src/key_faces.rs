//! Key faces in words, for `fluxctl keys explain` and `fluxctl keys rules list`.
//!
//! The renderer answers `keys/inspect/request` with the fold for one key: every rule that
//! targets it, in the order they apply (base first, then by order setting, specificity, modules
//! before yours, priority). Each applied step says what it changed (`sets`, `removes`,
//! `blanked`, `started_over`) and why it sits where it does (`base`, `by_user`, `order`,
//! `specificity`, `conditions`). This module turns that into sentences such as
//! "Base: “c” · Your rule “hide letters on layer 0” hid the label · Shortcut hint “Copy”
//! (while Cmd held, more specific) shows on top".
use serde_json::Value;

/// "Cmd", "Ctrl+Shift", or "no modifier" for a renderer modifier mask.
pub fn mod_names(mask: i64) -> String {
    let names: Vec<&str> = [(1, "Ctrl"), (2, "Shift"), (4, "Alt"), (8, "Cmd")]
        .into_iter()
        .filter(|(bit, _)| mask >= 0 && mask & bit != 0)
        .map(|(_, name)| name)
        .collect();
    if names.is_empty() {
        "no modifier".into()
    } else {
        names.join("+")
    }
}

fn quote(s: &str) -> String {
    format!("“{s}”")
}

fn join_and(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

fn corner_name(slot: &str) -> &str {
    match slot {
        "tl" => "top-left",
        "tr" => "top-right",
        "bl" => "bottom-left",
        "br" => "bottom-right",
        other => other,
    }
}

fn part_name(part: &str) -> String {
    if let Some(slot) = part.strip_prefix("corner_") {
        return format!("{} corner", corner_name(slot));
    }
    match part {
        "shifted" => "shifted symbol".into(),
        "color" => "legend color".into(),
        "cd" | "max_cd" => "cooldown".into(),
        "charges" | "max_charges" => "charges".into(),
        other => other.replace('_', " "),
    }
}

fn is_true(v: &Value) -> bool {
    v == &Value::Bool(true)
}

fn text(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.is_empty())
}

/// Who a step is: "Base", "Your rule “hide letters”", "Shortcut hint “Copy”", "mqtt-bridge".
fn who(step: &Value) -> String {
    if is_true(&step["base"]) {
        return "Base".into();
    }
    let label = text(&step["label"]);
    if is_true(&step["by_user"]) {
        let source = step["source"].as_str().unwrap_or("");
        if let Some(name) = text(&step["name"]) {
            return format!("Your rule {}", quote(name));
        }
        if let Some(n) = source.strip_prefix("rules:") {
            return format!("Your rule {n}");
        }
        if source.starts_with("by_key:") {
            return "This key's override".into();
        }
        if source.starts_with("by_action:") {
            return "The override for this action".into();
        }
        return "Your rule".into();
    }
    let id = step["provider"]
        .as_str()
        .unwrap_or("?")
        .trim_start_matches("keys/providers/");
    let named = |what: &str| match label {
        Some(l) => format!("{what} {}", quote(l)),
        None => what.to_string(),
    };
    match id {
        "shortcuts" => named("Shortcut hint"),
        "keymap" => named("Keymap legend"),
        "keymap-bindings" => "Binding markers".into(),
        "keymap-caps" => "Caps Lock badge".into(),
        other => named(other),
    }
}

/// The situational conditions a step waited for, in words ("while Cmd held", "in figma").
fn condition_words(step: &Value) -> Vec<String> {
    let when = |key: &str| {
        let own = &step["when"][key];
        if own.is_null() {
            step["provider_when"][key].clone()
        } else {
            own.clone()
        }
    };
    let mut out = Vec::new();
    for c in step["conditions"].as_array().cloned().unwrap_or_default() {
        let word = match c.as_str().unwrap_or("") {
            "mods" => match step["mods"].as_i64() {
                Some(0) => "while no modifier is held".to_string(),
                Some(m) => format!("while {} held", mod_names(m)),
                None => "while certain modifiers are held".into(),
            },
            "app" => match text(&when("app")) {
                Some(app) => format!("in {app}"),
                None => "in certain apps".into(),
            },
            "held" => match when("held") {
                Value::Bool(true) => "while the key is held".into(),
                Value::Bool(false) => "while the key isn't held".into(),
                v => format!("while {} is held", v.as_str().unwrap_or("a key")),
            },
            "fn" => "while Fn is held".into(),
            "caps" => {
                if is_true(&when("caps")) {
                    "while Caps Lock is on".into()
                } else {
                    "while Caps Lock is off".into()
                }
            }
            "time" => match text(&when("time")) {
                Some(t) => format!("between {}", t.replacen('-', " and ", 1)),
                None => "at certain times".into(),
            },
            "idle" => "after the keyboard is idle".into(),
            "bus" => "while a bus value matches".into(),
            other => format!("while {other}"),
        };
        if !out.contains(&word) {
            out.push(word);
        }
    }
    out
}

/// What an applied step did, in words ("hid the label", "shows “Copy”").
/// `plural` subjects ("Binding markers") take "show" / "add".
fn effect(step: &Value, named_label: bool, on_top: bool, plural: bool) -> String {
    let (shows, adds) = if plural {
        ("show", "add")
    } else {
        ("shows", "adds")
    };
    if is_true(&step["blanked"]) {
        return "blanked the key".into();
    }
    let list = |key: &str| -> Vec<String> {
        step[key]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .filter(|p| p != "shift_case")
                    .collect()
            })
            .unwrap_or_default()
    };
    let sets = list("sets");
    let removes = list("removes");
    let mut bits = Vec::new();
    if is_true(&step["started_over"]) {
        bits.push("replaced the face".to_string());
    }
    let mut rest: Vec<String> = Vec::new();
    for part in &sets {
        match part.as_str() {
            "label" => match text(&step["label"]) {
                Some(_) if named_label => bits.insert(0, shows.into()),
                Some(l) => bits.insert(0, format!("{shows} {}", quote(l))),
                None => rest.push("label".into()),
            },
            "icon" if !sets.iter().any(|p| p == "label") => match text(&step["icon"]) {
                Some(icon) => bits.push(format!("{shows} the {icon} icon")),
                None => rest.push("icon".into()),
            },
            "icon" => {}
            // The color of a legend this step shows is part of showing it.
            "color" if sets.iter().any(|p| p == "label" || p == "icon") => {}
            other => rest.push(part_name(other)),
        }
    }
    if on_top && bits.first().is_some_and(|b| b.starts_with(shows)) {
        bits[0].push_str(" on top");
    }
    if !rest.is_empty() {
        bits.push(format!("{adds} the {}", join_and(&rest)));
    }
    let hidden: Vec<String> = removes
        .iter()
        .filter(|p| matches!(p.as_str(), "label" | "icon" | "image" | "shifted"))
        .map(|p| part_name(p))
        .collect();
    let removed: Vec<String> = removes
        .iter()
        .filter(|p| !matches!(p.as_str(), "label" | "icon" | "image" | "shifted"))
        .map(|p| part_name(p))
        .collect();
    if !hidden.is_empty() {
        bits.push(format!("hid the {}", join_and(&hidden)));
    }
    if !removed.is_empty() {
        bits.push(format!("removed the {}", join_and(&removed)));
    }
    if bits.is_empty() {
        "changed nothing you can see".into()
    } else {
        join_and(&bits)
    }
}

/// One applied step as a phrase: "Your rule 2 (always on top) shows “Pinned”".
fn step_phrase(step: &Value, more_specific: bool, on_top: bool) -> String {
    if is_true(&step["base"]) {
        let shows = match (text(&step["label"]), text(&step["icon"])) {
            (Some(label), _) => quote(label),
            (None, Some(icon)) => format!("the {icon} icon"),
            _ => "nothing".into(),
        };
        return format!("Base: {shows}");
    }
    let who = who(step);
    let mut why = condition_words(step);
    match step["order"].as_str() {
        Some("top") => why.push("always on top".into()),
        Some("bottom") => why.push("always underneath".into()),
        _ if more_specific => why.push("more specific".into()),
        _ => {}
    }
    let named_label =
        text(&step["label"]).is_some() && who.contains(&quote(text(&step["label"]).unwrap()));
    let what = effect(step, named_label, on_top, who == "Binding markers");
    if why.is_empty() {
        format!("{who} {what}")
    } else {
        format!("{who} ({}) {what}", why.join(", "))
    }
}

/// The resolved face in a few words: "shows “Copy” with the copy icon and “Combo” bottom-right".
fn face_words(face: &Value) -> String {
    if face.as_object().is_none_or(|f| f.is_empty()) {
        return "shows nothing".into();
    }
    if is_true(&face["blank"]) {
        return "is blank".into();
    }
    let mut bits = Vec::new();
    if let Some(label) = text(&face["label"]) {
        bits.push(format!("shows {}", quote(label)));
    }
    if let Some(icon) = text(&face["icon"]) {
        bits.push(format!("the {icon} icon"));
    }
    if bits.is_empty() {
        bits.push("has no legend".into());
    }
    if let Some(corners) = face["corners"].as_object() {
        for (slot, item) in corners {
            let what = if let Some(t) = text(&item["text"]) {
                quote(t)
            } else if !item["dot"].is_null() {
                "a dot".into()
            } else if let Some(icon) = text(&item["icon"]) {
                format!("the {icon} icon")
            } else {
                continue;
            };
            bits.push(format!("{what} {}", corner_name(slot)));
        }
    }
    for (part, word) in [
        ("glow", "a glow"),
        ("outline", "an outline"),
        ("backdrop", "a backdrop"),
    ] {
        if !face[part].is_null() {
            bits.push(word.into());
        }
    }
    if is_true(&face["host_unavailable"]) {
        bits.push("dimmed until the computer is connected".into());
    }
    let first = bits.remove(0);
    if bits.is_empty() {
        first
    } else {
        format!("{first} with {}", join_and(&bits))
    }
}

/// `fluxctl keys explain`: the renderer's answer for one key, in words, then step by step.
pub fn explain_text(p: &Value) -> String {
    let mods = p["mods"].as_i64().unwrap_or(0);
    let held = if mods == 0 {
        String::new()
    } else {
        format!(", {} held", mod_names(mods))
    };
    let mut lines = vec![format!(
        "Key {} (layer {}{held}) {}.",
        p["key"],
        p["layer"],
        face_words(&p["face"])
    )];
    let steps = p["steps"].as_array().cloned().unwrap_or_default();
    let applied: Vec<&Value> = steps.iter().filter(|s| is_true(&s["matched"])).collect();
    if applied.is_empty() {
        lines.push("No rule targets this key right now.".into());
    } else if p["fold"].as_str() == Some("specificity") {
        let last_visible = applied.iter().rposition(|s| {
            s["sets"].as_array().is_some_and(|a| !a.is_empty()) || is_true(&s["blanked"])
        });
        let mut below = -1;
        let phrases: Vec<String> = applied
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let spec = s["specificity"].as_i64().unwrap_or(0);
                let more = !is_true(&s["base"]) && below >= 0 && spec > below;
                if !is_true(&s["base"]) {
                    below = below.max(spec);
                }
                step_phrase(s, more, Some(i) == last_visible)
            })
            .collect();
        lines.push(phrases.join(" · "));
    }
    lines.push(
        "Applied in this order (later wins): base, then by order setting, specificity, modules before yours, priority:"
            .into(),
    );
    for st in &steps {
        let place = if is_true(&st["base"]) {
            "base".to_string()
        } else {
            format!(
                "{} s{}{}",
                st["order"].as_str().unwrap_or("auto"),
                st["specificity"].as_i64().unwrap_or(0),
                if is_true(&st["by_user"]) {
                    " yours"
                } else {
                    ""
                }
            )
        };
        let conds = condition_words(st);
        lines.push(format!(
            "  {} {place:<14} {} #{} prio {} {}{}{}",
            if is_true(&st["matched"]) { "✓" } else { "·" },
            st["provider"].as_str().unwrap_or("?"),
            st["rule"],
            st["priority"],
            st["mode"].as_str().unwrap_or(""),
            if conds.is_empty() {
                String::new()
            } else {
                format!("  ({})", conds.join(", "))
            },
            st["skipped"]
                .as_str()
                .map(|w| format!("  (skipped: {w})"))
                .unwrap_or_default(),
        ));
    }
    lines.push(format!("  face: {}", p["face"]));
    if !p["signal"].is_null() {
        lines.push(format!("  signal active: {}", p["signal"]));
    }
    lines.join("\n")
}

/// `--order` and the rules list: "always on top" / "always underneath", or nothing (automatic).
pub fn order_words(order: &str) -> Option<&'static str> {
    match order {
        "top" => Some("always on top"),
        "bottom" => Some("always underneath"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The renderer's answer for C on Scott's keyboard while Cmd is held.
    fn scotts_c() -> Value {
        json!({
            "key": 63, "layer": 0, "mods": 8, "fold": "specificity",
            "face": {"label": "Copy", "icon": "copy", "color": "#5ce1ff",
                     "corners": {"br": {"text": "Combo"}}},
            "steps": [
                {"provider":"keys/providers/keymap","rule":40,"priority":10,"mode":"replace",
                 "matched":true,"base":true,"order":"auto","specificity":0,"label":"c",
                 "sets":["label","shift_case"]},
                {"provider":"keys/providers/keymap-bindings","rule":2,"priority":90,"mode":"patch",
                 "matched":true,"order":"auto","specificity":0,"sets":["corner_br"]},
                {"provider":"keys/providers/custom","rule":3,"priority":111,"mode":"patch",
                 "matched":true,"by_user":true,"order":"auto","specificity":0,"source":"rules:1",
                 "name":"hide letters on layer 0","hide":"legend","when":{"layer":0},
                 "removes":["label","shift_case"]},
                {"provider":"keys/providers/shortcuts","rule":1,"priority":30,"mode":"patch",
                 "matched":true,"order":"auto","specificity":1,"conditions":["mods"],"mods":8,
                 "label":"Copy","icon":"copy","sets":["color","icon","label"]},
                {"provider":"keys/providers/shortcuts","rule":9,"priority":30,"mode":"patch",
                 "matched":false,"order":"auto","specificity":1,"conditions":["mods"],"mods":9,
                 "label":"Copy Style","skipped":"modifiers"}
            ]
        })
    }

    #[test]
    fn explains_the_fold_in_the_order_it_applies() {
        let out = explain_text(&scotts_c());
        let lines: Vec<&str> = out.lines().collect();
        assert_eq!(
            lines[0],
            "Key 63 (layer 0, Cmd held) shows “Copy” with the copy icon and “Combo” bottom-right."
        );
        assert_eq!(
            lines[1],
            "Base: “c” · Binding markers add the bottom-right corner · Your rule “hide letters on layer 0” hid the label · Shortcut hint “Copy” (while Cmd held, more specific) shows on top"
        );
        assert!(out.contains("· auto s1        keys/providers/shortcuts #9 prio 30 patch  (while Ctrl+Cmd held)  (skipped: modifiers)"), "{out}");
    }

    #[test]
    fn says_when_an_order_setting_put_a_rule_on_top() {
        let p = json!({
            "key": 65, "layer": 0, "mods": 8, "fold": "specificity", "face": {"label": "Pinned"},
            "steps": [
                {"provider":"keys/providers/keymap","rule":1,"priority":10,"mode":"replace",
                 "matched":true,"base":true,"specificity":0,"label":"b","sets":["label"]},
                {"provider":"keys/providers/custom","rule":2,"priority":112,"mode":"patch",
                 "matched":true,"by_user":true,"order":"auto","specificity":1,"conditions":["mods"],
                 "mods":8,"source":"rules:2","label":"X","sets":["label"]},
                {"provider":"keys/providers/custom","rule":1,"priority":111,"mode":"patch",
                 "matched":true,"by_user":true,"order":"top","specificity":0,"source":"rules:1",
                 "label":"Pinned","sets":["label"]}
            ]
        });
        let out = explain_text(&p);
        assert_eq!(
            out.lines().nth(1).unwrap(),
            "Base: “b” · Your rule 2 (while Cmd held) shows “X” · Your rule 1 (always on top) shows “Pinned” on top"
        );
    }

    #[test]
    fn names_modifier_masks() {
        assert_eq!(mod_names(8), "Cmd");
        assert_eq!(mod_names(3), "Ctrl+Shift");
        assert_eq!(mod_names(0), "no modifier");
    }
}
