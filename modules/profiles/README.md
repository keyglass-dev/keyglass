# Profiles

`v2.0.1` · **Core Built-In** · **Beta** · Native keyglassd profile service

First-class context & profile engine with inheritance fall-through, per-profile module overrides, multi-computer host awareness, Top Bar Touch Bar layouts, and automatic QMK keybinding layer switching

## Bindable Key Actions

Bind any of these actions to a physical key in **Keyglass Studio → QMK Keymap → Module Actions**:

- **Next Profile** (`next`, tap)
- **Previous Profile** (`prev`, tap)
- **Auto Profile Mode** (`auto`, tap)

## Runtime & customization

This package declares the actions and Studio view. It has no Lua script or host helper. Profile selection, editing, and responding to the actions require a connected host running keyglassd. The profile service publishes `profiles/active` with the effective settings. Use Studio’s Profiles view or the `/v2/profiles` API to edit them; forking this manifest does not fork the native engine.
