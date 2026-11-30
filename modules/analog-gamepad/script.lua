-- Analog Gamepad Controller Module (`analog-gamepad`)
--   1. Key bindings (`GP_LS_UP..GP_GUIDE`, 0x7E27..0x7E3F) live natively inside QMK / Vial layers.
--   2. This module owns the USB output mode (`off` | `hid`), deadzone/saturation/curve
--      tuning pushed via retained `gamepad/config` -> RP2040 `FW_CMD_SET_GAMEPAD_CONFIG (0x74)`.
--      App-specific layer selection belongs to Profiles.

local active_mode = nil
local configured_mode
local last_config

local function publish_config(override_mode, notify)
  local cfg = module.config()
  -- Firmware has always enumerated Classic HID for the old, reserved XInput mode.
  local selected = (cfg.mode == "hid" or cfg.mode == "xinput") and "hid" or "off"
  local mode = override_mode or (selected == configured_mode and active_mode) or selected
  configured_mode = selected
  active_mode = mode

  local dz_mm = math.max(0.05, math.min(1.0, tonumber(cfg.deadzone_mm) or 0.15))
  local sat_mm = math.max(dz_mm + 0.3, math.min(2.8, tonumber(cfg.saturation_mm) or 2.6))
  local curve = tostring(cfg.curve or "s_curve")
  local radial = (cfg.radial_clamp ~= false)

  local config = {
    mode = mode,
    deadzone_um = math.floor(dz_mm * 1000 + 0.5),
    saturation_um = math.floor(sat_mm * 1000 + 0.5),
    curve = curve,
    radial_clamp = radial,
  }
  local signature = json.encode(config)
  if signature ~= last_config then
    last_config = signature
    bus.publish("gamepad/config", config, true)
  end

  if notify then
    local mode_label = mode == "hid" and "Classic USB HID" or "Off (No Gamepad)"
    bus.publish("ui/toast", {
      id = "analog-gamepad-mode",
      icon = "star",
      title = "Analog Gamepad: " .. string.upper(mode),
      message = mode_label,
      color = (mode == "off") and "#94a3b8" or "#58f29c",
      duration_ms = 2600,
    }, false)
  end
end

function on_init()
  publish_config(nil, false)
end

function on_event(topic)
  if topic == "profiles/active" then
    -- The runtime overlays the current profile's settings in module.config().
    publish_config(nil, false)
  elseif topic == "modules/analog-gamepad/cycle_mode" then
    publish_config(active_mode == "hid" and "off" or "hid", true)
  end
end
