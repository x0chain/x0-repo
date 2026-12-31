// Logic tests for tweaks/gesturesxxvii/tweak.js against the mock jinsb bridge in tweak_harness.mjs.
// Run with: node tests/run_tweak_tests.mjs   (or bun tests/run_tweak_tests.mjs)

import assert from "node:assert/strict";
import { createHarness, TAG_LEFT, TAG_RIGHT, TAG_INDICATOR } from "./tweak_harness.mjs";

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
function approx(actual, expected, eps = 1e-6, msg = "") {
  assert.ok(typeof actual === "number" && Math.abs(actual - expected) <= eps,
    `${msg} expected ~${expected}, got ${actual}`);
}

// Performs a full pan on one edge. Returns nothing; assertions inspect logs/actions.
function pan(h, side, opts = {}) {
  const win = h.stripWindow(side);
  const y = opts.y ?? 300;
  const startX = opts.startX ?? (side === "left" ? 2 : 12);
  const dx = opts.dx ?? 48;
  const stepMs = opts.stepMs ?? 150;
  const dy = opts.dy ?? 0;
  const sign = side === "left" ? 1 : -1;
  const at = (d) => startX + sign * d;
  h.touch(win, 0, at(0), y);
  if (opts.releaseAfterBegin) {
    h.advance(stepMs);
    h.touch(win, 3, at(0), y);
    return;
  }
  const moves = opts.moves ?? [Math.round(dx * 0.5), dx];
  for (const m of moves) {
    h.advance(stepMs);
    h.touch(win, 1, at(m), y + dy);
  }
  h.advance(stepMs);
  h.touch(win, 3, at(dx), y + dy);
}

// ---------------------------------------------------------------------------------------------
// 1. Startup: overlay windows, indicator, deadman, hook
// ---------------------------------------------------------------------------------------------

test("startup creates two strips and a passive indicator, registers deadman, installs hook", () => {
  const h = createHarness();
  assert.equal(h.windows.length, 3, "expected left + right + indicator windows");
  const left = h.stripWindow("left");
  const right = h.stripWindow("right");
  const ind = h.indicatorWindow();

  assert.equal(left.__props.tag, TAG_LEFT);
  assert.equal(right.__props.tag, TAG_RIGHT);
  assert.equal(ind.__props.tag, TAG_INDICATOR);
  assert.equal(left.__props.windowLevel, 1099);
  assert.equal(right.__props.windowLevel, 1099);
  assert.equal(ind.__props.windowLevel, 1100);

  assert.equal(left.__props.hidden, false);
  assert.equal(right.__props.hidden, false);
  assert.equal(ind.__props.hidden, true);

  assert.deepEqual(left.__props.frame, [0, 64, 16, 746]);   // top = max(64, safeTop 59); bottom = max(32, safeBottom 34)
  assert.deepEqual(right.__props.frame, [374, 64, 16, 746]);
  assert.deepEqual(ind.__props.frame, [0, 0, 390, 844]);

  assert.equal(left.__props.userInteractionEnabled, true);
  assert.equal(right.__props.userInteractionEnabled, true);
  assert.equal(ind.__props.userInteractionEnabled, false, "indicator window must never take touches");
  assert.equal(left.__props.backgroundColor.__props.color, "clear");
  assert.equal(ind.__props.backgroundColor.__props.color, "clear");

  const pill = h.pill();
  assert.ok(pill, "pill label was created");
  assert.equal(pill.__props.hidden, true);
  assert.equal(pill.__props.alpha, 0);
  assert.equal(pill.__props.superview, ind);
  assert.equal(pill.__props.textAlignment, 1);
  assert.equal(pill.__props.clipsToBounds, true);
  assert.equal(pill.__props.cornerRadius, 15, "capsule radius must be half the shorter side (not height/2)");
  assert.deepEqual(pill.__props.frame.slice(2), [30, 42]);
  assert.equal(pill.__props.textColor.__props.color, "white");
  assert.equal(pill.__props.backgroundColor.__props.color, "systemBlue");
  assert.equal(pill.__props.font.__props.font, "bold18");

  assert.equal(h.state.gone.length, 3, "whenGone registered for every overlay window");
  const goneObjs = new Set(h.state.gone.map((g) => g.obj));
  assert.ok(goneObjs.has(left) && goneObjs.has(right) && goneObjs.has(ind));
  for (const g of h.state.gone) {
    assert.equal(g.sel, "setHidden:");
    assert.equal(g.arg, 1);
  }

  assert.equal(typeof h.state.hooks["UIWindow sendEvent:"], "function");
  assert.equal(h.state.timers.filter((t) => t.repeat).length, 1, "one maintenance timer");
  approx(h.state.timers[0].seconds, 1.0);
  assert.ok(h.logs.some((l) => l.includes("v0.1.1-alpha starting")));
  assert.ok(h.logs.some((l) => l.includes("ready: left=on right=on width=16pt action=back bridge=all")));
});

test("hook failure: no overlay windows are created (no invisible dead zones)", () => {
  const h = createHarness({ hookFail: true });
  assert.equal(h.windows.length, 0);
  assert.equal(h.labels.length, 0);
  assert.equal(h.state.gone.length, 0);
  assert.equal(h.state.timers.length, 0);
  assert.ok(h.logs.some((l) => l.includes("could not be hooked")));
});

// ---------------------------------------------------------------------------------------------
// 2-6. Gesture state machine on SpringBoard surface
// ---------------------------------------------------------------------------------------------

test("left-edge drag past commit distance performs Smart back via home fallback", () => {
  const h = createHarness();
  const left = h.stripWindow("left");

  h.advance(200);
  h.touch(left, 0, 2, 300);
  assert.ok(h.logs.some((l) => l.includes("gesture start: edge=left, surface=SpringBoard")));
  assert.equal(h.indicatorWindow().__props.hidden, false);
  const pill = h.pill();
  assert.equal(pill.__props.hidden, false);
  assert.equal(pill.__props.text, "\u2192");
  assert.deepEqual(pill.__props.frame, [4, 343, 30, 42]); // cy = 64 + 300
  approx(pill.__props.alpha, 0.35);

  h.advance(200);
  h.touch(left, 1, 20, 304); // dx 18 -> p .25, dy 4
  approx(pill.__props.alpha, 0.35 + 0.65 * 0.25);
  assert.equal(pill.__props.frame[0], 4 + Math.round(0.25 * 14));

  h.advance(200);
  h.touch(left, 1, 46, 301); // dx 44 -> p .611
  assert.equal(pill.__props.frame[0], 4 + Math.round((44 / 72) * 14));

  h.advance(100);
  h.touch(left, 3, 46, 301); // release at 61% -> commit
  assert.equal(h.indicatorWindow().__props.hidden, true);
  assert.equal(pill.__props.hidden, true);
  assert.equal(h.actions.length, 1);
  assert.deepEqual(h.actions[0], { type: "home-completion", completion: null });
  assert.ok(h.logs.some((l) => l.includes("gesture end: edge=left progress=0.61")));
  assert.ok(h.logs.some((l) => l.includes("-> commit")));
  assert.ok(h.logs.some((l) => l.includes("action=back gate=shell -> sent via SpringBoard -_simulateHomeButtonPressWithCompletion:")));

  // Events after the gesture ended do nothing.
  h.touch(left, 1, 80, 301);
  h.touch(left, 3, 80, 301);
  assert.equal(h.actions.length, 1);
});

test("slow short drag cancels without an action", () => {
  const h = createHarness();
  const left = h.stripWindow("left");
  h.touch(left, 0, 2, 300);
  h.advance(500);
  h.touch(left, 1, 20, 300); // dx 18 -> p .25
  h.advance(500);
  h.touch(left, 3, 20, 300); // avg 18 pt/s -> no fling, p < .3
  assert.equal(h.actions.length, 0);
  assert.equal(h.indicatorWindow().__props.hidden, true);
  assert.ok(h.logs.some((l) => l.includes("gesture end: edge=left progress=0.25")));
  assert.ok(h.logs.some((l) => l.includes("-> cancel")));
});

test("fast fling commits below the distance threshold, slow drag of same length does not", () => {
  const h = createHarness();
  const left = h.stripWindow("left");

  // 25 pt in 30 ms = 833 pt/s, progress .347 (>= .30) -> fling commit.
  h.touch(left, 0, 2, 300);
  h.advance(30);
  h.touch(left, 1, 27, 302);
  h.touch(left, 3, 27, 302);
  assert.equal(h.actions.length, 1, "fling should commit");
  assert.ok(h.logs.some((l) => l.includes("gesture end: edge=left progress=0.35") && l.includes("-> commit")));

  // Just under the default fling speed (800 pt/s): 24 pt in 35 ms = 686 pt/s -> cancel.
  h.clearActions();
  h.clearLogs();
  h.touch(left, 0, 2, 300);
  h.advance(35);
  h.touch(left, 1, 26, 300);
  h.touch(left, 3, 26, 300);
  assert.equal(h.actions.length, 0, "686 pt/s is below the 800 pt/s default fling speed");
  assert.ok(h.logs.some((l) => l.includes("-> cancel")));

  // Same 25 pt over 500 ms = 50 pt/s -> cancel.
  h.clearActions();
  h.clearLogs();
  h.touch(left, 0, 2, 300);
  h.advance(250);
  h.touch(left, 1, 14, 300);
  h.advance(250);
  h.touch(left, 1, 27, 300);
  h.advance(250);
  h.touch(left, 3, 27, 300);
  assert.equal(h.actions.length, 0, "slow drag of 35% should cancel");
  assert.ok(h.logs.some((l) => l.includes("-> cancel")));

  // Very fast but very short: 10 pt in 20 ms -> 500 pt/s & p .139 (< .30) -> cancel.
  h.clearActions();
  h.clearLogs();
  h.touch(left, 0, 2, 300);
  h.advance(20);
  h.touch(left, 1, 12, 300);
  h.advance(5);
  h.touch(left, 3, 12, 300);
  assert.equal(h.actions.length, 0, "short fast flick below minimum progress must cancel");
});

test("dead zone: vertical drift cancels, drift within dead zone still commits", () => {
  const h = createHarness();
  const left = h.stripWindow("left");

  h.touch(left, 0, 2, 300);
  h.advance(100);
  h.touch(left, 1, 20, 350); // dy 50 > 48
  assert.ok(h.logs.some((l) => l.includes("gesture cancelled: edge=left (vertical drift 50pt exceeds dead zone 48pt)")));
  assert.equal(h.indicatorWindow().__props.hidden, true);
  h.advance(100);
  h.touch(left, 3, 60, 350); // gesture already gone
  assert.equal(h.actions.length, 0);

  // dy 44 stays inside dead zone -> commit at 61%.
  h.clearLogs();
  h.touch(left, 0, 2, 300);
  h.advance(100);
  h.touch(left, 1, 30, 344);
  h.advance(100);
  h.touch(left, 3, 46, 344);
  assert.equal(h.actions.length, 1);

  // Moving back out through the edge cancels.
  h.clearActions();
  h.clearLogs();
  h.touch(left, 0, 12, 300);
  h.advance(100);
  h.touch(left, 1, 20, 300);
  h.advance(100);
  h.touch(left, 1, -6, 300); // dx -18 < -16
  assert.ok(h.logs.some((l) => l.includes("gesture cancelled: edge=left (moved back out through the edge)")));
  assert.equal(h.indicatorWindow().__props.hidden, true);
});

test("right edge mirrors the left, indicator arrow points inward and reaches the far side", () => {
  const h = createHarness();
  const right = h.stripWindow("right");
  const pill = h.pill();

  h.touch(right, 0, 12, 400);
  assert.equal(pill.__props.text, "\u2190");
  assert.equal(h.indicatorWindow().__props.hidden, false);
  h.advance(200);
  h.touch(right, 1, 7, 402); // inward 5 pt -> p .069
  approx(pill.__props.alpha, 0.35 + 0.65 * (5 / 72), 1e-6);
  h.advance(200);
  h.touch(right, 3, 7, 402);
  assert.equal(h.actions.length, 0, "6.9% release cancels");

  h.clearLogs();
  h.touch(right, 0, 12, 400);
  h.advance(200);
  h.touch(right, 1, 0, 400);   // inward 12 -> p .1667
  h.advance(200);
  h.touch(right, 1, -38, 400); // inward 50 -> p .694; local x may go negative (captured touch)
  h.advance(200);
  h.touch(right, 1, -60, 400); // inward 72 -> p 1.0
  assert.equal(pill.__props.frame[0], 390 - (4 + 14) - 30);
  approx(pill.__props.alpha, 1.0);
  h.advance(50);
  h.touch(right, 3, -60, 400);
  assert.equal(h.actions.length, 1);
  assert.equal(h.actions[0].type, "home-completion");
});

// ---------------------------------------------------------------------------------------------
// 7-9. Preferences, teardown and the jinsb tweak switch
// ---------------------------------------------------------------------------------------------

test("edge and width prefs re-layout strips without recreating windows; values are clamped", () => {
  const h = createHarness();
  const left = h.stripWindow("left");
  const right = h.stripWindow("right");

  h.setPref("left_edge", false);
  assert.equal(left.__props.hidden, true);
  assert.equal(right.__props.hidden, false);
  h.clearLogs();
  h.touch(left, 0, 2, 300); // hidden strip shouldn't receive events, but even if one arrives it is ignored
  assert.equal(h.logs.length, 0);
  assert.equal(h.indicatorWindow().__props.hidden, true);

  h.setPref("left_edge", true);
  assert.equal(left.__props.hidden, false);
  assert.equal(h.windows.length, 3);

  h.setPref("right_edge", false);
  assert.equal(right.__props.hidden, true);
  h.setPref("right_edge", true);
  assert.equal(right.__props.hidden, false);

  h.setPref("edge_width", 24);
  assert.deepEqual(left.__props.frame, [0, 64, 24, 746]);
  assert.deepEqual(right.__props.frame, [366, 64, 24, 746]);

  h.setPref("edge_width", 999); // clamped to 48
  assert.deepEqual(left.__props.frame, [0, 64, 48, 746]);
  assert.deepEqual(right.__props.frame, [342, 64, 48, 746]);

  h.setPref("edge_width", 1); // clamped to 6
  assert.equal(left.__props.frame[2], 6);

  h.setPref("edge_width", 16);
  h.setPref("top_margin", 100);
  h.setPref("bottom_margin", 40);
  assert.deepEqual(left.__props.frame, [0, 100, 16, 704]);

  // Margins never shrink below the safe-area insets.
  h.setPref("top_margin", 4);
  h.setPref("bottom_margin", 4);
  assert.deepEqual(left.__props.frame, [0, 59, 16, 844 - 59 - 34]);
  assert.equal(h.windows.length, 3, "no new windows were created");
});

test("master enabled switch tears down mid-gesture and re-enables cleanly", () => {
  const h = createHarness();
  const left = h.stripWindow("left");
  const right = h.stripWindow("right");
  const ind = h.indicatorWindow();

  h.touch(left, 0, 2, 300);
  h.advance(100);
  h.touch(left, 1, 30, 300);
  assert.equal(ind.__props.hidden, false);

  h.setPref("enabled", false);
  assert.equal(left.__props.hidden, true);
  assert.equal(right.__props.hidden, true);
  assert.equal(ind.__props.hidden, true);
  assert.ok(h.logs.some((l) => l.includes("gesture cancelled: edge=left (overlay is off)")));

  h.clearLogs();
  h.touch(left, 1, 60, 300);
  h.touch(left, 3, 60, 300);
  assert.equal(h.actions.length, 0);
  assert.equal(h.logs.length, 0, "events are ignored while disabled");

  h.tickTimer();
  assert.equal(left.__props.hidden, true, "maintenance keeps the overlay hidden");
  assert.equal(h.windows.length, 3);

  h.setPref("enabled", true);
  assert.equal(left.__props.hidden, false);
  assert.equal(right.__props.hidden, false);
  assert.equal(ind.__props.hidden, true);
  assert.equal(h.windows.length, 3);
  assert.equal(h.labels.length, 1);

  pan(h, "left");
  assert.equal(h.actions.length, 1);
});

test("jinsb tweak switch: off hides overlay, on re-reads prefs and re-applies", () => {
  const h = createHarness();
  const left = h.stripWindow("left");
  const right = h.stripWindow("right");
  const ind = h.indicatorWindow();

  h.setSwitch(false);
  assert.equal(left.__props.hidden, true);
  assert.equal(right.__props.hidden, true);
  assert.equal(ind.__props.hidden, true);
  assert.ok(h.logs.some((l) => l.includes("tweak switch off: overlay removed")));

  // Prefs changed while switched off do not reach the script (jinsb drops onPrefs then).
  h.setPref("left_edge", false);
  h.setPref("edge_width", 24);
  assert.equal(left.__props.hidden, true);

  h.setSwitch(true);
  assert.equal(left.__props.hidden, true, "left edge disabled in prefs read on switch-on");
  assert.equal(right.__props.hidden, false);
  assert.deepEqual(right.__props.frame, [366, 64, 24, 746]);
  assert.equal(h.windows.length, 3);
  assert.ok(h.logs.some((l) => l.includes("tweak switch on")));
});

test("indicator pref off: no indicator window is created until it is turned on", () => {
  const h = createHarness({ prefs: { show_indicator: false } });
  assert.equal(h.windows.length, 2);
  assert.equal(h.labels.length, 0);
  pan(h, "left");
  assert.equal(h.actions.length, 1, "gestures still work without the indicator");
  assert.ok(!h.logs.some((l) => l.includes("indicator")));

  h.clearActions();
  h.setPref("show_indicator", true);
  assert.equal(h.windows.length, 3);
  assert.equal(h.labels.length, 1);
  h.touch(h.stripWindow("left"), 0, 2, 300);
  h.advance(100);
  assert.equal(h.indicatorWindow().__props.hidden, false);
  h.setPref("show_indicator", false); // hides mid-gesture
  assert.equal(h.indicatorWindow().__props.hidden, true);
  h.advance(100);
  h.touch(h.stripWindow("left"), 1, 50, 300);
  h.advance(100);
  h.touch(h.stripWindow("left"), 3, 50, 300);
  assert.equal(h.actions.length, 1);
});

// ---------------------------------------------------------------------------------------------
// 10-12. app-bridge gating and actions
// ---------------------------------------------------------------------------------------------

test("app-bridge gating: default allow, deny list, exclude list, allow list, observe, off", () => {
  const h = createHarness({ fgBundleID: "com.example.app" });
  const left = h.stripWindow("left");

  // Default: All apps except exclusions; com.example.app is allowed.
  pan(h, "left");
  assert.equal(h.actions.length, 1, "allowed app should act");
  assert.ok(h.logs.some((l) => l.includes("surface=app com.example.app (app-bridge allow)")));
  assert.ok(h.logs.some((l) => l.includes("action=back gate=allow -> sent via")));

  // Default deny list contains com.apple.Preferences: indicator yes, action never.
  h.clearActions(); h.clearLogs();
  h.setForeground("com.apple.Preferences");
  h.touch(left, 0, 2, 300);
  h.advance(100);
  h.touch(left, 1, 20, 300);
  assert.equal(h.indicatorWindow().__props.hidden, false, "denied app still shows detection indicator");
  h.advance(100);
  h.touch(left, 1, 50, 300);
  h.advance(100);
  h.touch(left, 3, 50, 300);
  assert.equal(h.actions.length, 0);
  assert.ok(h.logs.some((l) => l.includes("action skipped: app-bridge gate 'deny' (surface=app com.apple.Preferences (denied))")));

  // User deny list entry.
  h.clearActions(); h.clearLogs();
  h.setForeground("com.example.app");
  h.setPref("bridge_deny", "com.apple.Preferences, com.example.app");
  pan(h, "left");
  assert.equal(h.actions.length, 0);
  assert.ok(h.logs.some((l) => l.includes("(denied)")));

  // Exclusion list: gesture is ignored completely (no indicator, no action).
  h.clearActions(); h.clearLogs();
  h.setPref("bridge_deny", "com.apple.springboard, com.apple.Preferences");
  h.setPref("bridge_exclude", "com.example.app");
  pan(h, "left");
  assert.equal(h.actions.length, 0);
  assert.equal(h.indicatorWindow().__props.hidden, true);
  assert.ok(h.logs.some((l) => l.includes("gesture ignored: surface=app com.example.app (excluded) (edge=left)")));
  assert.ok(!h.logs.some((l) => l.includes("gesture start")));

  // Wildcard exclusion that does not match.
  h.clearActions(); h.clearLogs();
  h.setPref("bridge_exclude", "com.other.*");
  pan(h, "left");
  assert.equal(h.actions.length, 1);

  // Allow list only, empty list -> ignored.
  h.clearActions(); h.clearLogs();
  h.setPref("bridge_mode", "Allow list only");
  h.setPref("bridge_allow", "");
  pan(h, "left");
  assert.equal(h.actions.length, 0);
  assert.ok(h.logs.some((l) => l.includes("gesture ignored: surface=app com.example.app (not in allow list)")));

  // Wildcard allow list -> allowed.
  h.clearActions(); h.clearLogs();
  h.setPref("bridge_allow", "com.other.*, com.example.*");
  pan(h, "left");
  assert.equal(h.actions.length, 1);

  // Case-insensitive exact allow list entry.
  h.clearActions(); h.clearLogs();
  h.setPref("bridge_allow", "COM.EXAMPLE.APP");
  pan(h, "left");
  assert.equal(h.actions.length, 1);

  // Non-matching allow list -> ignored.
  h.clearActions(); h.clearLogs();
  h.setPref("bridge_allow", "com.other.*");
  pan(h, "left");
  assert.equal(h.actions.length, 0);
  assert.ok(h.logs.some((l) => l.includes("not in allow list")));

  // Observe only: indicator shows, action is skipped.
  h.clearActions(); h.clearLogs();
  h.setPref("bridge_mode", "Observe only");
  h.touch(left, 0, 2, 300);
  h.advance(100);
  h.touch(left, 1, 50, 300);
  assert.equal(h.indicatorWindow().__props.hidden, false);
  h.advance(100);
  h.touch(left, 3, 50, 300);
  assert.equal(h.actions.length, 0);
  assert.ok(h.logs.some((l) => l.includes("action skipped: app-bridge gate 'observe'")));

  // Bridge Off: ignored in apps, still works on SpringBoard surfaces.
  h.clearActions(); h.clearLogs();
  h.setPref("bridge_mode", "Off");
  pan(h, "left");
  assert.equal(h.actions.length, 0);
  assert.ok(h.logs.some((l) => l.includes("gesture ignored: surface=app com.example.app (app-bridge Off)")));

  h.clearActions(); h.clearLogs();
  h.setForeground(null);
  pan(h, "left");
  assert.equal(h.actions.length, 1, "core-shell must work even when the app-bridge is Off");
  assert.ok(h.logs.some((l) => l.includes("action=back gate=shell -> sent via")));
});

test("safe mode: detects and shows indicator everywhere, never acts", () => {
  const h = createHarness({ prefs: { safe_mode: true, bridge_mode: "Off", bridge_exclude: "com.example.app" }, fgBundleID: "com.example.app" });
  const left = h.stripWindow("left");

  h.touch(left, 0, 2, 300);
  h.advance(100);
  h.touch(left, 1, 50, 300);
  assert.equal(h.indicatorWindow().__props.hidden, false, "safe mode still shows detection");
  h.advance(100);
  h.touch(left, 3, 50, 300);
  assert.equal(h.actions.length, 0);
  assert.ok(h.logs.some((l) => l.includes("surface=app com.example.app (safe mode)")));
  assert.ok(h.logs.some((l) => l.includes("action skipped: safe mode is on")));

  h.clearActions(); h.clearLogs();
  h.setForeground(null);
  pan(h, "left");
  assert.equal(h.actions.length, 0);
  assert.ok(h.logs.some((l) => l.includes("action skipped: safe mode is on")));

  // Leaving safe mode restores normal gating.
  h.clearActions(); h.clearLogs();
  h.setPref("safe_mode", false);
  h.setPref("bridge_mode", "All apps except exclusions");
  h.setPref("bridge_exclude", "");
  h.setPref("gesture_action", "Observe only"); // action-level observe
  pan(h, "left");
  assert.equal(h.actions.length, 0);
  assert.ok(h.logs.some((l) => l.includes("action skipped: gesture action is Observe only")));

  h.setPref("gesture_action", "Smart back");
  pan(h, "left");
  assert.equal(h.actions.length, 1);
});

test("SAFE_MODE packaging flag forces detect-only even if saved prefs try to re-enable actions", () => {
  const h = createHarness({
    safeModeBuild: true,
    fgBundleID: "com.example.app",
    prefs: { safe_mode: false, bridge_mode: "All apps except exclusions", bridge_exclude: "", gesture_action: "Smart back" },
  });
  const left = h.stripWindow("left");
  assert.ok(h.logs.some((l) => l.includes("ready:") && l.includes("SAFE MODE")));

  h.touch(left, 0, 2, 300);
  h.advance(100);
  h.touch(left, 1, 50, 300);
  assert.equal(h.indicatorWindow().__props.hidden, false);
  h.advance(100);
  h.touch(left, 3, 50, 300);
  assert.equal(h.actions.length, 0);
  assert.ok(h.logs.some((l) => l.includes("surface=app com.example.app (safe mode)")));
  assert.ok(h.logs.some((l) => l.includes("action skipped: safe mode is on")));

  // SpringBoard surfaces are detect-only too in a SAFE_MODE build.
  h.clearActions(); h.clearLogs();
  h.setForeground(null);
  pan(h, "left");
  assert.equal(h.actions.length, 0);
  assert.ok(h.logs.some((l) => l.includes("action skipped: safe mode is on")));
});

test("Smart back dismisses an open app switcher (verified selector) before pressing Home", () => {
  const h = createHarness({ fgBundleID: "com.example.app", switcherOpen: true });
  pan(h, "left"); // slow enough to commit by distance
  assert.equal(h.actions.length, 2);
  assert.equal(h.actions[0].type, "dismiss-switcher");
  assert.equal(h.actions[0].layout.__props.layout, "home");
  assert.equal(h.actions[0].floating, true);
  assert.equal(h.actions[0].animated, false);
  assert.equal(h.actions[0].wasOpen, true);
  assert.equal(h.actions[1].type, "home-completion");
  assert.equal(h.state.switcherOpen, false);
  assert.ok(h.logs.some((l) => l.includes("sent via SBMainSwitcherViewController dismiss-to-home + SpringBoard -_simulateHomeButtonPressWithCompletion:")));

  // Switcher closed: only the home fallback runs.
  h.clearActions(); h.clearLogs();
  h.setForeground("com.example.app");
  pan(h, "left");
  assert.equal(h.actions.length, 1);
  assert.equal(h.actions[0].type, "home-completion");
});

test("Home action skips the switcher dismissal", () => {
  const h = createHarness({ fgBundleID: "com.example.app", switcherOpen: true, prefs: { gesture_action: "Home (best-effort)" } });
  pan(h, "left");
  assert.equal(h.actions.length, 1);
  assert.equal(h.actions[0].type, "home-completion");
  assert.equal(h.state.switcherOpen, true, "dismiss selector not called for Home action");
  assert.ok(h.logs.some((l) => l.includes("action=home gate=allow -> sent via SpringBoard")));
});

test("home fallback chain: completion selector -> classic selector -> SBUIController -> none", () => {
  const h = createHarness();
  const left = h.stripWindow("left");

  pan(h, "left");
  assert.deepEqual(h.actions, [{ type: "home-completion", completion: null }]);

  h.clearActions(); h.clearLogs();
  h.setSelectorEnabled("_simulateHomeButtonPressWithCompletion:", false);
  pan(h, "left");
  assert.deepEqual(h.actions, [{ type: "home-classic" }]);
  assert.ok(h.logs.some((l) => l.includes("sent via SpringBoard -_simulateHomeButtonPress")));

  h.clearActions(); h.clearLogs();
  h.setSelectorEnabled("_simulateHomeButtonPress", false);
  h.setClassEnabled("SBUIController", true);
  pan(h, "left");
  assert.deepEqual(h.actions, [{ type: "sbuicontroller", sel: "clickedMenuButton" }]);
  assert.ok(h.logs.some((l) => l.includes("sent via SBUIController -clickedMenuButton")));

  // No home selector at all: Smart back still makes its last-resort switcher dismissal attempt,
  // which fails while the switcher is closed, and the log is honest that nothing was sent.
  h.clearActions(); h.clearLogs();
  h.setClassEnabled("SBUIController", false);
  pan(h, "left");
  assert.equal(h.actions.length, 1);
  assert.equal(h.actions[0].type, "dismiss-switcher");
  assert.equal(h.actions[0].wasOpen, false);
  assert.ok(h.logs.some((l) => l.includes("not sent (home=unavailable, dismissSwitcher=failed)")));

  // With the switcher open, the switcher dismissal is the one that works (no home selector needed).
  h.clearActions(); h.clearLogs();
  h.setSwitcherOpen(true);
  pan(h, "left");
  assert.equal(h.actions.length, 1);
  assert.equal(h.actions[0].type, "dismiss-switcher");
  assert.equal(h.actions[0].wasOpen, true);
  assert.ok(h.logs.some((l) => l.includes("sent via SBMainSwitcherViewController dismiss-to-home")));
  assert.equal(h.state.switcherOpen, false, "the verified dismissal selector alone closed the switcher");
});

test("foreground detection: legacy frontmost fallback and unknown-detector safety", () => {
  // Coordinator class missing, _accessibilityFrontMostApplication available.
  const h = createHarness({ coordinator: false, legacyFrontmost: true, fgBundleID: "com.example.app" });
  pan(h, "left");
  assert.equal(h.actions.length, 1);
  assert.ok(h.logs.some((l) => l.includes("surface=app com.example.app (app-bridge allow)")));

  // Deny list still applies through the legacy path.
  h.clearActions(); h.clearLogs();
  h.setForeground("com.apple.Preferences");
  pan(h, "left");
  assert.equal(h.actions.length, 0);
  assert.ok(h.logs.some((l) => l.includes("(denied)")));

  // No detector at all: warn once, treat as SpringBoard surface so core-shell keeps working.
  h.clearActions(); h.clearLogs();
  h.setSelectorEnabled("_accessibilityFrontMostApplication", false);
  h.setForeground("com.example.app");
  pan(h, "left");
  pan(h, "left");
  assert.equal(h.actions.length, 2);
  assert.equal(h.logs.filter((l) => l.includes("foreground-app detection is unavailable")).length, 1, "warning logged once");
  assert.ok(h.logs.some((l) => l.includes("gate=shell")));
});

// ---------------------------------------------------------------------------------------------
// 13-16. Robustness: multi-touch, cancel, watchdog, non-overlay events, deadman, geometry
// ---------------------------------------------------------------------------------------------

test("multi-touch, system cancel and watchdog abort the gesture and hide the indicator", () => {
  const h = createHarness();
  const left = h.stripWindow("left");
  const pill = h.pill();

  // Multi-touch.
  h.touch(left, 0, 2, 300);
  h.advance(100);
  h.touch(left, 1, 20, 300);
  h.touchMulti(left, [{ phase: 1, x: 25, y: 300 }, { phase: 0, x: 5, y: 500 }]);
  assert.ok(h.logs.some((l) => l.includes("gesture cancelled: edge=left (multi-touch or empty touch set)")));
  assert.equal(h.indicatorWindow().__props.hidden, true);
  assert.equal(pill.__props.hidden, true);
  h.advance(100);
  h.touch(left, 3, 60, 300);
  assert.equal(h.actions.length, 0);

  // System cancel phase.
  h.clearLogs();
  h.touch(left, 0, 2, 300);
  h.advance(100);
  h.touch(left, 1, 60, 300);
  h.advance(100);
  h.touch(left, 4, 60, 300);
  assert.ok(h.logs.some((l) => l.includes("gesture cancelled: edge=left (touch cancelled by the system)")));
  assert.equal(h.indicatorWindow().__props.hidden, true);
  assert.equal(h.actions.length, 0);

  // Watchdog.
  h.clearLogs();
  h.touch(left, 0, 2, 300);
  h.advance(100);
  h.touch(left, 1, 40, 300);
  assert.equal(h.indicatorWindow().__props.hidden, false);
  h.advance(12100);
  h.tickTimer();
  assert.ok(h.logs.some((l) => l.includes("gesture cancelled: edge=left (gesture watchdog)")));
  assert.equal(h.indicatorWindow().__props.hidden, true);
  h.advance(100);
  h.touch(left, 3, 70, 300);
  assert.equal(h.actions.length, 0);
});

test("events on windows that are not ours pass straight through the hook", () => {
  const h = createHarness();
  const main = h.currentScene().__props.mainWindow;
  h.clearLogs();

  h.touch(main, 0, 2, 300);
  h.advance(50);
  h.touch(main, 1, 40, 300);
  h.advance(50);
  h.touch(main, 3, 60, 300);
  assert.equal(h.state.origSendEventCalls.length, 3);
  assert.equal(h.actions.length, 0);
  assert.equal(h.logs.length, 0);
  assert.equal(h.indicatorWindow().__props.hidden, true);

  // Our strip events call orig() too (window still gets its normal sendEvent).
  h.touch(h.stripWindow("left"), 0, 2, 300);
  assert.equal(h.state.origSendEventCalls.length, 4);
});

test("deadman hides every overlay window, including a visible indicator", () => {
  const h = createHarness();
  const left = h.stripWindow("left");
  const right = h.stripWindow("right");
  const ind = h.indicatorWindow();

  h.touch(left, 0, 2, 300);
  h.advance(100);
  h.touch(left, 1, 40, 300);
  assert.equal(ind.__props.hidden, false);

  h.fireDeadman();
  assert.equal(left.__props.hidden, true);
  assert.equal(right.__props.hidden, true);
  assert.equal(ind.__props.hidden, true);
});

test("geometry changes: resize re-layouts, mid-gesture resize aborts, scene switch re-attaches", () => {
  const h = createHarness();
  const left = h.stripWindow("left");
  const right = h.stripWindow("right");
  const ind = h.indicatorWindow();
  const cover = h.currentScene();

  // Phone rotates to landscape.
  h.resizeScene("cover", { w: 844, h: 390, safeTop: 0, safeBottom: 21 });
  h.tickTimer();
  assert.deepEqual(left.__props.frame, [0, 64, 16, 294]); // top max(64,0); bottom max(32,21)=32; 390-64-32=294
  assert.deepEqual(right.__props.frame, [828, 64, 16, 294]);
  assert.deepEqual(ind.__props.frame, [0, 0, 844, 390]);

  // A resize during an active gesture aborts it.
  h.clearLogs();
  h.touch(left, 0, 2, 200);
  h.advance(100);
  h.touch(left, 1, 50, 200);
  assert.equal(ind.__props.hidden, false);
  h.resizeScene("cover", { w: 390, h: 844, safeTop: 59, safeBottom: 34 });
  h.tickTimer();
  assert.ok(h.logs.some((l) => l.includes("gesture cancelled: edge=left (display geometry changed)")));
  assert.equal(ind.__props.hidden, true);
  h.advance(100);
  h.touch(left, 3, 50, 300);
  assert.equal(h.actions.length, 0);

  // Duo-style scene switch: overlay windows move to the active scene and re-layout there.
  h.addScene("inner", { w: 669, h: 951, safeTop: 24, safeBottom: 20 });
  h.useScene("inner");
  h.tickTimer();
  const inner = h.scenes.inner;
  assert.equal(left.__props.windowScene, inner);
  assert.equal(right.__props.windowScene, inner);
  assert.equal(ind.__props.windowScene, inner);
  assert.deepEqual(left.__props.frame, [0, 64, 16, 855]); // 951 - top 64 - bottom max(margin 32, safe 20)
  assert.deepEqual(right.__props.frame, [653, 64, 16, 855]);
  assert.deepEqual(ind.__props.frame, [0, 0, 669, 951]);
  assert.ok(inner.call("windows").includes(left));
  assert.ok(!h.scenes.cover.call("windows").includes(left));
  assert.equal(h.windows.length, 3, "windows are moved, not recreated");

  // Gestures keep working on the new scene.
  h.clearActions();
  pan(h, "left");
  assert.equal(h.actions.length, 1);

  // Active scene disappears entirely: overlay hides and retries on the next tick.
  h.useScene("cover");
  h.setClassEnabled("UIApplication", false);
  h.setClassEnabled("SpringBoard", false);
  h.clearLogs();
  h.tickTimer();
  assert.equal(left.__props.hidden, true);
  assert.ok(h.logs.some((l) => l.includes("waiting for an active SpringBoard window scene")));
  h.setClassEnabled("UIApplication", true);
  h.tickTimer();
  assert.equal(left.__props.hidden, false);
  assert.equal(left.__props.windowScene, cover);
});

// ---------------------------------------------------------------------------------------------
// 17-19. Geometry regressions: capsule radius, frame clamping, safe-area fallback
// ---------------------------------------------------------------------------------------------

test("indicator pill keeps a true capsule radius and clamps inside tiny displays", () => {
  const h = createHarness();
  const left = h.stripWindow("left");
  const pill = h.pill();
  assert.equal(pill.__props.cornerRadius, 15);

  // A very narrow/short scene still produces a uniform, screen-clamped pill.
  h.resizeScene("cover", { w: 28, h: 80, safeTop: 0, safeBottom: 0 });
  h.setPref("top_margin", 0);
  h.setPref("bottom_margin", 0);
  h.tickTimer();
  h.touch(left, 0, 2, 20);
  h.advance(50);
  h.touch(left, 1, 20, 20);
  const frame = pill.__props.frame;
  assert.ok(frame[0] >= 0 && frame[1] >= 0, `pill origin must stay on-screen: ${frame}`);
  assert.ok(frame[0] + frame[2] <= 28, `pill must fit scene width: ${frame}`);
  assert.ok(frame[1] + frame[3] <= 80, `pill must fit scene height: ${frame}`);
  const ratio = frame[2] / frame[3];
  assert.ok(Math.abs(ratio - 30 / 42) < 0.06, `pill aspect ratio must stay uniform, got ${ratio}`);
  approx(pill.__props.cornerRadius, Math.min(frame[2], frame[3]) / 2, 1e-6);
  assert.ok(pill.__props.cornerRadius <= Math.min(frame[2], frame[3]) / 2);
});

test("zero/missing safe-area insets fall back to Dynamic Island iPhone insets", () => {
  const h = createHarness({ prefs: { top_margin: 24, bottom_margin: 12 } });
  const left = h.stripWindow("left");

  h.resizeScene("cover", { w: 390, h: 844, safeTop: 0, safeBottom: 0 });
  h.tickTimer();
  assert.equal(left.__props.frame[1], 59, "portrait top falls back to Dynamic Island inset");
  assert.equal(left.__props.frame[3], 844 - 59 - 34, "portrait bottom falls back to home-indicator inset");

  h.resizeScene("cover", { w: 844, h: 390, safeTop: 0, safeBottom: 0 });
  h.tickTimer();
  assert.equal(left.__props.frame[1], 24, "landscape top stays at configured margin");
  assert.equal(left.__props.frame[3], 390 - 24 - 21, "landscape bottom falls back to 21 pt");
});

test("safe-area insets are aggregated across scene windows rather than taking the first", () => {
  const h = createHarness();
  const left = h.stripWindow("left");
  const scene = h.currentScene();
  // Add a second non-overlay window with larger insets; sceneBounds uses max across windows.
  const extra = {
    __h: {},
    __cls: "SBWindow",
    __props: { frame: [0, 0, 390, 844] },
    call(sel) {
      if (sel === "tag") return 999;
      if (sel === "bounds") return [0, 0, 390, 844];
      if (sel === "safeAreaInsets") return [62, 0, 34, 0];
      if (sel === "respondsToSelector:") return arguments[1] === "tag" || arguments[1] === "bounds" || arguments[1] === "safeAreaInsets" || arguments[1] === "respondsToSelector:";
      throw new Error("unexpected " + sel);
    },
  };
  scene.__methods.windows = () => [scene.__props.mainWindow, extra];
  h.resizeScene("cover", { w: 390, h: 844, safeTop: 40, safeBottom: 20 });
  h.setPref("top_margin", 24);
  h.setPref("bottom_margin", 12);
  h.tickTimer();
  assert.equal(left.__props.frame[1], 62);
  assert.equal(left.__props.frame[3], 844 - 62 - 34);
});

// ---------------------------------------------------------------------------------------------
// 20-21. Context guards and broader routing
// ---------------------------------------------------------------------------------------------

test("guarded contexts ignore edge gestures (lock screen, Control Center, keyboard, modal sheet)", () => {
  const cases = [
    [{ locked: true }, "lock screen", "setLocked"],
    [{ controlCenterOpen: true }, "Control Center", "setControlCenterOpen"],
    [{ keyboardVisible: true }, "keyboard / text entry", "setKeyboardVisible"],
    [{ modalSheetOpen: true }, "modal sheet", "setModalSheetOpen"],
  ];
  for (const [options, needle] of cases) {
    const h = createHarness(options);
    const left = h.stripWindow("left");
    pan(h, "left");
    assert.equal(h.actions.length, 0, `${needle} must not trigger an action`);
    assert.equal(h.indicatorWindow().__props.hidden, true, `${needle} must not show the indicator`);
    assert.ok(h.logs.some((l) => l.includes("gesture ignored: guarded context: " + needle)),
      `expected guard log for ${needle}, got: ${h.logs.join(" | ")}`);
  }

  // Guard state appearing mid-gesture cancels the action at commit time too.
  const h = createHarness();
  const left = h.stripWindow("left");
  h.touch(left, 0, 2, 300);
  h.advance(100);
  h.touch(left, 1, 50, 300);
  assert.equal(h.indicatorWindow().__props.hidden, false);
  h.setLocked(true);
  h.advance(100);
  h.touch(left, 3, 50, 300);
  assert.equal(h.actions.length, 0);
  assert.ok(h.logs.some((l) => l.includes("guarded")));

  // Clearing the guard restores normal routing.
  h.clearActions(); h.clearLogs();
  h.setLocked(false);
  pan(h, "left");
  assert.equal(h.actions.length, 1);
});

test("unlocked foreground apps and shell surfaces are both routed, guards do not leak", () => {
  const h = createHarness({ fgBundleID: "com.example.app" });
  pan(h, "left");
  assert.equal(h.actions.length, 1);
  assert.ok(h.logs.some((l) => l.includes("surface=app com.example.app (app-bridge allow)")));

  h.clearActions(); h.clearLogs();
  h.setForeground(null);
  pan(h, "left");
  assert.equal(h.actions.length, 1);
  assert.ok(h.logs.some((l) => l.includes("surface=SpringBoard")));
});

// ---------------------------------------------------------------------------------------------

let passed = 0;
let failed = 0;
for (const t of tests) {
  try {
    t.fn();
    passed++;
    console.log("ok   - " + t.name);
  } catch (e) {
    failed++;
    console.error("FAIL - " + t.name);
    console.error((e && e.stack) ? e.stack : String(e));
  }
}
console.log(`\n${passed} passed, ${failed} failed, ${tests.length} total`);
if (failed > 0) process.exit(1);
