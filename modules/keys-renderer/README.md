# Key Legends & Icons Renderer

`v2.3.2` · **Core Built-In** · Sandboxed Lua (runs on keyboard)

![Key Legends & Icons Renderer preview](preview.png)

Draws the winning rules from `keys/providers/#` at each key's parallax-corrected position. `key` targets a physical position; `binding` follows a resolved numeric QMK keycode wherever it is bound. Providers can send portable `module://` and `media://` image references; missing images leave the caption visible.

A provider can request the closed padlock with `icon = "lock"`; `power` remains a separate icon for power actions. Both are vector icons and do not rely on the keycap font.

A face with `host_unavailable = true` keeps its label and icon at reduced brightness and gets a small crossed-out monitor. App-specific rules match only while the host is connected.

## Settings

- **Number & Symbol Shift Style** (`legend_style`, select)
- **Crisp Bold Legends** (`bold_legends`, boolean)
- **Default Legend Color** (`legend_color`, color)

## Runtime & Permissions

- **Sandboxed Lua 5.4 only** — runs directly on the keyboard with a 150 ms execution watchdog and no shell or filesystem write access.

## Installing & Customizing

- Ships built into **Keyglass Studio**. Toggle it under **Manage Modules**, or click **Fork to Local** to create an editable copy in the local module library.
