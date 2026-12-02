# Custom Legends

`v3.1.0` · **Core Built-In** · Sandboxed Lua

![Custom Legends preview](preview.png)

Change what a key **shows**, not what it does. Add rows to the `rules` list in Studio or via `fluxctl keys rules`. For example, select `home_row` and set **Hide** to `legend` to hide the letters but keep layer and modifier markers. Conditions can depend on the layer, active app, held modifiers or keys, Caps Lock, clock, idle time or a retained bus value. A rule with more of those conditions (the layer doesn't count) applies over a broader one, so "hide letters on layer 0" leaves room for "while Cmd is held, show Copy". Your rules apply over modules' faces that are as specific, and among your rules later rows win. Set a rule's **Order** to *Always on top* or *Always underneath* when the automatic order isn't what you want.

Per-key and per-action overrides from Studio still apply. Images can be media names (`portrait.png`), `media://portrait.png`, or assets such as `module://my-module/icons/play.png`. The renderer resolves these references on the device doing the drawing. Install/sync the referenced file there, too.

See the [key face rules](../../docs/design/key-faces.md) for selectors, conditions and parts. There is no host helper or filesystem write access.
