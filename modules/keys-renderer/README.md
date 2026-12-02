# Key Legends & Icons Renderer

`v3.0.0` · **Core Built-In** · Sandboxed Lua (runs on keyboard)

![Key Legends & Icons Renderer preview](preview.png)

Draws the winning rules from `keys/providers/#` at each key's parallax-corrected position. `key` targets a physical position; `binding` follows a resolved numeric QMK keycode wherever it is bound. Providers can send portable `module://` and `media://` image references; missing images leave the caption visible.

A face starts from the key's base (providers with `base = true`, the keymap legend), then applies every rule that holds right now. A rule with more situational conditions (held modifiers or keys, app, Caps Lock, time, idle, bus values; not the layer) applies over a broader one; at equal specificity the person's own rules apply over modules', then priority decides. `order = "top"` / `"bottom"` pins a rule. So someone who hides the printed letters on layer 0 still sees Copy on C while Cmd is held. See [How a face is decided](../../docs/design/key-faces.md#how-a-face-is-decided).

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
