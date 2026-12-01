# App & OS Shortcuts

`v2.1.2` · **Core Built-In** · Sandboxed Lua (runs on keyboard)

![App & OS Shortcuts preview](preview.png)

When you hold the modifiers of a single-stroke shortcut, its label appears on the keys that type it on the current layer. These are hints, not extra key bindings. Studio edits, active profiles, and app matching are resolved once by keyglassd and delivered over `host/app/shortcuts`; no pack directories or helper programs are needed. If Keyglass disconnects, app-specific hints are cleared. Without an active pack the module can show common shortcuts for the last known OS. Without OS information it does not guess.

## Settings

- **Shortcut Icon Color** (`accent`, color)

## Runtime & Permissions

- **Sandboxed Lua 5.4 only** — runs directly on the keyboard with a 150 ms execution watchdog and no shell or filesystem write access.

## Installing & Customizing

- Ships built into **Keyglass Studio**. Toggle it under **Manage Modules**, or click **Fork to Local** to create an editable copy in the local module library.
