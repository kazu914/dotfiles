local HERDR_BUNDLE_ID = "dev.herdr.app"
local ABC_INPUT_SOURCE_ID = "com.apple.keylayout.ABC"
local S_KEY_CODE = 1

local function isHerdrCtrlS(event)
  if event:getKeyCode() ~= S_KEY_CODE then
    return false
  end

  local flags = event:getFlags()
  if not flags.ctrl or flags.cmd or flags.alt or flags.shift then
    return false
  end

  local app = hs.application.frontmostApplication()
  return app ~= nil and app:bundleID() == HERDR_BUNDLE_ID
end

_G.herdrInputSourceTap = hs.eventtap.new({ hs.eventtap.event.types.keyDown }, function(event)
  if isHerdrCtrlS(event) then
    -- 入力ソース変更後もイベントを破棄せず、HerdrへCtrl+Sをそのまま渡す。
    hs.keycodes.currentSourceID(ABC_INPUT_SOURCE_ID)
  end

  return false
end):start()
