# Custom Legends

`v3.0.1` · **Core Built-In** · Sandboxed Lua

![Custom Legends preview](preview.png)

Change what a key **shows**, not what it does. Add rows to the `rules` list in Studio or via `fluxctl keys rules`. For example, select `home_row` and set **Hide** to `legend` to hide the letters but keep layer and modifier markers. Later rows take precedence. Conditions can depend on the layer, active app, held keys, clock, idle time or a retained bus value.

Per-key and per-action overrides from Studio still apply. Images can be media names (`portrait.png`), `media://portrait.png`, or assets such as `module://my-module/icons/play.png`. The renderer resolves these references on the device doing the drawing. Install/sync the referenced file there, too.

See the [key face rules](../../docs/design/key-faces.md) for selectors, conditions and parts. There is no host helper or filesystem write access.
