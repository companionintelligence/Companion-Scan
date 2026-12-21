// Keeps other origins out of the 8th Wall engine's sensor channel. This file is ours: the engine's own files stay the
// bytes Niantic publishes (scripts/native/check-xr-engine.mjs), so the check lives here and not in them.
//
// The engine's SLAM chunk (xr-slam.js) takes deviceOrientation8w, deviceMotion8w and gps8w readings from any window
// message and tracks with them as if the phone's sensors had sent them, without asking who posted them. Nothing in this
// app posts them, so a page on another origin that opens or frames the scanner was the only sender left. A message from
// another origin that carries any of the three is stopped here. So is one from another origin whose data is null or
// undefined: the engine reads its keys off the data without a check and throws on those. Messages from this origin pass
// untouched (the engine posts its own mesh messages that way). So does every other message. An opaque origin ('null')
// never counts as this one, even on a page whose own origin is opaque.
//
// A page that loads the engine asks for this in its <head>, before the script that loads the engine. So this listener is
// registered before the engine's. It runs first even in a browser that orders the listeners at the target by when they
// were added. tests/unit/node/engine_message_guard.test.ts holds the pages and the rule to that.
;(function () {
  if (window.__scanEngineMessageGuard) return
  window.__scanEngineMessageGuard = true
  var SENSOR_KEYS = ['deviceOrientation8w', 'deviceMotion8w', 'gps8w']
  window.addEventListener('message', function (event) {
    if (event.origin !== 'null' && event.origin === window.location.origin) return
    var data = event.data
    if (data === null || data === undefined) {
      event.stopImmediatePropagation()
      return
    }
    if (typeof data !== 'object') return
    for (var i = 0; i < SENSOR_KEYS.length; i++) {
      if (SENSOR_KEYS[i] in data) {
        event.stopImmediatePropagation()
        return
      }
    }
  }, { capture: true })
})()
