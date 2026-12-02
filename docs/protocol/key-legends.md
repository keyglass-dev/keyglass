# Where the keyboard gets its key legends

The built-in `keys-keymap` module supplies base legends and binding markers;
`keys-renderer` composes those with other providers and draws the result.
The following inputs are available without a computer:

| Input | Source on battery |
|---|---|
| The effective keymap, including layer fall-through, key overrides and the source layer for each key | RP2040 QMK/Vial EEPROM → UART `resolved_keys` → `keyboard/resolved_keys`. The Linux display keeps `v2/resolved_keys.json` as a startup cache. It needs neither an exported full keymap nor a Vial read from the daemon to render any active layer. The host `keyboard/keymap` topic is only a legacy/preview fallback; without either source the modules use static ANSI defaults. |
| Tap-dance definitions and combo chords | The current keyframe's QMK/Vial EEPROM → [UART snapshots](uart.md#tap-dances-and-combos-types-7-and-8) → display IPC → retained `keyboard/tap_dances` and `keyboard/combos`. The display stores `v2/tap_dances.json` and `v2/combos.json` for startup only; the next live snapshot replaces the cache. The host sees live tables over the bus mirror, not the startup cache. The daemon's legacy tap-dance Vial read never replaces a live keyboard snapshot. |
| Layer names | Studio or the API edits `PUT /v2/keymap/layer-names`. The daemon saves `layer_names` in its `v2/display_prefs.json` and mirrors the names. The display saves them in its own `v2/display_prefs.json`, keeps them on disconnect, and publishes them again on startup. Setup sync/adopt already includes that file. Names are display metadata; the firmware owns which layers are active, not what they are called. |
| Action slot names, short labels, icons, colors and dispatch location | Setup sync and action assignment sync copy `v2/module_actions.json` to the keyboard. The display loads it at startup and restores it when the live host catalog goes away. Built-ins also have local labels. Local module/media assets must be installed or synced for their icons to show. A host action keeps its known label/art on battery but can't be invoked there; the renderer indicates this for a primary binding. |
| Shift, Caps, Caps Word, Fn/active/default layer, pressed keys and idle state | Firmware key state and local display events. Caps/Num/Scroll Lock LEDs reflect what the USB host last told the firmware, not a keyboard prediction of the host state. The OS modifier style can be configured on the keyboard; otherwise, on a cold start the firmware's saved platform is available through `keyboard/state`. |
| Key positions, parallax, base legend/style settings and time | Local keyframe geometry, local display preferences, synced module configuration, and the keyboard's own clock. Static icons and standard labels are bundled with the modules. |
| Other providers, badges, and rule conditions | Keyboard modules may publish local `keys/providers/#` and `keys/signal` from their own state. A renderer condition on a missing topic does not create or guess a value. |

The computer is still the source of its foreground app/window, active host
profile stack and profile labels/tags, live shortcut packs, physical USB
host availability, and live state for host-side modules (including their
provider overlays). A connected host can supply its current platform and
a fresher action catalog. These add context but are not needed to render
the firmware's own keys. The firmware's active/default layer state remains
the source for selecting which base binding to draw even when host app
linking changed that layer.

## A layer change is one moment

The firmware reports a layer change in its key state and sends the keys
resolved for the new layer right after it, in a separate `resolved_keys`
message. The display publishes them together: a `keyboard/state` whose
active or default layers changed waits for the next resolved keys, which
the firmware always builds after that state. Modules then see the new
layer's faces and conditions (such as `when.layer`) in the same frame,
never the new layer's conditions over the old layer's faces. If the
resolved keys don't arrive within 40 ms (a lost frame), the state is
published anyway. Firmware without QMK state, or that hasn't sent resolved
keys since the display started, isn't waited for. This needs only the
display; the firmware, bridge and protocol are unchanged.

## Mixed versions

UART and display IPC are now 2.1; firmware USB and Vial are unchanged. An
older bridge ignores the new firmware messages and the reserved capability
byte, so a connected daemon can still supply tap dances through Vial. A new
bridge with older firmware receives no new snapshots and still forwards the
existing key-state and resolved-key messages. An older display ignores
new IPC message types. Any of these legacy combinations can still fall back
to the old connected behavior, but offline tap-dance and combo faces need
the new firmware, bridge and display.
