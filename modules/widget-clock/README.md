# Clock Widget

`v2.0.1` · **Core Built-In** · Sandboxed Lua (runs on keyboard)

![Clock Widget preview](preview.png)

Classic v1-style sleek digital clock with large centered time, AM/PM, and uppercase date

Uses retained `host/time` when available and advances it locally between updates. Before a time sync, it displays the runtime’s local clock; standalone accuracy depends on that clock.

## Settings

- **24-Hour Clock** (`use_24h`, boolean)

## Runtime & Permissions

- **Sandboxed Lua 5.4 only** — runs directly on the keyboard with a 150 ms execution watchdog and no shell or filesystem write access.

## Installing & Customizing

- Ships built into **Keyglass Studio**. Toggle it under **Manage Modules**, or click **Fork to Local** to create an editable copy in the local module library.
