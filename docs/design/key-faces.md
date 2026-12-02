# Key Faces: rules, parts, conditions and signals

Every key has a small screen under it. `keys-renderer` decides what each screen shows. It does that from declarative **rules** that modules (and the user, through Custom Legends) publish on `keys/providers/<id>`. This document describes the vocabulary those rules speak.

## Principles

- **Centered or inset by default.** Anything drawn at a keycap's edge makes parallax and viewing-angle offsets obvious. Every part is drawn around the key's visual center, or inset from the edge. Edge styles exist only as explicit opt-ins (`tile_bg`, `cd_style = "curtain"`, `progress_style = "edge"`, `shape = "edge"`).
- **Rules describe what you want, not how to draw it.** A module never draws on keys directly. It says "F2 glows gold while the bedroom is Dim", and the renderer owns layout, layering, transitions and performance.
- **One vocabulary for modules and people.** Custom Legends (the user's own rules, edited in Studio or with `fluxctl`) uses the same rule shape as modules. Anything a module can show, a person can show.
- **Transitions are free.** Glow, outline and backdrop fade between states. Nothing pops unless it asks to.

## Rule shape

```lua
{
  -- Which keys (any one of these):
  key = "KC_F2" | 3,                  -- a physical key (ANSI position name or index)
  keys = { "KC_F1", "KC_F2", 5 },     -- several
  group = "fkeys",                    -- named group (see below)
  action = "mqtt-bridge.scene_on",    -- wherever that action is bound on the active layer

  mode = "replace" | "patch" | "badge" | "hide",   -- default from the provider
  priority = 80,                      -- default from the provider; orders rules of equal specificity
  order = "top" | "bottom",           -- default from the provider; absent = automatic (see below)
  mods = 8,                           -- only while exactly these modifiers are held (1 Ctrl, 2 Shift, 4 Alt, 8 Cmd; 0 = none)
  when = { ... },                     -- conditions (see below)

  -- Parts (all optional):
  label = "Dim", shifted = "!", icon = "brightness", image = "media://x.png", color = "#ffd166",
  hide = "legend" | "all",            -- patch shorthand: drop the main legend (label, shifted, icon, image) or everything
  glow = true | 0.6 | { strength, color, pulse },
  outline = true | { color, shape = "ring" | "window" | "edge", width, pulse },
  backdrop = "#1a2b3c" | { color, alpha, shape = "window" | "edge", pulse },
  corners = { tl = "2x", tr = { dot = true }, bl = { icon = "star" }, br = { text = "9", color = "#f00" } },
  sub = "21°", toggled = true,        -- shorthands for the top-right corner
  cd = 3.2, max_cd = 8, cd_style = "clock" | "curtain",
  charges = 2, max_charges = 3, progress_style = "ring" | "edge",
  ult_pct = 62,
  tile_bg = true,                     -- opt-in full-keycap frame
}
```

### How a face is decided

A face is a function of one moment. For each key, the renderer starts from the key's **base**
information and then applies, one after another, every rule whose conditions hold right now.
Each rule edits the face so far, so a later rule wins where two touch the same part:

- `replace` starts the face over with exactly what it says.
- `patch` edits the face so far. Omitted fields inherit, `false` clears one, and a supplied field replaces that field. `corners` merge slot by slot. Setting `icon` clears an inherited `image` and vice versa. `hide = "legend"` drops label, shifted symbol, icon and image, and keeps corners, effects and cooldowns. `hide = "all"` blanks the key.
- `badge` puts a dot in one corner slot (`corner = "tl" | "tr" | "bl" | "br"`, default `tr`).
- `hide` blanks the key. A blank key also suppresses signals while it wins.

The order the rules apply in is:

1. **Base.** Rules from a provider that says `base = true` come first, by priority. That's the keymap's legend (`keys-keymap`): what the key does on the current layer.
2. **Every other rule**, sorted by, in turn:
   1. **Its order setting.** `order = "bottom"` ("Always underneath") rules go first, then automatic ones, then `order = "top"` ("Always on top"). It's per rule, or per provider. Underneath is still above the base.
   2. **Specificity**: how many *situational* conditions the rule waits for. A rule that waits for more of the moment applies after, so it wins over a broader one.
   3. **Whose it is.** At equal specificity, the person's own rules (`keys/providers/custom`, Custom Legends) apply after modules' rules.
   4. **Priority**, then provider topic, then the rule's position. Among the person's rules that's their order in the list: later rows win.

**Specificity** counts one for each of these on the rule *and* on its provider's `when`:
`mods` (any value, including `0` = "nothing held"), `held`, `fn`, `app` (when not empty), `caps`,
`time`, `idle_ms`, and each `bus` condition. `layer`, `profile` and `host` don't count: they are
the rule's scope, not the moment. So "hide letters on layer 0" is as broad as a rule can be on
layer 0, and "while Cmd is held, show Copy on C" (specificity 1) applies over it. A Figma pack's
hint (`mods` plus the provider's `app`, specificity 2) applies over a person's rule that only waits
for Cmd (1), and a person's rule for Figma while Cmd is held (2) applies over the Figma hint.

**Priority still works within a tier.** Third-party modules that publish `priority` keep the
relative order they had among rules of the same specificity, so a game deck at 50 still sits over
a module face at 40, and a module's Cmd rule at 120 still sits over the shortcut hints (30). What
changed in keys-renderer 3.0 is that priority no longer crosses specificity: a broad face at 500
is under a narrower hint at 30, and the person's own rules are above every module's rules of the
same specificity whatever their priority. We chose this over keeping priority first because
priority numbers can't express "narrower beats broader" without everyone agreeing on bands, and the
person's broad rules (the old user band, 100+) would then hide every hint.

Predicting a key, then, takes three questions: what's the base, which rules hold right now, and
for each pair that touch the same part, which is pinned, which is more specific, and whose is it.
For example, Scott hides letters on layer 0 and has macOS shortcut hints. At rest, C shows its
binding's markers and no letter: base "c", the binding marker adds its corner, his rule hides the
label. While Cmd is held, the hint (specificity 1) applies after his rule (0): "Copy" shows on top,
corner and all. Releasing Cmd, the hint no longer holds, and C is blank again.

### Hints: what a key does while a modifier is held

A rule with `mods` is a hint: it says what the key does while exactly those modifiers are held. Its
`mods` condition makes it more specific than any rule that doesn't wait for modifiers, so it
applies over them, including a person's `hide = "legend"` or `hide = "all"`. Nothing treats hints
specially. To keep a hint off a key, use a rule that's at least as specific (a person's own rule
with the same `mods` wins ties), or set `order = "top"`.

Publish hints as `patch` rules that set `label`/`icon` and clear what mustn't mix with them
(`shifted = false`, `image = false`, `shift_case = false`), as `keys-shortcuts` does. Then they keep
the key's binding markers and the person's glows and backdrops. A `replace` starts the face over,
markers included, while its conditions hold.

The shortcut hints come from the host's pack for the app in front (`host/app/shortcuts`). The pack
says its `scope`: `"app"` for a pack chosen for the app (or by the active profile), `"os"` for the
platform's generic shortcuts. `keys-shortcuts` adds the app condition only to app packs: generic
OS hints are true in every app, so they're as specific as a person's "while Cmd is held" rule, and
the person's rule wins. Older hosts don't send `scope`; their generic packs are `macos.json` and
`windows.json`.

Bands in use: keymap legends 10 (base), shortcuts 30, module faces around 40–80, **binding
markers 90** (layer-tap `L2`, mod-tap modifier icons, combo markers, published by `keys-keymap` as
their own patch so module faces of the same specificity don't hide them), and Custom Legends 100+.

### Groups

`all`, `fkeys` (F1–F12), `numbers` (number row), `letters`, `home_row` (A–; ), `mods` (Shift/Ctrl/Alt/Cmd/Fn), `arrows`, `nav` (Ins/Home/PgUp/PgDn/End/Del), `row:N` (physical rows 0–5).

### Conditions (`when`)

All listed conditions must hold.

| Condition | Meaning |
|---|---|
| `app = "obs,zoom"` | foreground app matches any of these |
| `profile = "Gaming"` | active profile matches |
| `layer = 0` | top active layer (it changes together with the keys resolved for that layer, never a frame before them) |
| `fn = true` | Fn held |
| `held = true` | this key is held down |
| `held = "KC_LSFT"` | that key is held |
| `caps = true` | Caps Lock on |
| `host = true` | a computer is connected |
| `idle_ms = { gt = 60000 }` | keyboard idle |
| `time = "22:00-06:00"` | local wall-clock range |
| `bus = { topic, path, eq / ne / gt / lt / gte / lte / ["in"] / exists / contains }` | a retained bus value; `path` is a dot path into the JSON payload |

`bus` may also be a list (all must hold). The renderer subscribes to exactly the topics conditions mention, and unsubscribes when no rule mentions them any more (at most 32, and no wildcards), so values from the computer arrive on the keyboard automatically. A topic with no value is *unavailable*. Every operator then fails except `exists = false`.

## Signals: momentary looks

Some things are events, not states: a notification, a build failing, a timer ending. Anything can publish on `keys/signal` (not retained):

```json
{ "keys": ["KC_F5"], "set": { "glow": { "color": "#ff5c7c", "pulse": true } }, "duration_ms": 3000 }
```

Signals are effects only: `glow` and `outline`. The legend never changes, so the cached legend layer isn't redrawn. The newest signal on a key wins. Re-sending an `id` refreshes its deadline, and `{ "id": ..., "clear": true }` ends it. Durations are capped at 60 s and active signals at 48. When a signal ends, the key shows whatever its rules say *now*, fading back. Selectors are the same as for rules (`key`, `keys`, `group`, `action`). For something that is a state, like MQTT "pending" or "offline", use a rule condition, not a signal.

`fluxctl keys signal F5 --outline --pulse --color '#ff5c7c'` sends one.

## Explain

Publish `keys/inspect/request` `{ "key": "F2", "request_id": "x" }`. The renderer answers on `keys/inspect/result` with `fold = "specificity"` and every rule that targets the key, in the order they apply. Each step names the provider, rule, priority and mode, whether it matched, and why not if it didn't. It also says where it sits: `base`, `by_user`, `order`, `specificity` and the situational `conditions` it counted (`mods`, `held`, `fn`, `app`, `caps`, `time`, `idle`, `bus`), with the rule's `mods`, `when`, `provider_when`, `label` and `icon` to name it. An applied step says what it did to the face so far: `sets` (parts it showed or changed), `removes` (parts it took away; corners as `corner_tl`…`corner_br`), `blanked`, and `started_over` for a `replace`. The answer also includes the resolved face and any active signal.

`fluxctl keys explain C` and Studio's "Why does C look like this?" say it in these terms, for example: *Base: “c” · Binding markers add the bottom-right corner · Your rule “hide letters on layer 0” hid the label · Shortcut hint “Copy” (while Cmd is held, more specific) shows on top.*

## Custom Legends (the user's rules)

The `keys-custom` module is now **Custom Legends**. Its `rules` list holds the user's rules in friendly fields:

| Field | Meaning |
|---|---|
| `keys` | `F1-F4`, `Esc, a, 1, comma`, a group name, `row:N`, `#N` (physical index), or `action:<id>`; comma-separated |
| `layer` / `app` / `held` / `caps` / `time` / `idle_seconds` | conditions |
| `mods` | only while exactly these modifiers are held: `cmd`, `ctrl+shift`, … or `none`. An unknown name never matches. |
| `order` | `auto` (default: more specific wins), `top` (always on top) or `bottom` (always underneath) |
| `condition_topic`, `condition_path`, `condition_op`, `condition_value` | a `bus` condition |
| `hide` | `legend` or `all` |
| `label`, `icon`, `color` | the legend |
| `glow` (`soft`, `subtle`, `pulse`) + `glow_color` | effects |
| `outline` (`ring`, `window`, `edge`) + `outline_color` | effects |
| `backdrop` | effect color |
| `corner_tl` … `corner_br` | text, `dot`, `icon:<name>`, or `none` to clear |

You can edit them three ways, all on the same data:
- **Studio:** the Keycaps tab.
- **CLI:** `fluxctl keys rules list|add|remove|enable|disable|move|order` (`add --mods cmd --order top`, `order 3 bottom`).
- **Raw config:** `fluxctl modules config keys-custom --set rules='[...]'`.

Per-key and per-action overrides from the Keycaps tab keep working, as patches at the bottom of the user band (unconditional, automatic order). That's a behavior change from replacing the face: binding markers now stay, and `bg`/`border` now draw as an inset backdrop and outline.

## Performance

- Legends and corners are a cached 2D layer. The renderer redraws it only when providers, held keys, modifiers, layer, app, conditions or signals change. Glow, outline pulses and fades are GPU passes every frame and don't invalidate the cache.
- Conditions are re-evaluated on the events that can change them: provider changes, bus values they watch, layer, modifiers, app, and held keys (only when some rule uses `held`). Time and idle conditions are re-checked once a second, only while some rule uses them.
