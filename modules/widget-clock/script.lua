-- Responsive Digital Clock Widget (`widget-clock`). The computer sets the keyboard's
-- system clock and zone; the display uses that same local clock with or without the computer.

local read_local_clock = clock and clock.local_time
local legacy_unix, legacy_offset, legacy_received

-- Old displays may cache their local zone at process start. Preserve the previous host-time
-- fallback if the widget is synced before the display/runtime update is installed.
local function apply_legacy_time(payload)
  local unix_sec = type(payload) == "table" and tonumber(payload.unix_sec)
  if unix_sec and unix_sec > 1000000000 then
    legacy_unix = math.floor(unix_sec)
    legacy_offset = math.floor(tonumber(payload.tz_offset_sec) or 0)
    legacy_received = os.time()
  end
end

function on_init()
  if not read_local_clock then apply_legacy_time(bus.get("host/time")) end
end

function on_event(topic, payload)
  if not read_local_clock and topic == "host/time" then apply_legacy_time(payload) end
end

local function current_local_time()
  local wall_time
  if read_local_clock then
    local unix_sec, offset = read_local_clock()
    wall_time = unix_sec + offset
  elseif legacy_unix then
    wall_time = legacy_unix + legacy_offset + math.max(0, os.time() - legacy_received)
  end
  if wall_time then return os.date("!*t", wall_time), wall_time, "!" end
  local now = os.time()
  return os.date("*t", now), now, ""
end

function on_render(ctx, stage)
  if stage ~= "tile" then return end
  local sr = module.slot_rect()
  if not sr then return end

  local tx, ty, tw, th = sr.x, sr.y, sr.w, sr.h
  local use_24h = module.config().use_24h == true
  local now, ts, date_prefix = current_local_time()
  local white = { 1.0, 1.0, 1.0, 0.98 }
  local subtle = { 0.74, 0.80, 0.88, 0.78 }
  local cx = tx + tw * 0.5

  ctx:clip(tx, ty, tw, th)

  if tw < 260 then
    -- Half-slot compact layout (kept cleanly above the bottom bezel shadow)
    local h_val = use_24h and now.hour or ((now.hour % 12 == 0) and 12 or (now.hour % 12))
    local time_s = use_24h and string.format("%02d:%02d", h_val, now.min) or string.format("%d:%02d", h_val, now.min)
    ctx:text(cx, ty + 20, time_s, 46, white, "center")
    local day_s = string.upper(os.date(date_prefix .. "%a %d", ts))
    local sub = use_24h and day_s or (day_s .. "  " .. (now.hour >= 12 and "PM" or "AM"))
    ctx:text(cx, ty + 84, sub, 15, subtle, "center")
  elseif tw > 580 then
    -- Widescreen 2-slot layout: large time + live seconds on left, full weekday + date on right
    local h_val = use_24h and now.hour or ((now.hour % 12 == 0) and 12 or (now.hour % 12))
    local time_s = use_24h and string.format("%02d:%02d", h_val, now.min) or string.format("%d:%02d", h_val, now.min)
    local sec_s = string.format(":%02d", now.sec)
    local left_x = tx + tw * 0.34
    ctx:text(left_x, ty + 24, time_s, 80, white, "center")
    ctx:text(left_x + (#time_s >= 5 and 114 or 94), ty + 58, sec_s, 28, subtle, "left")
    if not use_24h then
      ctx:text(left_x + (#time_s >= 5 and 114 or 94), ty + 26, (now.hour >= 12) and "PM" or "AM", 22, subtle, "left")
    end
    ctx:rect(tx + tw * 0.60, ty + 18, 1.0, th - 54, { 1, 1, 1, 0.14 })
    local rx = tx + tw * 0.64
    ctx:text(rx, ty + 30, string.upper(os.date(date_prefix .. "%A", ts)), 26, white, "left")
    ctx:text(rx, ty + 68, string.upper(os.date(date_prefix .. "%B %d, %Y", ts)), 18, subtle, "left")
  else
    -- Classic 1-slot layout: lifted cleanly out of the bottom 15% bezel lip so date stays
    -- crisp whether sitting upright or slouching!
    local y_time = ty + 24
    if use_24h then
      local time_s = string.format("%02d:%02d", now.hour, now.min)
      ctx:text(cx, y_time, time_s, 72, white, "center")
    else
      local h12 = now.hour % 12
      if h12 == 0 then h12 = 12 end
      local time_s = string.format("%d:%02d", h12, now.min)
      local ampm = (now.hour >= 12) and "PM" or "AM"
      local shift = (#time_s >= 5) and 22 or 18
      ctx:text(cx - shift, y_time, time_s, 72, white, "center")
      local ampm_x = cx + (#time_s >= 5 and 76 or 58)
      ctx:text(ampm_x, y_time + 40, ampm, 24, subtle, "left")
    end
    local date_s = string.upper(os.date(date_prefix .. "%A, %b %d, %Y", ts))
    ctx:text(cx, ty + 114, date_s, 15, subtle, "center")
  end

  ctx:clear_clip()
end
