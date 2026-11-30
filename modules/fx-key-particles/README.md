# Key-Bouncing & Refracting Particles

`v2.0.1` · **Core Built-In** · Sandboxed Lua (runs on keyboard)

![Key-Bouncing & Refracting Particles animated preview](preview.gif)

Sparks burst upward, ricochet inside clear keycaps, then fall, pile up and spill off the sides

Raw key presses, held keys, and surface impulses affect only the visuals. If many impulses arrive between frames, excess bursts are dropped rather than replayed later.

## Settings

- **Average Dots Per Press** (`count`, number)
- **Inside Key Wall Bounce Probability** (`bounce_chance`, number)
- **Keycap Lens Magnification** (`lens_refract`, number)
- **Primary Spark Color** (`color_a`, color)
- **Secondary Spark Color** (`color_b`, color)

## Runtime & Permissions

- **Sandboxed Lua 5.4 only** — runs directly on the keyboard with a 150 ms execution watchdog and no shell or filesystem write access.

## Installing & Customizing

- Ships built into **Keyglass Studio**. Toggle it under **Manage Modules**, or click **Fork to Local** to create an editable copy in the local module library.
