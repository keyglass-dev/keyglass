-- A shortcut is a hint about the focused application, never an action. The host already
-- resolves Studio's packs, custom entries, hidden rows and single-stroke platform bindings.
-- Each hint has `mods`, so it applies only while those modifiers are held, and on top of any
-- broader rule such as a person's "hide letters on layer 0" (docs/design/key-faces.md).
local active_pack, platform
local connected = false
local moved = {}
local function icon_for(label, hint)
  local s = string.lower(tostring(hint or "") .. " " .. label)
  for _, pair in ipairs({
    {"copy", "copy"}, {"paste", "paste"}, {"cut", "cut"}, {"redo", "redo"}, {"undo", "undo"},
    {"save", "save"}, {"find", "search"}, {"search", "search"}, {"print", "print"},
    {"quit", "power"}, {"close", "close"}, {"new", "plus"}, {"reload", "refresh"},
    {"select all", "select_all"}, {"camera", "cam"}, {"mic", "mic"}, {"play", "play"},
  }) do
    if s:find(pair[1], 1, true) then return pair[2] end
  end
end

-- Common shortcuts when there is no active host pack. Do not guess an OS or app.
local function common_shortcuts(os)
  local mac = os == "macos" or os == "darwin"
  if not mac and os ~= "windows" and os ~= "linux" then return {} end
  local out = {}
  for _, pair in ipairs({{"C","Copy"}, {"V","Paste"}, {"X","Cut"}, {"Z","Undo"}, {"A","Select All"}, {"F","Find"}, {"S","Save"}}) do
    table.insert(out, { keyCode = "KC_" .. pair[1], usage = 4 + pair[1]:byte() - string.byte("A"), mods = mac and 8 or 1, label = pair[2] })
  end
  return out
end

-- Whether a pack's hints are about the app in front ("app") or are the platform's generic
-- shortcuts, true in every app ("os"). Hosts say so in `scope`; older hosts didn't, and their
-- generic fallback packs are the platform packs.
local OS_PACKS = { ["macos.json"] = true, ["windows.json"] = true }
local function pack_is_app_specific(pack)
  if pack.scope == "os" then return false end
  if pack.scope == "app" then return true end
  return not OS_PACKS[tostring(pack.pack or "")]
end

-- A hint is a patch on the key: it shows what the key does while the modifiers are held (its
-- label and icon, in the accent color) and keeps everything else, such as a layer-tap marker or
-- the person's own glow. It clears the shifted symbol and image so they can't mix with the hint.
local function publish()
  local accent = module.config().accent
  local rules = {}
  local pack = connected and active_pack or nil
  local rows = pack and pack.overlays or common_shortcuts(platform)
  for _, row in ipairs(rows) do
    if type(row) == "table" and type(row.keyCode) == "string" and type(row.label) == "string" and tonumber(row.mods) then
      -- New hosts describe the actual keycode; old hosts at least named letters consistently.
      local letter = row.keyCode:match("^KC_([A-Z])$")
      local usage = tonumber(row.usage) or (letter and (4 + letter:byte() - string.byte("A")))
      local typed_by = usage and moved[tostring(math.tointeger(usage))]
      if typed_by ~= nil then usage = typed_by end
      if usage then
        table.insert(rules, { binding = usage, key = row.keyCode, mods = row.mods,
          label = row.label, icon = icon_for(row.label, row.icon) or false, color = accent,
          shifted = false, shift_case = false, image = false })
      end
    end
  end
  -- An app's own pack applies only while that app is in front, which also makes its hints more
  -- specific than a rule that only waits for the modifiers. Generic OS hints have no app.
  local when = pack and pack_is_app_specific(pack) and type(pack.app) == "string" and #pack.app > 0
    and { app = pack.app } or nil
  bus.publish("keys/providers/shortcuts", { priority = 30, mode = "patch", rules = rules, when = when }, true)
end

local function read_platform(p)
  if type(p) == "table" and type(p.host_platform) == "string" and p.host_platform ~= "" then
    platform = p.host_platform
  end
end

local function read_legend_layout(p)
  moved = type(p) == "table" and type(p.moved) == "table" and p.moved or {}
end

local function legacy_host_connection(p)
  return type(p) == "table" and p.connected == true
end

function on_host_connection_changed(value)
  if connected == value then return end
  connected = value
  if not connected then active_pack = nil end
  publish()
end

function on_init()
  read_legend_layout(bus.get("keys/legend_layout"))
  local link = bus.get("host/connection")
  read_platform(link)
  if host and host.is_connected then
    connected = host.is_connected()
  else
    connected = legacy_host_connection(link)
  end
  local pack = bus.get("host/app/shortcuts")
  if connected and type(pack) == "table" and type(pack.overlays) == "table" then active_pack = pack end
  publish()
end

function on_event(topic, payload)
  if topic == "keys/legend_layout" then
    read_legend_layout(payload)
  elseif topic == "host/app/shortcuts" then
    if not connected then return end
    active_pack = type(payload) == "table" and type(payload.overlays) == "table" and payload or nil
  elseif topic == "host/connection" then
    local prev_platform = platform
    read_platform(payload)
    if not (host and host.is_connected) then
      local value = legacy_host_connection(payload)
      if value ~= connected then
        on_host_connection_changed(value)
        return
      end
    end
    if prev_platform == platform then return end
  end
  publish()
end
