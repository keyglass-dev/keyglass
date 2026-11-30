# Base Keymap Legends

`v2.1.0` · **Core Built-In** · Sandboxed Lua (runs on keyboard)

![Base Keymap Legends preview](preview.png)

Shows the binding the firmware actually resolved for each position, including through transparent layers. Letters and symbols follow Shift and Caps Lock. Lock-screen shortcuts show a padlock on the OS where they lock the screen (Ctrl+Cmd+Q on macOS, Win+L on Windows); on the other OS the face shows the actual chord instead.

Tap dances show the single-tap action as their main legend. A small corner marker identifies the hold action. Layer targets use a short custom name when one fits, or the layer number otherwise. If the connected host hasn't supplied the `keyboard/tap_dances` table, the face shows the Vial slot (e.g. `TD0`) rather than guessing.

## Settings

- **Lowercase Letters When Unshifted** (`lowercase_default`, boolean)
- **Base Keycap Legends** (`legend_visibility`, select)

## Runtime & Permissions

- **Sandboxed Lua 5.4 only** — runs directly on the keyboard with a 150 ms execution watchdog and no shell or filesystem write access.

## Installing & Customizing

- Ships built into **Keyglass Studio**. Toggle it under **Manage Modules**, or click **Fork to Local** to customize its code under `~/.local/share/keyglass/v2/modules/local/`.
