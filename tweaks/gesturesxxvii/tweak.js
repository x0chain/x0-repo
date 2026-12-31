// gesturesxxvii v0.1.0-alpha
// Android-style edge swipe gestures for jinsb on iOS 27.0-27.2.1.
//
// What this script is
// -------------------
// jinsb runs this file in a JavaScriptCore context inside the jinsb app process and lets it send
// messages to SpringBoard's objects and hook SpringBoard methods. It cannot create Objective-C
// classes, gesture recognizers or blocks, and it cannot reach into a foreground app.
//
// core-shell (works over SpringBoard's own surfaces: home screen, app switcher, lock screen, ...)
//   * Two narrow, transparent UIWindow strips at the left/right screen edge (windowLevel 1099).
//     They sit above app windows, so touches that START on a strip are delivered to jinsb.
//   * -[UIWindow sendEvent:] is hooked once. Events for our tagged strips feed a small pan state
//     machine (dead zone, progress, fling velocity). Every other window passes straight through.
//   * A passive, non-interactive indicator window (windowLevel 1100, userInteractionEnabled = NO)
//     shows a small pill with an arrow while an eligible gesture is in progress.
//   * On commit the configured action runs: "Smart back" or "Home (best-effort)".
//
// app-bridge (foreground app present)
//   * A script cannot pop a UIViewController inside another app. When a foreground app is
//     detected, the gesture is gated by the allow / deny / exclusion lists, and the action is a
//     SpringBoard-level fallback only (dismiss the app switcher, or ask SpringBoard's private
//     home-button simulation to go home). If the build exposes no working selector, nothing
//     happens. "Observe only" modes never act.
//
// Safety
//   * enabled=false, Safe mode, jinsb's tweak switch (onSwitch) and uninstall all tear the overlay
//     down: strips and indicator hidden, gesture state cleared, timers idle.
//   * whenGone() hides every overlay window if jinsb stops answering. A respring/exit clears the
//     SpringBoard-side hooks and windows; the installed package stays and restarts with jinsb.
//   * The hook is installed only if -[UIWindow sendEvent:] exists. If it cannot be installed, no
//     strip windows are created (so there is never an invisible dead touch zone without capture).
//
// Known physical limits (see tweaks/gesturesxxvii/README.md)
//   * An enabled strip consumes every touch that begins inside it. It does not forward touches
//     to the app underneath.
//   * There is no verified in-app "back" on iOS 27: the app-bridge is best-effort.

(function () {
  "use strict";

  var VERSION = "0.1.0-alpha";

  // scripts/package.py prepends `var __X0_SAFE_MODE__ = true;` to the built package when the
  // SAFE_MODE kill-switch file is present. A SAFE_MODE build detects and shows the indicator
  // but never runs an action, whatever the user's saved settings say.
  var SAFE_MODE_BUILD = (typeof __X0_SAFE_MODE__ !== "undefined") && __X0_SAFE_MODE__ === true;

  // Tags identify our overlay windows. 0x67783237/38/39 are arbitrary, unlikely values ("gx27").
  var TAG_LEFT = 0x67783237;
  var TAG_RIGHT = 0x67783238;
  var TAG_INDICATOR = 0x67783239;

  var WINDOW_LEVEL_STRIP = 1099;
  var WINDOW_LEVEL_INDICATOR = 1100;

  var COMMIT_PROGRESS = 0.55;      // release at/after this fraction of trigger_distance -> commit
  var FLING_MIN_PROGRESS = 0.30;   // early commit is allowed from this fraction when the fling is fast enough
  var GESTURE_WATCHDOG_MS = 12000; // an unfinished gesture is cancelled after this long
  var MAINTENANCE_SECONDS = 1.0;   // geometry / watchdog tick

  var PILL_W = 30;
  var PILL_H = 42;
  var ARROW_LEFT_EDGE = "\u2192";  // finger travels right (inward) from the left edge
  var ARROW_RIGHT_EDGE = "\u2190"; // finger travels left (inward) from the right edge

  var ACTION_BY_LABEL = {
    "Smart back": "back",
    "Home (best-effort)": "home",
    "Observe only": "none"
  };
  var BRIDGE_MODE_BY_LABEL = {
    "All apps except exclusions": "all",
    "Allow list only": "allow",
    "Observe only": "observe",
    "Off": "off"
  };
  // Always denied in the app-bridge (in addition to the user's deny list).
  var BUILTIN_DENY = ["com.apple.springboard"];

  // ---------------------------------------------------------------------------------------------
  // Logging
  // ---------------------------------------------------------------------------------------------

  var onceKeys = {};
  function logOnce(key, msg) {
    if (onceKeys[key]) return;
    onceKeys[key] = true;
    log("[gesturesxxvii] " + msg);
  }
  function info(msg) { log("[gesturesxxvii] " + msg); }
  function dbg(msg) { if (cfg && cfg.verbose) log("[gesturesxxvii] (debug) " + msg); }
  function errText(e) { return e && e.message ? String(e.message) : String(e); }

  // ---------------------------------------------------------------------------------------------
  // Remote-object helpers (see jinsb's Script.m for the bridge rules)
  // ---------------------------------------------------------------------------------------------

  // jinsb hands out a Proxy around each remote object: reading __h returns the box without
  // sending anything; reading any other key returns a sender closure.
  function isProxy(x) {
    return !!x && (typeof x === "object" || typeof x === "function") && x.__h !== undefined;
  }

  function getClass(name) {
    try { var c = cls(name); return isProxy(c) ? c : null; } catch (e) { return null; }
  }

  function selectorOK(obj, sel) {
    if (!isProxy(obj)) return false;
    try { return !!obj.call("respondsToSelector:", sel); } catch (e) { return false; }
  }

  // Calls an optional selector only if the receiver answers it; never lets an unknown selector
  // abort the caller.
  function opt(obj, sel) {
    if (!isProxy(obj)) return null;
    try {
      if (!obj.call("respondsToSelector:", sel)) return null;
      var args = Array.prototype.slice.call(arguments, 2);
      return obj.call.apply(null, [sel].concat(args));
    } catch (e) {
      dbg("optional call " + sel + " failed: " + errText(e));
      return null;
    }
  }

  // Two bridge proxies may wrap the same SpringBoard object; compare remotely.
  function sameObject(a, b) {
    if (a === b) return true;
    if (!isProxy(a) || !isProxy(b)) return false;
    try { return !!a.call("isEqual:", b); } catch (e) { return false; }
  }

  function springBoardApp() {
    var ui = getClass("UIApplication");
    var app = ui ? opt(ui, "sharedApplication") : null;
    if (!isProxy(app)) {
      var sb = getClass("SpringBoard");
      app = sb ? opt(sb, "sharedApplication") : null;
    }
    return isProxy(app) ? app : null;
  }

  // ---------------------------------------------------------------------------------------------
  // Configuration (read from jinsb's package "prefs" on start and on every change)
  // ---------------------------------------------------------------------------------------------

  function asNumber(v, fallback) {
    var n = Number(v);
    return typeof n === "number" && isFinite(n) ? n : fallback;
  }
  function clamp(n, lo, hi) { return n < lo ? lo : (n > hi ? hi : n); }
  function prefNumber(key, fallback) { return asNumber(pref(key), fallback); }
  function prefBool(key, fallback) {
    var v = pref(key);
    return typeof v === "boolean" ? v : fallback;
  }
  function prefString(key, fallback) {
    var v = pref(key);
    return typeof v === "string" ? v : fallback;
  }

  // Comma, semicolon or whitespace separated bundle IDs; lowercase; a trailing "*" matches a prefix.
  function parseBundleList(text) {
    var out = [];
    String(text || "").split(/[\s,;]+/).forEach(function (item) {
      var t = item.trim().toLowerCase();
      if (t) out.push(t);
    });
    return out;
  }

  function listMatches(list, bundleID) {
    var id = String(bundleID || "").toLowerCase();
    if (!id) return false;
    for (var i = 0; i < list.length; i++) {
      var pat = list[i];
      if (pat === id) return true;
      if (pat.charAt(pat.length - 1) === "*" && id.indexOf(pat.slice(0, -1)) === 0) return true;
    }
    return false;
  }

  function readConfig() {
    var actionLabel = prefString("gesture_action", "Smart back");
    var bridgeLabel = prefString("bridge_mode", "All apps except exclusions");
    return {
      enabled: prefBool("enabled", true),
      safeMode: SAFE_MODE_BUILD || prefBool("safe_mode", false),
      action: ACTION_BY_LABEL[actionLabel] || "back",
      leftEdge: prefBool("left_edge", true),
      rightEdge: prefBool("right_edge", true),
      edgeWidth: clamp(prefNumber("edge_width", 16), 6, 48),
      topMargin: clamp(prefNumber("top_margin", 64), 0, 300),
      bottomMargin: clamp(prefNumber("bottom_margin", 32), 0, 300),
      deadZone: clamp(prefNumber("dead_zone", 48), 8, 400),
      triggerDistance: clamp(prefNumber("trigger_distance", 72), 16, 400),
      flingVelocity: clamp(prefNumber("fling_velocity", 800), 100, 5000),
      showIndicator: prefBool("show_indicator", true),
      bridgeMode: SAFE_MODE_BUILD ? "off" : (BRIDGE_MODE_BY_LABEL[bridgeLabel] || "all"),
      bridgeAllow: parseBundleList(prefString("bridge_allow", "")),
      bridgeDeny: parseBundleList(prefString("bridge_deny", "com.apple.springboard, com.apple.Preferences")),
      bridgeExclude: parseBundleList(prefString("bridge_exclude", "")),
      verbose: prefBool("verbose_log", false)
    };
  }

  // ---------------------------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------------------------

  var cfg = readConfig();
  var scriptOn = true;            // jinsb's Tweaks-tab switch for this tweak (onSwitch)
  var runtimeAvailable = false;   // false when the UIWindow/sendEvent hook could not be installed
  var scene = null;               // UIWindowScene proxy our overlay windows belong to
  var geo = null;                 // { x,y,w,h, top,bottom,availH, frameLeft, frameRight }
  var wins = { left: null, right: null, indicator: null };
  var pill = null;                // UILabel inside the indicator window
  var gesture = null;             // current gesture state, or null
  var lastCommit = null;          // short record of the last committed gesture (debug logs)
  var maintenanceTimer = null;

  function desiredActive() { return scriptOn && !!cfg.enabled; }
  function isActiveForTouch() { return runtimeAvailable && desiredActive(); }

  // ---------------------------------------------------------------------------------------------
  // Foreground app detection and app-bridge classification
  // ---------------------------------------------------------------------------------------------

  // Returns { known, bundleID, how }. known=false means no detector answered at all.
  // The primary chain is the one Apple's own iOS 27 deprecation note points at (theos/headers,
  // SpringBoard.h, -_accessibilityFrontMostApplication):
  //   +[SBMainSwitcherControllerCoordinator _shim_activeSwitcherController]
  //   -[SBSwitcherController layoutStatePrimaryElement]
  //   -[SBLayoutElement workspaceEntity] -> -[SBWorkspaceEntity applicationSceneEntity]
  //   -> -[SBApplicationSceneEntity application] -> -[SBApplication bundleIdentifier]
  function foregroundApp() {
    var controller = null;
    try {
      var coordinator = getClass("SBMainSwitcherControllerCoordinator");
      if (coordinator) {
        var c = opt(coordinator, "_shim_activeSwitcherController");
        if (!isProxy(c)) {
          var shared = opt(coordinator, "sharedInstanceIfExists");
          if (shared) c = opt(shared, "_activeDisplaySwitcherController");
        }
        if (isProxy(c)) controller = c;
      }
    } catch (e) {
      dbg("switcher coordinator lookup failed: " + errText(e));
      controller = null;
    }

    if (controller) {
      var element = opt(controller, "layoutStatePrimaryElement");
      if (element) {
        var entity = opt(element, "workspaceEntity");
        var sceneEntity = entity ? opt(entity, "applicationSceneEntity") : null;
        var app = sceneEntity ? opt(sceneEntity, "application") : null;
        var bid = app ? opt(app, "bundleIdentifier") : null;
        if (typeof bid === "string" && bid.length && bid !== "com.apple.springboard") {
          return { known: true, bundleID: bid, how: "switcher-chain" };
        }
      }
      return { known: true, bundleID: null, how: "switcher-chain" };
    }

    // Fallback: UIApplication/SpringBoard _accessibilityFrontMostApplication (deprecated but may
    // still answer on 27.0 builds where the coordinator chain is unavailable).
    var sb = springBoardApp();
    if (sb && selectorOK(sb, "_accessibilityFrontMostApplication")) {
      var front = opt(sb, "_accessibilityFrontMostApplication");
      var frontID = front ? opt(front, "bundleIdentifier") : null;
      if (typeof frontID === "string" && frontID.length && frontID !== "com.apple.springboard") {
        return { known: true, bundleID: frontID, how: "legacy-frontmost" };
      }
      return { known: true, bundleID: null, how: "legacy-frontmost" };
    }

    return { known: false, bundleID: null, how: "unavailable" };
  }

  // gate values:
  //   "shell"   SpringBoard surface (home screen, switcher, lock screen, ...) or detector unavailable
  //   "allow"   foreground app, app-bridge allows acting
  //   "deny"    foreground app on a deny list: indicator yes, action never
  //   "observe" app-bridge mode is Observe only (or action-level observe is handled separately)
  //   "inert"   not eligible: excluded / not allow-listed / bridge Off: no indicator, no action
  //   "safe"    Safe mode: detect + indicator only on any surface
  function classifyGesture() {
    var det = foregroundApp();
    var bundleID = det.bundleID;
    var surface, gate, reason, eligible = true;

    if (!det.known) {
      logOnce("detect", "foreground-app detection is unavailable on this build; treating gestures as SpringBoard-surface gestures");
      return { eligible: true, surface: "unknown", bundleID: null, gate: "shell", reason: "surface=SpringBoard (detector unavailable)" };
    }
    if (!bundleID) {
      return { eligible: true, surface: "shell", bundleID: null, gate: "shell", reason: "surface=SpringBoard" };
    }
    if (cfg.safeMode) {
      return { eligible: true, surface: "app", bundleID: bundleID, gate: "safe", reason: "surface=app " + bundleID + " (safe mode)" };
    }
    if (cfg.bridgeMode === "off") {
      surface = "app"; gate = "inert"; eligible = false; reason = "surface=app " + bundleID + " (app-bridge Off)";
    } else if (listMatches(cfg.bridgeExclude, bundleID)) {
      surface = "app"; gate = "inert"; eligible = false; reason = "surface=app " + bundleID + " (excluded)";
    } else if (cfg.bridgeMode === "allow" && !listMatches(cfg.bridgeAllow, bundleID)) {
      surface = "app"; gate = "inert"; eligible = false; reason = "surface=app " + bundleID + " (not in allow list)";
    } else if (cfg.bridgeMode === "observe") {
      surface = "app"; gate = "observe"; reason = "surface=app " + bundleID + " (observe only)";
    } else if (listMatches(BUILTIN_DENY, bundleID) || listMatches(cfg.bridgeDeny, bundleID)) {
      surface = "app"; gate = "deny"; reason = "surface=app " + bundleID + " (denied)";
    } else {
      surface = "app"; gate = "allow"; reason = "surface=app " + bundleID + " (app-bridge allow)";
    }
    return { eligible: eligible, surface: surface, bundleID: bundleID, gate: gate, reason: reason };
  }

  // ---------------------------------------------------------------------------------------------
  // Actions (SpringBoard-level only; nothing here reaches into a foreground app)
  // ---------------------------------------------------------------------------------------------

  // Best-effort "go home": tries the private selectors this iOS build answers, in order.
  //   iOS 27.1: -[SpringBoard _simulateHomeButtonPressWithCompletion:] exists (nil completion);
  //             its effect is device/state dependent. -_simulateHomeButtonPress is the classic
  //             selector from SpringBoard headers. SBUIController's menu-button selectors are a
  //             legacy last resort.
  // "ok" below means "a selector answered and the call did not throw", NOT "the OS went home".
  function homeFallback() {
    var app = springBoardApp();
    if (app) {
      if (selectorOK(app, "_simulateHomeButtonPressWithCompletion:")) {
        try {
          app.call("_simulateHomeButtonPressWithCompletion:", null);
          return { ok: true, how: "SpringBoard -_simulateHomeButtonPressWithCompletion:" };
        } catch (e) { dbg("home press (completion) threw: " + errText(e)); }
      }
      if (selectorOK(app, "_simulateHomeButtonPress")) {
        try {
          app.call("_simulateHomeButtonPress");
          return { ok: true, how: "SpringBoard -_simulateHomeButtonPress" };
        } catch (e) { dbg("home press threw: " + errText(e)); }
      }
    }
    var ui = opt(getClass("SBUIController"), "sharedInstance");
    if (ui) {
      var legacy = ["clickedMenuButton", "handleHomeButtonSinglePressUp"];
      for (var i = 0; i < legacy.length; i++) {
        if (!selectorOK(ui, legacy[i])) continue;
        try {
          ui.call(legacy[i]);
          return { ok: true, how: "SBUIController -" + legacy[i] };
        } catch (e2) { dbg("SBUIController." + legacy[i] + " threw: " + errText(e2)); }
      }
    }
    return { ok: false, how: "no home-button selector answered" };
  }

  // Verified on iOS 27 by jinsb's MilkyWay source:
  //   SBMainSwitcherViewController.sharedInstance()
  //     -_dismissSwitcherNoninteractivelyToAppLayout:dismissFloatingSwitcher:animated:
  //   with SBAppLayout.homeScreenAppLayout.
  function switcherLooksOpen() {
    var sw = opt(getClass("SBMainSwitcherViewController"), "sharedInstance");
    if (!sw) return false;
    var view = opt(sw, "viewIfLoaded");
    if (!view) return false;
    if (opt(view, "isHidden")) return false;
    var win = opt(view, "window");
    return isProxy(win);
  }

  function dismissSwitcherToHome() {
    var sw = opt(getClass("SBMainSwitcherViewController"), "sharedInstance");
    var layouts = getClass("SBAppLayout");
    if (!sw || !layouts) return { ok: false, how: "switcher classes unavailable" };
    var sel = "_dismissSwitcherNoninteractivelyToAppLayout:dismissFloatingSwitcher:animated:";
    if (!selectorOK(sw, sel)) return { ok: false, how: "dismiss selector unavailable" };
    var home = opt(layouts, "homeScreenAppLayout");
    if (!home) return { ok: false, how: "homeScreenAppLayout unavailable" };
    try {
      var r = sw.call(sel, home, true, false);
      var ok = !(r === false || r === 0 || r === null);
      return { ok: ok, how: "SBMainSwitcherViewController dismiss-to-home" };
    } catch (e) {
      return { ok: false, how: "dismiss threw: " + errText(e) };
    }
  }

  // "Smart back": leave the current SpringBoard context.
  //   1. If the app switcher is open, dismiss it to the home-screen layout (verified selector) and
  //      then press Home so an app opened from an app lands on the home screen.
  //   2. Otherwise try the home-button fallbacks.
  //   3. If no home-button selector answered, try dismissing the switcher as a last resort.
  function performBack() {
    var tried = [];
    var d = null;
    if (switcherLooksOpen()) {
      d = dismissSwitcherToHome();
      tried.push("dismissSwitcher=" + (d.ok ? "ok" : "failed"));
      if (d.ok) {
        var after = homeFallback();
        tried.push("home=" + (after.ok ? "ok" : "unavailable"));
        return { ok: true, how: d.how + (after.ok ? " + " + after.how : "") };
      }
    }
    var h = homeFallback();
    tried.push("home=" + (h.ok ? "ok" : "unavailable"));
    if (h.ok) return { ok: true, how: h.how };
    var d2 = dismissSwitcherToHome();
    tried.push("dismissSwitcher=" + (d2.ok ? "ok" : "failed"));
    return { ok: d2.ok, how: d2.ok ? d2.how : tried.join(", ") };
  }

  function runConfiguredAction(ctx) {
    if (cfg.action === "none") {
      info("action skipped: gesture action is Observe only");
      return;
    }
    var t0 = Date.now();
    var r = cfg.action === "home" ? homeFallback() : performBack();
    lastCommit = { at: Date.now(), action: cfg.action, gate: ctx.gate, bundleID: ctx.bundleID, ok: r.ok, how: r.how };
    info("action=" + cfg.action + " gate=" + ctx.gate + " -> " + (r.ok ? "sent via " + r.how : "not sent (" + r.how + ")") + " [" + (Date.now() - t0) + " ms]");
  }

  function commitGesture(g) {
    if (!desiredActive()) return;
    if ((g.side === "left" && !cfg.leftEdge) || (g.side === "right" && !cfg.rightEdge)) {
      info("action skipped: the edge was disabled while the gesture was in progress");
      return;
    }
    var ctx = classifyGesture();
    info("commit: edge=" + g.side + ", " + ctx.reason);
    if (cfg.safeMode) { info("action skipped: safe mode is on (detect + indicator only)"); return; }
    if (ctx.gate === "shell" || ctx.gate === "allow") { runConfiguredAction(ctx); return; }
    info("action skipped: app-bridge gate '" + ctx.gate + "' (" + ctx.reason + ")");
  }

  // ---------------------------------------------------------------------------------------------
  // Overlay windows and geometry (core-shell surface)
  // ---------------------------------------------------------------------------------------------

  function activeScene() {
    var app = springBoardApp();
    if (!app) return null;
    var mgr = opt(app, "windowSceneManager");
    if (mgr) {
      var s = opt(mgr, "activeDisplayWindowScene");
      if (isProxy(s)) return s;
      s = opt(mgr, "embeddedDisplayWindowScene");
      if (isProxy(s)) return s;
    }
    // Fallback: the key window's scene.
    var kw = opt(app, "keyWindow");
    if (kw) {
      var ws = opt(kw, "windowScene");
      if (isProxy(ws)) return ws;
    }
    return null;
  }

  function isOurWindow(w) {
    var t = opt(w, "tag");
    return t === TAG_LEFT || t === TAG_RIGHT || t === TAG_INDICATOR;
  }

  // The bounds of the active scene in its current interface orientation, taken from a
  // SpringBoard window that already lives in that scene (orientation-safe on both iPhones and
  // the Duo's inner display). Also reads safe-area insets as minimum top/bottom margins.
  function sceneBounds(s) {
    var result = null;
    var list = opt(s, "windows");
    if (list && typeof list.length === "number") {
      for (var i = 0; i < list.length; i++) {
        var w = list[i];
        if (!isProxy(w) || isOurWindow(w)) continue;
        var b = opt(w, "bounds");
        if (!b || b.length !== 4 || !(b[2] > 0) || !(b[3] > 0)) continue;
        var ins = opt(w, "safeAreaInsets");
        var safeTop = ins && ins.length === 4 ? Math.max(0, Number(ins[0]) || 0) : 0;
        var safeBottom = ins && ins.length === 4 ? Math.max(0, Number(ins[2]) || 0) : 0;
        result = { x: b[0], y: b[1], w: b[2], h: b[3], safeTop: safeTop, safeBottom: safeBottom };
        break;
      }
    }
    if (!result) {
      var scr = opt(s, "screen");
      var sb = scr ? opt(scr, "bounds") : null;
      if (sb && sb.length === 4 && sb[2] > 0 && sb[3] > 0) {
        result = { x: sb[0], y: sb[1], w: sb[2], h: sb[3], safeTop: 0, safeBottom: 0 };
      }
    }
    return result;
  }

  function attachWindowsToScene() {
    if (!isProxy(scene)) return;
    var all = [wins.left, wins.right, wins.indicator];
    for (var i = 0; i < all.length; i++) {
      var w = all[i];
      if (!isProxy(w)) continue;
      var cur = opt(w, "windowScene");
      if (cur && sameObject(cur, scene)) continue;
      if (!selectorOK(w, "setWindowScene:")) continue;
      try { w.call("setWindowScene:", scene); } catch (e) { dbg("setWindowScene: failed: " + errText(e)); }
    }
  }

  function refreshSceneAndGeometry() {
    var s = activeScene();
    if (!s) return false;
    if (!scene || !sameObject(scene, s)) {
      scene = s;
      attachWindowsToScene();
    }
    var sb = sceneBounds(scene);
    if (!sb) return false;

    var top = Math.max(Math.max(cfg.topMargin, 0), sb.safeTop);
    var bottom = Math.max(Math.max(cfg.bottomMargin, 0), sb.safeBottom);
    var maxMargin = Math.max(0, sb.h - 96);
    top = Math.min(top, maxMargin);
    bottom = Math.min(bottom, maxMargin);
    var avail = sb.h - top - bottom;
    var width = cfg.edgeWidth;
    var prev = geo;
    geo = {
      x: sb.x, y: sb.y, w: sb.w, h: sb.h,
      top: top, bottom: bottom, availH: avail,
      frameLeft: [sb.x, sb.y + top, width, Math.max(0, avail)],
      frameRight: [sb.x + sb.w - width, sb.y + top, width, Math.max(0, avail)]
    };
    if (gesture && prev && (Math.abs(prev.w - geo.w) > 0.5 || Math.abs(prev.h - geo.h) > 0.5)) {
      abortGesture("display geometry changed");
    }
    return true;
  }

  function windowFrame(kind) {
    if (kind === "indicator") return [geo.x, geo.y, geo.w, geo.h];
    return kind === "left" ? geo.frameLeft.slice() : geo.frameRight.slice();
  }

  function makeWindow(kind, targetScene) {
    var wcls = getClass("UIWindow");
    if (!wcls) return null;
    var tag = kind === "left" ? TAG_LEFT : (kind === "right" ? TAG_RIGHT : TAG_INDICATOR);
    try {
      var alloc = wcls.call("alloc");
      if (!isProxy(alloc)) return null;
      if (!isProxy(targetScene) || !selectorOK(alloc, "initWithWindowScene:")) return null;
      var w = alloc.call("initWithWindowScene:", targetScene);
      if (!isProxy(w)) return null;
      w.call("setTag:", tag);
      w.call("setWindowLevel:", kind === "indicator" ? WINDOW_LEVEL_INDICATOR : WINDOW_LEVEL_STRIP);
      var clear = opt(getClass("UIColor"), "clearColor");
      if (clear) w.call("setBackgroundColor:", clear);
      if (kind === "indicator") w.call("setUserInteractionEnabled:", false);
      w.call("setFrame:", windowFrame(kind));
      w.call("setHidden:", true);
      whenGone(w, "setHidden:", 1);
      return w;
    } catch (e) {
      logOnce("mk-" + kind, "could not create the " + kind + " overlay window: " + errText(e));
      return null;
    }
  }

  function ensureIndicator() {
    if (!isProxy(wins.indicator)) {
      wins.indicator = makeWindow("indicator", scene);
      if (!isProxy(wins.indicator)) return false;
    }
    if (isProxy(pill)) return true;
    var labelCls = getClass("UILabel");
    if (!labelCls) return false;
    var label = null;
    try {
      label = labelCls.call("alloc").call("initWithFrame:", [0, 0, PILL_W, PILL_H]);
      if (!isProxy(label)) return false;
      label.call("setText:", ARROW_LEFT_EDGE);
      label.call("setTextAlignment:", 1); // NSTextAlignmentCenter
      var white = opt(getClass("UIColor"), "whiteColor");
      if (white) label.call("setTextColor:", white);
      var tint = opt(getClass("UIColor"), "systemBlueColor") ||
                 opt(getClass("UIColor"), "colorWithRed:green:blue:alpha:", 0.0, 0.48, 1.0, 1.0);
      if (tint) label.call("setBackgroundColor:", tint);
      var fontCls = getClass("UIFont");
      var font = fontCls ? opt(fontCls, "boldSystemFontOfSize:", 18) : null;
      if (font) label.call("setFont:", font);
      label.call("setClipsToBounds:", true);
      var layer = opt(label, "layer");
      if (layer) layer.call("setCornerRadius:", PILL_H / 2);
      label.call("setAlpha:", 0);
      label.call("setHidden:", true);
      wins.indicator.call("addSubview:", label);
      pill = label;
    } catch (e) {
      logOnce("mk-pill", "could not create the indicator pill: " + errText(e));
      return false;
    }
    return isProxy(pill);
  }

  function ensureWindows() {
    if (!geo) return false;
    if (!isProxy(wins.left)) wins.left = makeWindow("left", scene);
    if (!isProxy(wins.right)) wins.right = makeWindow("right", scene);
    if (!isProxy(wins.left) || !isProxy(wins.right)) {
      logOnce("mk-strips", "could not create the edge strip windows; gestures stay off on this build");
      return false;
    }
    if (cfg.showIndicator) ensureIndicator();
    return true;
  }

  function layoutStrip(w, side) {
    if (!isProxy(w) || !geo) return;
    if (gesture && gesture.side === side) return; // never move a strip under an active touch
    var edgeOn = side === "left" ? cfg.leftEdge : cfg.rightEdge;
    var on = desiredActive() && edgeOn && geo.availH > 24 && geo.w > cfg.edgeWidth * 2;
    try {
      if (on) {
        w.call("setFrame:", side === "left" ? geo.frameLeft : geo.frameRight);
        w.call("setHidden:", false);
      } else {
        w.call("setHidden:", true);
      }
    } catch (e) {
      dbg("strip layout (" + side + ") failed: " + errText(e));
    }
  }

  function layoutWindows() {
    if (!geo) return;
    layoutStrip(wins.left, "left");
    layoutStrip(wins.right, "right");
    if (isProxy(wins.indicator)) {
      try {
        wins.indicator.call("setFrame:", windowFrame("indicator"));
        if (!gesture) wins.indicator.call("setHidden:", true);
      } catch (e) { dbg("indicator layout failed: " + errText(e)); }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Indicator pill (passive window: userInteractionEnabled = NO, so it never takes touches)
  // ---------------------------------------------------------------------------------------------

  function renderIndicator(g) {
    if (!isProxy(pill) || !geo) return;
    var p = g.progress;
    var slide = 4 + Math.round(p * 14);
    var x = g.side === "left" ? slide : (geo.w - slide - PILL_W);
    try {
      pill.call("setFrame:", [x, g.indicatorCY - PILL_H / 2, PILL_W, PILL_H]);
      pill.call("setAlpha:", 0.35 + 0.65 * p);
      pill.call("setHidden:", false);
      g.indicatorProgress = p;
    } catch (e) {
      dbg("indicator render failed: " + errText(e));
    }
  }

  function showIndicatorFor(g) {
    if (!cfg.showIndicator || !geo) return;
    if (!ensureIndicator()) return;
    try {
      wins.indicator.call("setFrame:", windowFrame("indicator"));
      var half = PILL_H / 2;
      var lo = geo.top + half + 4;
      var hi = geo.h - geo.bottom - half - 4;
      g.indicatorCY = hi > lo ? clamp(geo.top + g.startY, lo, hi) : geo.h / 2;
      pill.call("setText:", g.side === "left" ? ARROW_LEFT_EDGE : ARROW_RIGHT_EDGE);
      g.indicatorProgress = -1;
      wins.indicator.call("setHidden:", false);
      renderIndicator(g);
    } catch (e) {
      dbg("indicator show failed: " + errText(e));
    }
  }

  function hideIndicator() {
    if (isProxy(wins.indicator)) {
      try { wins.indicator.call("setHidden:", true); } catch (e) { dbg("indicator hide failed: " + errText(e)); }
    }
    if (isProxy(pill)) {
      try { pill.call("setHidden:", true); pill.call("setAlpha:", 0); } catch (e) { dbg("pill hide failed: " + errText(e)); }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Touch handling: -[UIWindow sendEvent:] hook + pan state machine
  // ---------------------------------------------------------------------------------------------

  function abortGesture(reason) {
    if (!gesture) return;
    var g = gesture;
    gesture = null;
    hideIndicator();
    info("gesture cancelled: edge=" + g.side + " (" + reason + ")");
  }

  function onTouchBegan(side, x, y, now) {
    if (side === "left" && !cfg.leftEdge) return;
    if (side === "right" && !cfg.rightEdge) return;
    if (gesture) {
      if (now - gesture.lastT > 1500) abortGesture("stale gesture replaced");
      else return; // one gesture at a time
    }
    var ctx = classifyGesture();
    if (!ctx.eligible) {
      info("gesture ignored: " + ctx.reason + " (edge=" + side + ")");
      return;
    }
    gesture = {
      side: side,
      startX: x, startY: y,
      lastX: x, lastT: now, startedAt: now,
      dx: 0, dy: 0, progress: 0, vx: 0,
      indicatorCY: 0, indicatorProgress: -1,
      gate: ctx.gate, surface: ctx.surface, bundleID: ctx.bundleID
    };
    info("gesture start: edge=" + side + ", " + ctx.reason);
    showIndicatorFor(gesture);
  }

  function onTouchMoved(x, y, now) {
    var g = gesture;
    if (!g) return;
    var dt = Math.max((now - g.lastT) / 1000, 0.001);
    var prevX = g.lastX;
    g.lastX = x;
    g.lastT = now;

    var dx = g.side === "left" ? (x - g.startX) : (g.startX - x);
    var dy = y - g.startY;
    g.dx = dx;
    g.dy = dy;

    var inst = (g.side === "left" ? (x - prevX) : (prevX - x)) / dt;
    if (!isFinite(inst)) inst = 0;
    inst = clamp(inst, -6000, 6000);
    g.vx = g.vx * 0.4 + inst * 0.6;

    if (Math.abs(dy) > cfg.deadZone) {
      abortGesture("vertical drift " + Math.round(dy) + "pt exceeds dead zone " + cfg.deadZone + "pt");
      return;
    }
    if (dx < -16) {
      abortGesture("moved back out through the edge");
      return;
    }
    var p = clamp(dx / cfg.triggerDistance, 0, 1);
    g.progress = p;
    if (cfg.showIndicator && Math.abs(p - g.indicatorProgress) >= 0.04) renderIndicator(g);
  }

  function onTouchEnded(x, y, now) {
    var g = gesture;
    if (!g) return;
    var dx = g.side === "left" ? (x - g.startX) : (g.startX - x);
    var p = clamp(dx / cfg.triggerDistance, 0, 1);
    var totalDt = Math.max((now - g.startedAt) / 1000, 0.001);
    var avgVx = dx / totalDt;
    var flingVx = Math.max(g.vx, avgVx);
    var progressOK = p >= COMMIT_PROGRESS;
    var flingOK = p >= FLING_MIN_PROGRESS && flingVx >= cfg.flingVelocity;
    var commit = progressOK || flingOK;
    gesture = null;
    hideIndicator();
    info("gesture end: edge=" + g.side + " progress=" + p.toFixed(2) + " avgVx=" + Math.round(avgVx) +
         "pt/s flingVx=" + Math.round(flingVx) + "pt/s -> " + (commit ? "commit" : "cancel"));
    if (commit) commitGesture(g);
  }

  function handleStripEvent(side, event) {
    if (!isActiveForTouch()) return;
    var touches = null, list = null, phase = null, loc = null, touch = null;
    try {
      touches = event.call("allTouches");
      if (!isProxy(touches)) return;
      list = touches.call("allObjects");
    } catch (e) { dbg("event read failed: " + errText(e)); return; }
    var now = Date.now();
    if (!list || typeof list.length !== "number" || list.length !== 1) {
      if (gesture) abortGesture("multi-touch or empty touch set");
      return;
    }
    touch = list[0];
    if (!isProxy(touch)) return;
    try {
      phase = touch.call("phase");
      loc = touch.call("locationInView:", null);
    } catch (e2) { dbg("touch read failed: " + errText(e2)); return; }
    if (typeof phase !== "number" || !loc || loc.length < 2) return;
    var x = loc[0], y = loc[1];
    if (typeof x !== "number" || typeof y !== "number") return;
    if (phase === 0) onTouchBegan(side, x, y, now);
    else if (phase === 1) onTouchMoved(x, y, now);
    else if (phase === 3) onTouchEnded(x, y, now);
    else if (phase === 4) abortGesture("touch cancelled by the system");
    // phase 2 (stationary) is ignored
  }

  // Installed once for the lifetime of the script. jinsb keeps hooks when the tweak is switched
  // off and passes calls straight to the original; when our tweak is on, events for any window
  // that is not one of our tagged strips go straight through too.
  function onSendEvent(self, orig, event) {
    var tag = 0;
    try { tag = self.call("tag"); } catch (e) { tag = 0; }
    if (tag === TAG_LEFT || tag === TAG_RIGHT) {
      try { handleStripEvent(tag === TAG_LEFT ? "left" : "right", event); }
      catch (e) { dbg("touch handling error: " + errText(e)); }
    }
    return orig();
  }

  // ---------------------------------------------------------------------------------------------
  // Lifecycle: apply / teardown / timers
  // ---------------------------------------------------------------------------------------------

  function teardownOverlay() {
    abortGesture("overlay is off");
    hideIndicator();
    var all = [wins.left, wins.right, wins.indicator];
    for (var i = 0; i < all.length; i++) {
      var w = all[i];
      if (!isProxy(w)) continue;
      try { w.call("setHidden:", true); } catch (e) { dbg("teardown hide failed: " + errText(e)); }
    }
  }

  function syncOverlay() {
    if (!runtimeAvailable) return;
    if (!desiredActive()) { teardownOverlay(); return; }
    if (!refreshSceneAndGeometry()) {
      logOnce("no-scene", "waiting for an active SpringBoard window scene (will keep retrying)");
      teardownOverlay();
      return;
    }
    if (!ensureWindows()) { teardownOverlay(); return; }
    layoutWindows();
    if (!cfg.showIndicator && gesture) hideIndicator();
  }

  function applyPrefs() {
    var prev = cfg;
    cfg = readConfig();
    if (gesture && prev.showIndicator && !cfg.showIndicator) hideIndicator();
    syncOverlay();
  }

  function maintain() {
    if (!runtimeAvailable) return;
    if (gesture && Date.now() - gesture.startedAt > GESTURE_WATCHDOG_MS) abortGesture("gesture watchdog");
    syncOverlay();
  }

  function init() {
    var dev = (typeof device === "object" && device) ? device : {};
    info("v" + VERSION + " starting (" + (dev.model || "?") + ", iOS " + (dev.system || "?") + (dev.duo ? ", Duo" : "") + ")");

    var hookOK = false;
    try { hookOK = !!hook("UIWindow", "sendEvent:", onSendEvent); } catch (e) { hookOK = false; }
    if (!hookOK) {
      runtimeAvailable = false;
      info("disabled: -[UIWindow sendEvent:] could not be hooked on this build; no overlay windows were created");
      return;
    }
    runtimeAvailable = true;
    cfg = readConfig();

    onPrefs(applyPrefs);
    onSwitch(function (state) {
      scriptOn = !!state;
      // jinsb does not deliver onPrefs while the tweak is switched off, so re-read them here.
      if (scriptOn) cfg = readConfig();
      info(scriptOn ? "tweak switch on" : "tweak switch off: overlay removed");
      syncOverlay();
    });

    syncOverlay();
    maintenanceTimer = every(MAINTENANCE_SECONDS, maintain);
    info("ready: left=" + (cfg.leftEdge ? "on" : "off") + " right=" + (cfg.rightEdge ? "on" : "off") +
         " width=" + cfg.edgeWidth + "pt action=" + cfg.action + " bridge=" + cfg.bridgeMode + (cfg.safeMode ? " SAFE MODE" : ""));
  }

  init();
})();
