// Mock harness for tweaks/gesturesxxvii/tweak.js.
// Emulates the small part of jinsb's Script.m / Bridge.m surface that the tweak uses, so the
// gesture state machine, app-bridge gates, indicator and teardown can be tested with
// `node tests/run_tweak_tests.mjs` (or `bun tests/run_tweak_tests.mjs`) on any machine.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..");
export const TWEAK_PATH = path.join(REPO_ROOT, "tweaks", "gesturesxxvii", "tweak.js");
export const PACKAGE_PATH = path.join(REPO_ROOT, "tweaks", "gesturesxxvii", "package.json");

export const TAG_LEFT = 0x67783237;
export const TAG_RIGHT = 0x67783238;
export const TAG_INDICATOR = 0x67783239;

export const SCREEN = { w: 390, h: 844, safeTop: 59, safeBottom: 34 };

export function defaultPrefsFromPackage() {
  const pkg = JSON.parse(fs.readFileSync(PACKAGE_PATH, "utf8"));
  const prefs = {};
  for (const row of pkg.prefs || []) {
    if (row.kind === "note") continue;
    prefs[row.key] = row.default;
  }
  return prefs;
}

export function createHarness(options = {}) {
  const state = {
    now: 1_000_000,
    logs: [],
    hooks: {},
    prefs: { ...defaultPrefsFromPackage(), ...(options.prefs || {}) },
    onPrefsCallbacks: [],
    onSwitchCallbacks: [],
    timers: [],
    gone: [],
    actions: [],
    origSendEventCalls: [],
    createdWindows: [],
    createdLabels: [],
    windows: [], // overlay windows created by the tweak
    options: { ...options },
    classesEnabled: {
      UIWindow: true,
      UILabel: true,
      UIColor: true,
      UIFont: true,
      UIApplication: true,
      SpringBoard: true,
      SBMainSwitcherControllerCoordinator: options.coordinator !== false,
      SBMainSwitcherViewController: true,
      SBAppLayout: true,
      SBUIController: options.sbuiController === true,
      SBLockScreenManager: true,
      SBControlCenterController: true,
      SBKeyboardFocusController: true,
    },
    selectorEnabled: {
      "_simulateHomeButtonPressWithCompletion:": options.homeCompletion !== false,
      "_simulateHomeButtonPress": options.homeClassic !== false,
      "_accessibilityFrontMostApplication": options.legacyFrontmost === true,
      "_shim_activeSwitcherController": options.coordinator !== false,
    },
    fgBundleID: options.fgBundleID ?? null,
    switcherOpen: options.switcherOpen === true,
    locked: options.locked === true,
    controlCenterOpen: options.controlCenterOpen === true,
    keyboardVisible: options.keyboardVisible === true,
    modalSheetOpen: options.modalSheetOpen === true,
    scenes: {},
    currentSceneKey: "cover",
    scriptActive: true,
  };

  function selectorEnabled(sel) {
    return state.selectorEnabled[sel] !== false;
  }

  function hasMethod(obj, sel) {
    if (sel === "respondsToSelector:" || sel === "isEqual:") return true;
    const res = typeof obj.__methods[sel] === "function" && selectorEnabled(sel);
    if (state.options.trace) console.log("HAS", obj.__cls, sel, res, Object.keys(obj.__methods));
    return res;
  }

  function makeRemote(clsName, methods, props) {
    // Like jinsb's proxy, `call` is bound to the remote object, so
    // `obj.call.apply(null, [sel, ...args])` works the same as `obj.call(sel, ...args)`.
    const remote = {
      __h: { clsName },
      __cls: clsName,
      __props: props || {},
      __methods: methods || {},
    };
    remote.call = (sel, ...args) => {
      if (state.options.trace) console.log("CALL", remote.__cls, sel, args.map((a) => (a && a.__h ? "<proxy " + a.__cls + ">" : a)));
      if (sel === "respondsToSelector:") return hasMethod(remote, args[0]);
      if (sel === "isEqual:") return remote === args[0];
      const fn = remote.__methods[sel];
      if (typeof fn !== "function" || !selectorEnabled(sel)) {
        throw new Error("no method " + sel + " on " + remote.__cls);
      }
      return fn(remote, ...args);
    };
    return remote;
  }

  // ---- geometry / windows -------------------------------------------------------------------

  function makeWindow(clsName, props) {
    const w = makeRemote(clsName, {
      tag: (s) => s.__props.tag,
      "setTag:": (s, v) => { s.__props.tag = v; },
      windowLevel: (s) => s.__props.windowLevel,
      "setWindowLevel:": (s, v) => { s.__props.windowLevel = v; },
      "setBackgroundColor:": (s, v) => { s.__props.backgroundColor = v; },
      "setUserInteractionEnabled:": (s, v) => { s.__props.userInteractionEnabled = !!v; },
      userInteractionEnabled: (s) => s.__props.userInteractionEnabled,
      "setFrame:": (s, f) => { s.__props.frame = [f[0], f[1], f[2], f[3]]; },
      frame: (s) => s.__props.frame.slice(),
      bounds: (s) => [0, 0, s.__props.frame[2], s.__props.frame[3]],
      "setHidden:": (s, v) => { s.__props.hidden = !!v; },
      hidden: (s) => s.__props.hidden,
      isHidden: (s) => s.__props.hidden,
      windowScene: (s) => s.__props.windowScene,
      "setWindowScene:": (s, sc) => { s.__props.windowScene = sc; },
      safeAreaInsets: (s) => (s.__props.safeAreaInsets || [0, 0, 0, 0]).slice(),
      "addSubview:": (s, v) => { s.__props.subviews.push(v); v.__props.superview = s; },
      subviews: (s) => s.__props.subviews.slice(),
    }, props);
    return w;
  }

  function makeScene(key, bounds) {
    const scene = makeRemote("UIWindowScene", {
      windows: () => {
        const list = [scene.__props.mainWindow];
        for (const w of state.windows) {
          if (w.__props.windowScene === scene) list.push(w);
        }
        return list;
      },
      screen: () => scene.__props.screen,
      coordinateSpace: () => scene.__props.coordinateSpace,
    }, { key, bounds: { ...bounds } });
    const screen = makeRemote("UIScreen", {
      bounds: () => [0, 0, scene.__props.bounds.w, scene.__props.bounds.h],
    }, {});
    const coord = makeRemote("UICoordinateSpace", {
      bounds: () => [0, 0, scene.__props.bounds.w, scene.__props.bounds.h],
    }, {});
    scene.__props.screen = screen;
    scene.__props.coordinateSpace = coord;
    scene.__props.mainWindow = makeWindow("SBWindow", {
      tag: 1,
      windowLevel: 10,
      frame: [0, 0, scene.__props.bounds.w, scene.__props.bounds.h],
      hidden: false,
      userInteractionEnabled: true,
      subviews: [],
      safeAreaInsets: [scene.__props.bounds.safeTop || 0, 0, scene.__props.bounds.safeBottom || 0, 0],
    });
    state.scenes[key] = scene;
    return scene;
  }

  makeScene("cover", SCREEN);

  function currentScene() {
    return state.scenes[state.currentSceneKey];
  }

  function resizeScene(key, bounds) {
    const sc = state.scenes[key];
    const b = { ...sc.__props.bounds, ...bounds };
    sc.__props.bounds = b;
    const mw = sc.__props.mainWindow;
    mw.__props.frame = [0, 0, b.w, b.h];
    mw.__props.safeAreaInsets = [b.safeTop || 0, 0, b.safeBottom || 0, 0];
  }

  function useScene(key) {
    state.currentSceneKey = key;
  }

  // ---- UIKit / SpringBoard classes ----------------------------------------------------------

  const classMocks = {};

  function registerClass(name, methods) {
    classMocks[name] = makeRemote(name, methods, {});
  }

  const clearColor = makeRemote("UIColor", {}, { color: "clear" });
  const whiteColor = makeRemote("UIColor", {}, { color: "white" });
  const blueColor = makeRemote("UIColor", {}, { color: "systemBlue" });
  const fontMock = makeRemote("UIFont", {}, { font: "bold18" });

  registerClass("UIWindow", {
    alloc: () => {
      const w = makeWindow("UIWindow", {
        tag: 0,
        windowLevel: 0,
        frame: [0, 0, 0, 0],
        hidden: false,
        userInteractionEnabled: true,
        subviews: [],
        safeAreaInsets: [0, 0, 0, 0],
        windowScene: null,
      });
      w.__methods["initWithWindowScene:"] = (s, sc) => {
        s.__props.windowScene = sc;
        const b = sc.__props.bounds;
        s.__props.frame = [0, 0, b.w, b.h];
        s.__props.hidden = false;
        return s;
      };
      w.__methods["initWithFrame:"] = (s, f) => {
        s.__props.frame = [f[0], f[1], f[2], f[3]];
        return s;
      };
      w.__props.overlay = true;
      state.windows.push(w);
      state.createdWindows.push(w);
      return w;
    },
  });

  registerClass("UILabel", {
    alloc: () => {
      const label = makeRemote("UILabel", {
        "initWithFrame:": (s, f) => { s.__props.frame = [f[0], f[1], f[2], f[3]]; return s; },
        "setText:": (s, v) => { s.__props.text = v; },
        "setTextAlignment:": (s, v) => { s.__props.textAlignment = v; },
        "setTextColor:": (s, v) => { s.__props.textColor = v; },
        "setBackgroundColor:": (s, v) => { s.__props.backgroundColor = v; },
        "setFont:": (s, v) => { s.__props.font = v; },
        "setClipsToBounds:": (s, v) => { s.__props.clipsToBounds = !!v; },
        layer: (s) => makeRemote("CALayer", {
          "setCornerRadius:": (l, v) => { s.__props.cornerRadius = v; },
        }, {}),
        "setAlpha:": (s, v) => { s.__props.alpha = v; },
        alpha: (s) => s.__props.alpha,
        "setHidden:": (s, v) => { s.__props.hidden = !!v; },
        "setFrame:": (s, f) => { s.__props.frame = [f[0], f[1], f[2], f[3]]; },
        frame: (s) => s.__props.frame.slice(),
      }, { frame: [0, 0, 0, 0], text: "", alpha: 1, hidden: false, superview: null });
      label.__props.__isLabel = true;
      state.createdLabels.push(label);
      return label;
    },
  });

  registerClass("UIColor", {
    clearColor: () => clearColor,
    whiteColor: () => whiteColor,
    systemBlueColor: () => blueColor,
    "colorWithRed:green:blue:alpha:": (s, r, g, b, a) => makeRemote("UIColor", {}, { color: "rgba", r, g, b, a }),
  });

  registerClass("UIFont", {
    "boldSystemFontOfSize:": () => fontMock,
  });

  const appProxy = makeRemote("SpringBoard", {
    windowSceneManager: () => sceneManager,
    keyWindow: () => currentScene().__props.mainWindow,
    "_simulateHomeButtonPressWithCompletion:": (s, completion) => {
      state.actions.push({ type: "home-completion", completion: completion === undefined ? "undefined" : completion });
    },
    _simulateHomeButtonPress: () => {
      state.actions.push({ type: "home-classic" });
    },
    _accessibilityFrontMostApplication: () => fgAppProxy(),
    // Optional guarded-context probes (present on modern SpringBoard builds, harmless when off).
    _isShowingModalSheet: () => state.modalSheetOpen,
    isShowingModalSheet: () => state.modalSheetOpen,
    _isKeyboardVisible: () => state.keyboardVisible,
    isKeyboardVisible: () => state.keyboardVisible,
  }, {});

  const fgAppProxy = () => makeRemote("SBApplication", {
    bundleIdentifier: () => state.fgBundleID,
    displayName: () => "Mock App",
  }, {});

  const sceneManager = makeRemote("SBWindowSceneManager", {
    activeDisplayWindowScene: () => currentScene(),
    embeddedDisplayWindowScene: () => currentScene(),
    connectedWindowScenes: () => [currentScene()],
  }, {});

  registerClass("UIApplication", { sharedApplication: () => appProxy });
  registerClass("SpringBoard", { sharedApplication: () => appProxy });

  // ---- Foreground app chain -----------------------------------------------------------------

  const elementProxy = () => {
    const entity = makeRemote("SBWorkspaceEntity", {
      applicationSceneEntity: () => makeRemote("SBApplicationSceneEntity", {
        application: () => fgAppProxy(),
      }, {}),
    }, {});
    return makeRemote("SBLayoutElement", {
      workspaceEntity: () => entity,
    }, {});
  };

  const switcherController = makeRemote("SBSwitcherController", {
    layoutStatePrimaryElement: () => (state.fgBundleID ? elementProxy() : null),
  }, {});

  const coordinatorInstance = makeRemote("SBMainSwitcherControllerCoordinator", {
    _activeDisplaySwitcherController: () => switcherController,
  }, {});

  registerClass("SBMainSwitcherControllerCoordinator", {
    _shim_activeSwitcherController: () => (state.selectorEnabled["_shim_activeSwitcherController"] === false ? null : switcherController),
    sharedInstanceIfExists: () => coordinatorInstance,
  });

  // ---- App switcher --------------------------------------------------------------------------

  const homeLayout = makeRemote("SBAppLayout", {}, { layout: "home" });

  const switcherView = makeRemote("UIView", {
    isHidden: () => !state.switcherOpen,
    window: () => (state.switcherOpen ? currentScene().__props.mainWindow : null),
  }, {});

  const switcherVC = makeRemote("SBMainSwitcherViewController", {
    viewIfLoaded: () => switcherView,
    "_dismissSwitcherNoninteractivelyToAppLayout:dismissFloatingSwitcher:animated:": (s, layout, floating, animated) => {
      const wasOpen = state.switcherOpen;
      state.actions.push({ type: "dismiss-switcher", layout, floating: !!floating, animated: !!animated, wasOpen });
      if (!wasOpen) return false;
      state.switcherOpen = false;
      return true;
    },
  }, {});

  registerClass("SBMainSwitcherViewController", {
    sharedInstance: () => switcherVC,
  });

  registerClass("SBAppLayout", {
    homeScreenAppLayout: () => homeLayout,
  });

  // ---- Guarded system contexts ---------------------------------------------------------------

  const lockScreenManager = makeRemote("SBLockScreenManager", {
    isLockScreenShowing: () => state.locked,
    isUILocked: () => state.locked,
    isLocked: () => state.locked,
  }, {});
  registerClass("SBLockScreenManager", {
    sharedInstanceIfExists: () => lockScreenManager,
    sharedInstance: () => lockScreenManager,
  });

  const controlCenterController = makeRemote("SBControlCenterController", {
    isPresented: () => state.controlCenterOpen,
    _isPresented: () => state.controlCenterOpen,
    isShowing: () => state.controlCenterOpen,
    isVisible: () => state.controlCenterOpen,
  }, {});
  registerClass("SBControlCenterController", {
    sharedInstanceIfExists: () => controlCenterController,
    sharedInstance: () => controlCenterController,
  });

  const keyboardFocusController = makeRemote("SBKeyboardFocusController", {
    isKeyboardVisible: () => state.keyboardVisible,
    keyboardVisible: () => state.keyboardVisible,
    hasKeyboardFocus: () => state.keyboardVisible,
  }, {});
  registerClass("SBKeyboardFocusController", {
    sharedInstanceIfExists: () => keyboardFocusController,
    sharedInstance: () => keyboardFocusController,
  });

  // ---- Legacy SBUIController (optional) -------------------------------------------------------

  const sbui = makeRemote("SBUIController", {
    clickedMenuButton: () => { state.actions.push({ type: "sbuicontroller", sel: "clickedMenuButton" }); return true; },
    handleHomeButtonSinglePressUp: () => { state.actions.push({ type: "sbuicontroller", sel: "handleHomeButtonSinglePressUp" }); return true; },
  }, {});
  registerClass("SBUIController", { sharedInstance: () => sbui });

  // ---- jinsb prelude -------------------------------------------------------------------------

  function cls(name) {
    if (state.classesEnabled[name] === false) return null;
    return classMocks[name] || null;
  }

  function hook(clsName, sel, fn) {
    if (state.options.hookFail) return false;
    if (!cls(clsName)) return false;
    const key = clsName + " " + sel;
    state.hooks[key] = fn;
    return true;
  }

  function views() { return []; }

  function after(seconds, fn) {
    state.timers.push({ seconds, fn, repeat: false, stopped: false });
  }

  function every(seconds, fn) {
    const timer = { seconds, fn, repeat: true, stopped: false };
    state.timers.push(timer);
    return () => { timer.stopped = true; };
  }

  function pref(key) {
    return state.prefs[key];
  }

  function onPrefs(fn) { state.onPrefsCallbacks.push(fn); }
  function onSwitch(fn) { state.onSwitchCallbacks.push(fn); }

  function whenGone(obj, sel, arg) {
    state.gone.push({ obj, sel, arg });
  }

  function log(...args) {
    state.logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  }

  const fakeDate = { now: () => state.now };

  let code = fs.readFileSync(TWEAK_PATH, "utf8");
  if (options.safeModeBuild) code = "var __X0_SAFE_MODE__ = true;\n" + code;
  const factory = new Function(
    "cls", "hook", "views", "after", "every", "pref", "onPrefs", "onSwitch", "whenGone", "log", "device", "Date",
    code
  );
  factory(cls, hook, views, after, every, pref, onPrefs, onSwitch, whenGone, log,
    { model: "iPhone17,1", system: "27.1", width: 390, height: 844, scale: 3, duo: false }, fakeDate);

  // ---- Harness API ---------------------------------------------------------------------------

  const api = {
    state,
    scenes: state.scenes,
    get logs() { return state.logs; },
    get actions() { return state.actions; },
    get windows() { return state.windows; },
    get overlayWindows() { return state.windows; },
    get labels() { return state.createdLabels; },

    windowByTag(tag) {
      return state.windows.find((w) => w.__props.tag === tag) || null;
    },
    stripWindow(side) {
      return api.windowByTag(side === "left" ? TAG_LEFT : TAG_RIGHT);
    },
    indicatorWindow() {
      return api.windowByTag(TAG_INDICATOR);
    },
    pill() {
      return state.createdLabels[state.createdLabels.length - 1] || null;
    },
    clearLogs() { state.logs.length = 0; },
    clearActions() { state.actions.length = 0; },

    advance(ms) { state.now += ms; },
    tickTimer() {
      for (const t of state.timers) if (!t.stopped && t.repeat) t.fn();
    },
    setPref(key, value) {
      state.prefs[key] = value;
      // jinsb only calls onPrefs while the tweak is active (switched on in the app).
      if (state.scriptActive) for (const fn of state.onPrefsCallbacks.slice()) fn();
    },
    setSwitch(on) {
      state.scriptActive = !!on;
      for (const fn of state.onSwitchCallbacks.slice()) fn(on);
    },
    setForeground(bundleID) { state.fgBundleID = bundleID; },
    setSwitcherOpen(open) { state.switcherOpen = open; },
    setLocked(locked) { state.locked = !!locked; },
    setControlCenterOpen(open) { state.controlCenterOpen = !!open; },
    setKeyboardVisible(visible) { state.keyboardVisible = !!visible; },
    setModalSheetOpen(open) { state.modalSheetOpen = !!open; },
    setSelectorEnabled(sel, enabled) { state.selectorEnabled[sel] = enabled; },
    setClassEnabled(name, enabled) { state.classesEnabled[name] = enabled; },
    resizeScene, useScene, currentScene,
    addScene(key, bounds) { return makeScene(key, bounds); },

    fireDeadman() {
      for (const rec of state.gone) rec.obj.call(rec.sel, rec.arg);
    },

    sendEvent(window, touches) {
      const touchProxies = touches.map((t) => makeRemote("UITouch", {
        phase: () => t.phase,
        "locationInView:": () => [t.x, t.y],
      }, {}));
      const setProxy = makeRemote("NSSet", { allObjects: () => touchProxies.slice() }, {});
      const event = makeRemote("UIEvent", { allTouches: () => setProxy }, {});
      const orig = () => { state.origSendEventCalls.push({ window }); };
      const hookFn = state.hooks["UIWindow sendEvent:"];
      if (!hookFn) throw new Error("sendEvent hook was not installed");
      return hookFn(window, orig, event);
    },

    touch(window, phase, x, y) {
      return api.sendEvent(window, [{ phase, x, y }]);
    },
    touchMulti(window, touches) {
      return api.sendEvent(window, touches);
    },

    logsMatching(substr) {
      return state.logs.filter((l) => l.includes(substr));
    },
  };

  return api;
}
