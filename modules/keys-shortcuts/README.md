# App & OS Shortcuts

`v2.2.0` · **Core Built-In** · Sandboxed Lua (runs on keyboard)

![App & OS Shortcuts preview](preview.png)

When you hold the modifiers of a single-stroke shortcut, its label appears on the keys that type it on the current layer, in the **Legend Layout** of Base Keymap Legends. These are hints, not extra key bindings. Studio edits, active profiles, and app matching are resolved once by keyglassd and delivered over `host/app/shortcuts`; no pack directories or helper programs are needed. If Keyglass disconnects, app-specific hints are cleared. Without an active pack the module can show common shortcuts for the last known OS. Without OS information it does not guess.

A hint applies over broader rules, such as your own "hide letters on layer 0", and keeps the key's layer-tap or combo marker. Hints from an app's own pack also count the app, so they apply over a rule of yours that only waits for Cmd; the platform's generic shortcuts (the host's `scope = "os"` packs) don't, so your own Cmd rule wins over them. See [How a face is decided](../../docs/design/key-faces.md#how-a-face-is-decided).

## Settings

- **Shortcut Icon Color** (`accent`, color)

## Runtime & Permissions

- **Sandboxed Lua 5.4 only** — runs directly on the keyboard with a 150 ms execution watchdog and no shell or filesystem write access.

## Installing & Customizing

- Ships built into **Keyglass Studio**. Toggle it under **Manage Modules**, or click **Fork to Local** to create an editable copy in the local module library.
