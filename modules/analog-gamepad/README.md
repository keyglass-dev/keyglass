# Analog Gamepad

`v2.1.0` · **Core Built-In** · **Beta** · Firmware gamepad · keyglassd configuration

Turns Hall-effect keys bound to GP_* keycodes in QMK Keymap into 1000 Hz analog controller sticks, triggers, and buttons using Classic USB HID with deadzone and response curves

## Settings

- **USB Gamepad Mode (Off = No Phantom Controller)** (`mode`, select)
- **Deadzone (mm)** (`deadzone_mm`, number)
- **Full Press / Saturation (mm)** (`saturation_mm`, number)
- **Analog Response Curve** (`curve`, select)
- **Circular Radial Stick Clamp (Normalize Diagonals)** (`radial_clamp`, boolean)

## Bindable Key Actions

Bind any of these actions to a physical key in **Keyglass Studio → QMK Keymap → Module Actions**:

- **Cycle Gamepad Mode (Off / HID)** (`cycle_mode`, tap)

## Runtime & Permissions

- Gamepad input comes from `GP_*` bindings in the firmware keymap, not raw key events. The host applies configuration and handles the bound mode action. Mode cycling is temporary; it does not rewrite the saved `mode` setting.
- The keyboard exposes a standard USB HID gamepad when enabled. Native Xbox/XInput is not implemented; older `xinput` settings continue to use the same HID output as before. No separate host helper is needed.

## Upgrading from 2.0: per-game layers

If you used **App Linking**, create an app-matched profile in Studio’s **Profiles** view for each former `linked_apps` entry. Select the same QMK layer as your old `linked_layer`. You can also override gamepad tuning for that profile. The old settings are no longer read; this module never changes the active layer.

## Installing & Customizing

- Ships built into **Keyglass Studio**. Toggle it under **Manage Modules**, or click **Fork to Local** to create an editable copy in the local module library.
