# Key Legends & Icons Renderer

`v2.4.0` · **Core Built-In** · Sandboxed Lua (runs on keyboard)

![Key Legends & Icons Renderer preview](preview.png)

Draws the winning rules from `keys/providers/#` at each key's parallax-corrected position. `key` targets a physical position; `binding` follows a resolved numeric QMK keycode wherever it is bound. Providers can send portable `module://` and `media://` image references; missing images leave the caption visible.

A rule with `mods` is a hint for what the key does while those modifiers are held. `hide = "legend"` without `mods` hides the key's resting legend but not that hint, so someone who hides the printed letters still sees Copy on C while Cmd is held. See [Key Faces](../../docs/design/key-faces.md#hints-what-a-key-does-while-a-modifier-is-held).

A provider can request the closed padlock with `icon = "lock"`; `power` remains a separate icon for power actions. Both are vector icons and do not rely on the keycap font.

When the computer disconnects, a key bound to a computer-only action keeps its face at reduced brightness with a small crossed-out monitor, whichever provider supplies the face. App-specific rules match only while the computer is connected.

## Settings

- **Number & Symbol Shift Style** (`legend_style`, select)
- **Crisp Bold Legends** (`bold_legends`, boolean)
- **Default Legend Color** (`legend_color`, color)

## Runtime & Permissions

- **Sandboxed Lua 5.4 only** — runs directly on the keyboard with a 150 ms execution watchdog and no shell or filesystem write access.

## Installing & Customizing

- Ships built into **Keyglass Studio**. Toggle it under **Manage Modules**, or click **Fork to Local** to create an editable copy in the local module library.
