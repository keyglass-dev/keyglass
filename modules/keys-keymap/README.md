# Base Keymap Legends

`v2.3.0` · **Core Built-In** · Sandboxed Lua (runs on keyboard)

![Base Keymap Legends preview](preview.png)

Shows the binding the firmware actually resolved for each position, including through transparent layers. Letters and symbols follow Shift and Caps Lock. Lock-screen shortcuts show a padlock on the OS where they lock the screen (Ctrl+Cmd+Q on macOS, Win+L on Windows); on the other OS the face shows the actual chord instead.

Tap dances show the single-tap action as their main legend. A small corner marker identifies the hold action. Layer targets use a short custom name when one fits, or the layer number otherwise. The keyboard reads the tap-dance table directly from its firmware, including on battery. Older firmware can use a connected daemon's Vial fallback. Without a definition, the face shows the Vial slot (e.g. `TD0`) rather than guessing. A **Combo** corner marks keys in a configured chord whose inputs are on the current layer stack.

Synced module actions keep their icon and name when Keyglass is not running on the computer. Actions that need Keyglass on the computer are dimmed with a small crossed-out monitor; keyboard actions still look and work normally. An action with `short_label = ""` shows its artwork without a caption.

## Settings

- **Modifier Key Style** (`os_layout`, select): automatic, macOS, Windows or Linux. Automatic mode uses the profile or connected host, then the firmware’s saved platform. With no platform hint, GUI/Alt are shown without an OS-specific shortcut icon.
- **Legend Layout** (`legend_layout`, select): the input language set on the computer, `us` or `ch` (Swiss German). The legends show what each key types in it, with the AltGr character in the bottom-right corner. Shortcut hints move to the key that types their character; a character that needs Shift or AltGr shows no hint.
- **Lowercase Letters When Unshifted** (`lowercase_default`, boolean)
- **Base Keycap Legends** (`legend_visibility`, select)
- **Active Layer Badge**: `layer_badge_enabled`, `layer_badge_hide_base`, `layer_badge_x`, `layer_badge_y`, and `layer_badge_color`.

## Runtime & Permissions

- **Sandboxed Lua 5.4 only** — runs directly on the keyboard with a 150 ms execution watchdog and no shell or filesystem write access.

## Installing & Customizing

- Ships built into **Keyglass Studio**. Toggle it under **Manage Modules**, or click **Fork to Local** to create an editable copy in the local module library.
