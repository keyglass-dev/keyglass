# Clock Widget

`v2.0.2` · **Core Built-In** · Sandboxed Lua (runs on keyboard)

![Clock Widget preview](preview.png)

Classic v1-style sleek digital clock with large centered time, AM/PM, and uppercase date

Keyglass sets the keyboard’s clock and time zone when it connects and refreshes them while connected. The clock keeps running in that zone, including daylight saving changes, after the computer disconnects. After a power loss, reconnect to Keyglass if the keyboard’s clock needs to be set again.

## Settings

- **24-Hour Clock** (`use_24h`, boolean)

## Runtime & Permissions

- **Sandboxed Lua 5.4 only** — runs directly on the keyboard with a 150 ms execution watchdog and no shell or filesystem write access.

## Installing & Customizing

- Ships built into **Keyglass Studio**. Toggle it under **Manage Modules**, or click **Fork to Local** to create an editable copy in the local module library.
