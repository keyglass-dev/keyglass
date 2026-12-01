-- A shortcut is a hint about the focused application, never an action. The host already
-- resolves Studio's packs, custom entries, hidden rows and single-stroke platform bindings.
local active_pack, connected, platform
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
      if usage then
        table.insert(rules, { binding = usage, key = row.keyCode, mods = row.mods,
          label = row.label, icon = icon_for(row.label, row.icon), color = accent })
      end
    end
  end
  local when = pack and type(pack.app) == "string" and #pack.app > 0 and { app = pack.app } or nil
  bus.publish("keys/providers/shortcuts", { priority = 30, mode = "replace", rules = rules, when = when }, true)
end

local function connection(p)
  connected = type(p) == "table" and p.connected ~= false
  if type(p) == "table" and type(p.host_platform) == "string" and p.host_platform ~= "" then platform = p.host_platform end
end

function on_init()
  local host = bus.get("host/connection")
  connection(host)
  local pack = bus.get("host/app/shortcuts")
  if type(pack) == "table" and type(pack.overlays) == "table" then active_pack = pack end
  publish()
end

function on_event(topic, payload)
  if topic == "host/app/shortcuts" then
    active_pack = type(payload) == "table" and type(payload.overlays) == "table" and payload or nil
  elseif topic == "host/connection" then
    local prev, os = connected, platform
    connection(payload)
    if not connected then active_pack = nil end
    if prev == connected and os == platform then return end
  end
  publish()
end
