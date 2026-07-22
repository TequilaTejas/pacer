(function () {
  "use strict";

  // ============================================================
  // Constants
  // ============================================================

  var STORAGE_SESSION_KEY = "pacer.session.v1";
  var STORAGE_MUTED_KEY = "pacer.muted.v1";

  var TIMER_PRESETS = {
    "60": { durationMin: 60, nudgeIntervalMin: 15 },
    "90": { durationMin: 90, nudgeIntervalMin: 20 }
  };

  var WB_PLANS = {
    "60": [
      {
        name: "Frame it",
        minutes: 15,
        items: [
          "Ask clarifying questions",
          "Business, company & user objectives",
          "Reframe the problem statement",
          "User segments & their motivations",
          "Stakeholder analysis — think user vs customer, if needed"
        ]
      },
      {
        name: "Pain → ideas",
        minutes: 15,
        items: [
          "List all pain points",
          "Reverse pain points into How-Might-We statements",
          "Ideate on each HMW",
          "Pros & cons of each idea"
        ]
      },
      {
        name: "Prioritize",
        minutes: 10,
        items: [
          "Pick top HMWs / ideas",
          "Plot ideas on effort vs impact",
          "Write the job-to-be-done per idea"
        ]
      },
      {
        name: "Design & wrap",
        minutes: 20,
        items: [
          "Wireframe sketches",
          "What could go wrong (risks)",
          "Metrics to watch",
          "Summarize everything"
        ]
      }
    ],
    "75": [
      {
        name: "Frame it",
        minutes: 20,
        items: [
          "Ask clarifying questions",
          "Business, company & user objectives",
          "Reframe the problem statement",
          "User segments & their motivations",
          "Stakeholder analysis — think user vs customer, if needed"
        ]
      },
      {
        name: "Pain → ideas",
        minutes: 20,
        items: [
          "List all pain points",
          "Reverse pain points into How-Might-We statements",
          "Ideate on each HMW",
          "Pros & cons of each idea"
        ]
      },
      {
        name: "Prioritize",
        minutes: 10,
        items: [
          "Pick top HMWs / ideas",
          "Plot ideas on effort vs impact",
          "Write the job-to-be-done per idea"
        ]
      },
      {
        name: "Design & wrap",
        minutes: 25,
        items: [
          "Wireframe sketches",
          "What could go wrong (risks)",
          "Metrics to watch",
          "Summarize everything"
        ]
      }
    ]
  };

  // ============================================================
  // State
  // ============================================================

  // in-memory only, not persisted: last computed "done" summary so the
  // done screen can render right after finish, even though the running
  // session record is cleared from storage per spec.
  var transientDoneSummary = null;

  var state = null; // the persisted running/paused session, or null when idle
  var uiMode = "timer"; // which tab is showing; independent of a running session's mode
  var muted = false;

  function loadMuted() {
    try {
      return localStorage.getItem(STORAGE_MUTED_KEY) === "1";
    } catch (e) {
      return false;
    }
  }

  function saveMuted(val) {
    try {
      localStorage.setItem(STORAGE_MUTED_KEY, val ? "1" : "0");
    } catch (e) {
      /* ignore */
    }
  }

  function loadSession() {
    try {
      var raw = localStorage.getItem(STORAGE_SESSION_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.mode || !parsed.startedAt) return null;
      // drop sessions whose plan no longer exists (e.g. the old 90-min plan)
      if (parsed.mode === "whiteboard" && !WB_PLANS[parsed.presetKey]) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function saveSession() {
    try {
      if (state) {
        localStorage.setItem(STORAGE_SESSION_KEY, JSON.stringify(state));
      } else {
        localStorage.removeItem(STORAGE_SESSION_KEY);
      }
    } catch (e) {
      /* ignore */
    }
  }

  function clearSession() {
    state = null;
    try {
      localStorage.removeItem(STORAGE_SESSION_KEY);
    } catch (e) {
      /* ignore */
    }
  }

  // ============================================================
  // Time helpers
  // ============================================================

  function now() {
    return Date.now();
  }

  function getElapsedMs(s) {
    var end = s.pausedSince != null ? s.pausedSince : now();
    var elapsed = end - s.startedAt - s.accumulatedPauseMs;
    return Math.max(0, elapsed);
  }

  // Whiteboard-only: real elapsed time plus any time manually banked via
  // "Next phase" / "Finish early". The `|| 0` guard lets a session
  // persisted before bankedMs existed resume without throwing. Timer mode
  // never banks time and stays on plain getElapsedMs.
  function getEffectiveElapsedMs(s) {
    return getElapsedMs(s) + (s.bankedMs || 0);
  }

  function formatClock(ms, useHours) {
    var totalSec = Math.max(0, Math.round(ms / 1000));
    var h = Math.floor(totalSec / 3600);
    var m = Math.floor((totalSec % 3600) / 60);
    var s = totalSec % 60;
    var pad = function (n) {
      return n < 10 ? "0" + n : "" + n;
    };
    if (useHours) {
      return h + ":" + pad(m) + ":" + pad(s);
    }
    return pad(m) + ":" + pad(s);
  }

  function formatMinSec(ms) {
    var totalSec = Math.max(0, Math.round(ms / 1000));
    var m = Math.floor(totalSec / 60);
    var s = totalSec % 60;
    return m + ":" + (s < 10 ? "0" + s : "" + s);
  }

  // ============================================================
  // Audio: synthesized chimes + speech
  // ============================================================

  var audioCtx = null;

  function ensureAudioContext() {
    if (audioCtx) return audioCtx;
    var Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    try {
      audioCtx = new Ctor();
    } catch (e) {
      audioCtx = null;
    }
    return audioCtx;
  }

  function playTone(ctx, freq, startTime, duration, peakGain) {
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.05);
  }

  function playChime(kind) {
    if (muted) return;
    var ctx = ensureAudioContext();
    if (!ctx) return;
    try {
      if (ctx.state === "suspended") ctx.resume();
      var t0 = ctx.currentTime;
      if (kind === "end") {
        // three-note ascending chime
        playTone(ctx, 660, t0, 0.35, 0.18);
        playTone(ctx, 880, t0 + 0.18, 0.35, 0.18);
        playTone(ctx, 1320, t0 + 0.36, 0.5, 0.2);
      } else {
        // two-note bell: ~880Hz then ~1320Hz, ~0.8s total
        playTone(ctx, 880, t0, 0.4, 0.2);
        playTone(ctx, 1320, t0 + 0.25, 0.55, 0.18);
      }
    } catch (e) {
      /* ignore audio failures */
    }
  }

  function speak(text) {
    if (muted) return;
    if (!("speechSynthesis" in window)) return;
    try {
      var utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1;
      utter.volume = 1;
      // small delay so the chime's tail doesn't overlap the voice
      window.setTimeout(function () {
        try {
          window.speechSynthesis.speak(utter);
        } catch (e) {
          /* ignore */
        }
      }, 550);
    } catch (e) {
      /* ignore */
    }
  }

  // iOS unlock: call from inside a user-gesture handler (Start button tap).
  function unlockAudioForIOS() {
    var ctx = ensureAudioContext();
    if (ctx && ctx.state === "suspended") {
      try {
        ctx.resume();
      } catch (e) {
        /* ignore */
      }
    }
    if ("speechSynthesis" in window) {
      try {
        var silent = new SpeechSynthesisUtterance(" ");
        silent.volume = 0;
        window.speechSynthesis.speak(silent);
      } catch (e) {
        /* ignore */
      }
    }
  }

  // ============================================================
  // Wake lock
  // ============================================================

  var wakeLockSentinel = null;

  function requestWakeLock() {
    if (!("wakeLock" in navigator)) return;
    try {
      navigator.wakeLock
        .request("screen")
        .then(function (sentinel) {
          wakeLockSentinel = sentinel;
        })
        .catch(function () {
          /* ignore: unsupported or denied */
        });
    } catch (e) {
      /* ignore */
    }
  }

  function releaseWakeLock() {
    if (wakeLockSentinel) {
      try {
        wakeLockSentinel.release();
      } catch (e) {
        /* ignore */
      }
      wakeLockSentinel = null;
    }
  }

  document.addEventListener("visibilitychange", function () {
    if (
      document.visibilityState === "visible" &&
      state &&
      state.status === "running" &&
      state.pausedSince == null
    ) {
      requestWakeLock();
    }
  });

  // ============================================================
  // DOM refs
  // ============================================================

  var el = {
    muteBtn: document.getElementById("muteBtn"),
    tabs: document.querySelectorAll(".tab"),

    timerView: document.getElementById("timer-view"),
    timerSetup: document.getElementById("timer-setup"),
    timerRunning: document.getElementById("timer-running"),
    timerDone: document.getElementById("timer-done"),
    presetBtns: document.querySelectorAll(".preset-btn"),
    customFields: document.getElementById("timer-custom-fields"),
    customDuration: document.getElementById("customDuration"),
    customNudge: document.getElementById("customNudge"),
    timerStartBtn: document.getElementById("timerStartBtn"),
    timerCountdown: document.getElementById("timerCountdown"),
    timerProgressFill: document.getElementById("timerProgressFill"),
    timerMeta: document.getElementById("timerMeta"),
    timerPauseBtn: document.getElementById("timerPauseBtn"),
    timerResetBtn: document.getElementById("timerResetBtn"),
    timerDoneSub: document.getElementById("timerDoneSub"),
    timerDoneResetBtn: document.getElementById("timerDoneResetBtn"),

    wbView: document.getElementById("whiteboard-view"),
    wbSetup: document.getElementById("wb-setup"),
    wbRunning: document.getElementById("wb-running"),
    wbDone: document.getElementById("wb-done"),
    wbPresetBtns: document.querySelectorAll(".wb-preset-btn"),
    wbStartBtn: document.getElementById("wbStartBtn"),
    wbPhaseLine: document.getElementById("wbPhaseLine"),
    wbOverallLine: document.getElementById("wbOverallLine"),
    wbAheadLine: document.getElementById("wbAheadLine"),
    wbNextPhaseBtn: document.getElementById("wbNextPhaseBtn"),
    wbSegments: document.getElementById("wbSegments"),
    wbCarryover: document.getElementById("wbCarryover"),
    wbChecklist: document.getElementById("wbChecklist"),
    wbUpcoming: document.getElementById("wbUpcoming"),
    wbPauseBtn: document.getElementById("wbPauseBtn"),
    wbResetBtn: document.getElementById("wbResetBtn"),
    wbDoneSummary: document.getElementById("wbDoneSummary"),
    wbDoneResetBtn: document.getElementById("wbDoneResetBtn")
  };

  // ============================================================
  // Setup-screen selection (not persisted until Start is pressed)
  // ============================================================

  var pendingTimerPreset = null; // "60" | "90" | "custom"
  var pendingWbPreset = null; // "60" | "90"

  el.presetBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      pendingTimerPreset = btn.getAttribute("data-preset");
      el.presetBtns.forEach(function (b) {
        b.classList.toggle("selected", b === btn);
      });
      el.customFields.hidden = pendingTimerPreset !== "custom";
      el.timerStartBtn.disabled = false;
    });
  });

  el.wbPresetBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      pendingWbPreset = btn.getAttribute("data-preset");
      el.wbPresetBtns.forEach(function (b) {
        b.classList.toggle("selected", b === btn);
      });
      el.wbStartBtn.disabled = false;
    });
  });

  // ============================================================
  // Tabs
  // ============================================================

  el.tabs.forEach(function (tab) {
    tab.addEventListener("click", function () {
      if (tab.disabled) return;
      uiMode = tab.getAttribute("data-mode");
      renderAll();
    });
  });

  function syncTabsWithState() {
    // If a session is actively running/paused, lock the tabs to its mode
    // so you can't accidentally wander away from a live timer.
    var lockedMode = state && state.status !== "done" ? state.mode : null;
    if (lockedMode) uiMode = lockedMode;

    el.tabs.forEach(function (tab) {
      var mode = tab.getAttribute("data-mode");
      var isActive = mode === uiMode;
      tab.classList.toggle("active", isActive);
      tab.setAttribute("aria-selected", isActive ? "true" : "false");
      tab.disabled = !!lockedMode && mode !== lockedMode;
    });
  }

  // ============================================================
  // Mute toggle
  // ============================================================

  function updateMuteBtn() {
    el.muteBtn.textContent = muted ? "Unmute" : "Mute";
    el.muteBtn.setAttribute("aria-pressed", muted ? "true" : "false");
  }

  el.muteBtn.addEventListener("click", function () {
    muted = !muted;
    saveMuted(muted);
    updateMuteBtn();
  });

  // ============================================================
  // Starting sessions
  // ============================================================

  function startTimerSession() {
    unlockAudioForIOS();

    var durationMin, nudgeIntervalMin, presetKey;
    if (pendingTimerPreset === "custom") {
      durationMin = clampInt(el.customDuration.value, 1, 1440, 45);
      nudgeIntervalMin = clampInt(el.customNudge.value, 1, 1440, 10);
      presetKey = "custom";
    } else {
      var preset = TIMER_PRESETS[pendingTimerPreset];
      durationMin = preset.durationMin;
      nudgeIntervalMin = preset.nudgeIntervalMin;
      presetKey = pendingTimerPreset;
    }

    state = {
      mode: "timer",
      status: "running",
      presetKey: presetKey,
      durationMin: durationMin,
      nudgeIntervalMin: nudgeIntervalMin,
      startedAt: now(),
      pausedSince: null,
      accumulatedPauseMs: 0,
      lastNudgeCount: 0,
      finished: false
    };
    saveSession();
    requestWakeLock();
    renderAll();
  }

  function startWhiteboardSession() {
    unlockAudioForIOS();

    var plan = WB_PLANS[pendingWbPreset];
    var durationMin = plan.reduce(function (sum, p) {
      return sum + p.minutes;
    }, 0);

    var checklist = {};
    plan.forEach(function (phase, i) {
      checklist[i] = phase.items.map(function () {
        return false;
      });
    });

    state = {
      mode: "whiteboard",
      status: "running",
      presetKey: pendingWbPreset,
      durationMin: durationMin,
      startedAt: now(),
      pausedSince: null,
      accumulatedPauseMs: 0,
      lastNudgeCount: 0, // number of phase-boundaries announced (index 0 = phase 1 start)
      checklist: checklist,
      bankedMs: 0, // time manually banked via "Next phase" / "Finish early"
      finished: false
    };
    saveSession();
    requestWakeLock();
    renderAll();
  }

  function clampInt(val, min, max, fallback) {
    var n = parseInt(val, 10);
    if (isNaN(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  el.timerStartBtn.addEventListener("click", function () {
    if (!pendingTimerPreset) return;
    startTimerSession();
  });

  el.wbStartBtn.addEventListener("click", function () {
    if (!pendingWbPreset) return;
    startWhiteboardSession();
  });

  // ============================================================
  // Pause / Resume / Reset
  // ============================================================

  function pauseSession() {
    if (!state || state.status !== "running" || state.pausedSince != null) return;
    state.pausedSince = now();
    saveSession();
    releaseWakeLock();
    renderAll();
  }

  function resumeSession() {
    if (!state || state.pausedSince == null) return;
    state.accumulatedPauseMs += now() - state.pausedSince;
    state.pausedSince = null;
    saveSession();
    requestWakeLock();
    renderAll();
  }

  function resetSession() {
    clearSession();
    transientDoneSummary = null;
    pendingTimerPreset = null;
    pendingWbPreset = null;
    el.presetBtns.forEach(function (b) {
      b.classList.remove("selected");
    });
    el.wbPresetBtns.forEach(function (b) {
      b.classList.remove("selected");
    });
    el.timerStartBtn.disabled = true;
    el.wbStartBtn.disabled = true;
    el.customFields.hidden = true;
    releaseWakeLock();
    renderAll();
  }

  el.timerPauseBtn.addEventListener("click", function () {
    if (!state) return;
    if (state.pausedSince != null) {
      resumeSession();
      el.timerPauseBtn.textContent = "Pause";
    } else {
      pauseSession();
      el.timerPauseBtn.textContent = "Resume";
    }
  });

  el.wbPauseBtn.addEventListener("click", function () {
    if (!state) return;
    if (state.pausedSince != null) {
      resumeSession();
      el.wbPauseBtn.textContent = "Pause";
    } else {
      pauseSession();
      el.wbPauseBtn.textContent = "Resume";
    }
  });

  el.wbNextPhaseBtn.addEventListener("click", function () {
    if (!state || state.mode !== "whiteboard" || state.pausedSince != null) return;
    var plan = wbPlanFor(state);
    var bounds = wbBoundariesMin(plan);
    var boundsMs = bounds.map(function (m) {
      return m * 60000;
    });
    var durationMs = state.durationMin * 60000;
    var effectiveElapsedMs = getEffectiveElapsedMs(state);
    var phaseIdx = currentPhaseIndex(bounds, effectiveElapsedMs / 60000);
    var phaseEndMs = phaseIdx + 1 < boundsMs.length ? boundsMs[phaseIdx + 1] : durationMs;
    var delta = phaseEndMs - effectiveElapsedMs;
    if (delta > 0) {
      state.bankedMs = (state.bankedMs || 0) + delta;
      saveSession();
    }
    // Don't fire the phase-change chime/voice here directly — let the
    // normal tick/render path detect the newly eligible boundary so it
    // fires exactly once, the same way a natural boundary crossing does.
    renderAll();
  });

  el.timerResetBtn.addEventListener("click", resetSession);
  el.wbResetBtn.addEventListener("click", resetSession);
  el.timerDoneResetBtn.addEventListener("click", resetSession);
  el.wbDoneResetBtn.addEventListener("click", resetSession);

  // ============================================================
  // Timer mode: nudge math + render
  // ============================================================

  function timerNudgeTimesMin(s) {
    var times = [];
    for (var t = s.nudgeIntervalMin; t < s.durationMin; t += s.nudgeIntervalMin) {
      times.push(t);
    }
    return times;
  }

  function tickTimer() {
    var s = state;
    var elapsedMs = getElapsedMs(s);
    var durationMs = s.durationMin * 60000;
    var remainingMs = Math.max(0, durationMs - elapsedMs);

    if (!s.finished && s.pausedSince == null && elapsedMs >= durationMs) {
      finishTimerSession(s);
      return;
    }

    if (s.pausedSince == null && !s.finished) {
      var nudgeTimes = timerNudgeTimesMin(s);
      var elapsedMin = elapsedMs / 60000;
      var eligible = 0;
      for (var i = 0; i < nudgeTimes.length; i++) {
        if (elapsedMin >= nudgeTimes[i]) eligible++;
      }
      if (eligible > s.lastNudgeCount) {
        var idx = eligible - 1; // most recent missed nudge; catch-up skips stale ones
        fireTimerNudge(s, nudgeTimes[idx]);
        s.lastNudgeCount = eligible;
        saveSession();
      }
    }

    renderTimerRunning(s, elapsedMs, remainingMs, durationMs);
  }

  function fireTimerNudge(s, atMinute) {
    playChime("nudge");
    var remainingMin = Math.round(s.durationMin - atMinute);
    var halfway = Math.abs(atMinute - s.durationMin / 2) < s.nudgeIntervalMin / 2 + 0.01;
    var text = remainingMin + " minutes left.";
    if (halfway) text += " You're halfway.";
    speak(text);
  }

  function finishTimerSession(s) {
    s.finished = true;
    s.status = "done";
    playChime("end");
    speak("Time's up. " + s.durationMin + " minutes done.");
    transientDoneSummary = { kind: "timer", durationMin: s.durationMin };
    releaseWakeLock();
    clearSession(); // spec: clear persisted running state on finish
    renderAll();
  }

  function renderTimerRunning(s, elapsedMs, remainingMs, durationMs) {
    var useHours = s.durationMin >= 60;
    el.timerCountdown.textContent = formatClock(remainingMs, useHours);
    var pct = durationMs > 0 ? Math.min(100, (elapsedMs / durationMs) * 100) : 0;
    el.timerProgressFill.style.width = pct + "%";

    var nudgeTimes = timerNudgeTimesMin(s);
    var elapsedMin = elapsedMs / 60000;
    var nextNudge = null;
    for (var i = 0; i < nudgeTimes.length; i++) {
      if (nudgeTimes[i] > elapsedMin) {
        nextNudge = nudgeTimes[i];
        break;
      }
    }
    var metaText = s.pausedSince != null ? "Paused" : "";
    if (s.pausedSince == null && nextNudge != null) {
      var minsToNext = Math.ceil(nextNudge - elapsedMin);
      metaText = "Next nudge in " + minsToNext + " min";
    } else if (s.pausedSince == null) {
      metaText = "Final stretch";
    }
    el.timerMeta.textContent = metaText;

    el.timerPauseBtn.textContent = s.pausedSince != null ? "Resume" : "Pause";
  }

  // ============================================================
  // Whiteboard mode: phase math + render
  // ============================================================

  function wbPlanFor(s) {
    return WB_PLANS[s.presetKey];
  }

  function wbBoundariesMin(plan) {
    var bounds = [];
    var acc = 0;
    for (var i = 0; i < plan.length; i++) {
      bounds.push(acc);
      acc += plan[i].minutes;
    }
    return bounds; // e.g. [0, 15, 30, 45] for the 60-min plan
  }

  function wbSpeechName(name) {
    return name.replace(/→/g, "to");
  }

  function tickWhiteboard() {
    var s = state;
    var plan = wbPlanFor(s);
    var bounds = wbBoundariesMin(plan);
    var effectiveElapsedMs = getEffectiveElapsedMs(s);
    var durationMs = s.durationMin * 60000;
    var effectiveElapsedMin = effectiveElapsedMs / 60000;

    if (!s.finished && s.pausedSince == null && effectiveElapsedMs >= durationMs) {
      finishWhiteboardSession(s);
      return;
    }

    if (s.pausedSince == null && !s.finished) {
      var eligible = 0;
      for (var i = 0; i < bounds.length; i++) {
        if (effectiveElapsedMin >= bounds[i]) eligible++;
      }
      if (eligible > s.lastNudgeCount) {
        var phaseIdx = eligible - 1; // most recent phase boundary reached
        fireWhiteboardPhaseNudge(s, plan, phaseIdx);
        s.lastNudgeCount = eligible;
        saveSession();
      }
    }

    renderWhiteboardRunning(s, plan, bounds, effectiveElapsedMs, durationMs);
  }

  function fireWhiteboardPhaseNudge(s, plan, phaseIdx) {
    playChime("nudge");
    var phase = plan[phaseIdx];
    var text = "Phase " + (phaseIdx + 1) + ": " + wbSpeechName(phase.name) + ". " + phase.minutes + " minutes.";
    if (phaseIdx > 0) {
      var prevPhase = plan[phaseIdx - 1];
      var prevTicks = s.checklist[phaseIdx - 1] || [];
      var unchecked = prevTicks.filter(function (t) {
        return !t;
      }).length;
      if (unchecked > 0) {
        text +=
          " " +
          unchecked +
          " item" +
          (unchecked === 1 ? "" : "s") +
          " unchecked in " +
          wbSpeechName(prevPhase.name) +
          ".";
      }
    }
    var banked = s.bankedMs || 0;
    if (banked >= 60000) {
      text += " You're ahead by " + Math.round(banked / 60000) + " minutes.";
    } else if (banked >= 1000) {
      text += " You're ahead by under a minute.";
    }
    speak(text);
  }

  function finishWhiteboardSession(s) {
    s.finished = true;
    s.status = "done";
    playChime("end");
    speak("Session complete.");

    var plan = wbPlanFor(s);
    var perPhase = plan.map(function (phase, i) {
      var ticks = s.checklist[i] || [];
      var checked = ticks.filter(Boolean).length;
      return { name: phase.name, checked: checked, total: phase.items.length };
    });
    var banked = s.bankedMs || 0;
    var earlyLine = banked >= 1000 ? "Finished " + formatMinSec(banked) + " early." : null;
    transientDoneSummary = { kind: "whiteboard", perPhase: perPhase, earlyLine: earlyLine };

    releaseWakeLock();
    clearSession();
    renderAll();
  }

  function currentPhaseIndex(bounds, elapsedMin) {
    var idx = 0;
    for (var i = 0; i < bounds.length; i++) {
      if (elapsedMin >= bounds[i]) idx = i;
    }
    return idx;
  }

  function renderWhiteboardRunning(s, plan, bounds, effectiveElapsedMs, durationMs) {
    var elapsedMin = effectiveElapsedMs / 60000;
    var phaseIdx = currentPhaseIndex(bounds, elapsedMin);
    var phase = plan[phaseIdx];
    var phaseStartMin = bounds[phaseIdx];
    var phaseEndMin = phaseIdx + 1 < bounds.length ? bounds[phaseIdx + 1] : s.durationMin;
    var phaseRemainingMs = Math.max(0, phaseEndMin * 60000 - effectiveElapsedMs);
    var overallRemainingMs = Math.max(0, durationMs - effectiveElapsedMs);

    el.wbPhaseLine.textContent =
      "Phase " +
      (phaseIdx + 1) +
      " of " +
      plan.length +
      " · " +
      phase.name +
      " · " +
      formatMinSec(phaseRemainingMs) +
      " left in phase";
    el.wbOverallLine.textContent =
      formatClock(overallRemainingMs, s.durationMin >= 60) + " left overall" + (s.pausedSince != null ? " · Paused" : "");

    var banked = s.bankedMs || 0;
    if (banked >= 1000) {
      el.wbAheadLine.textContent = "Ahead by " + formatMinSec(banked);
      el.wbAheadLine.classList.add("ahead");
    } else {
      el.wbAheadLine.textContent = "On pace";
      el.wbAheadLine.classList.remove("ahead");
    }

    el.wbNextPhaseBtn.textContent = phaseIdx + 1 < plan.length ? "Next phase" : "Finish early";
    el.wbNextPhaseBtn.disabled = s.pausedSince != null;

    // segmented progress bar
    el.wbSegments.innerHTML = "";
    plan.forEach(function (p, i) {
      var seg = document.createElement("div");
      seg.className = "segment";
      var fill = document.createElement("div");
      fill.className = "segment-fill";
      if (i < phaseIdx) {
        seg.classList.add("done");
      } else if (i === phaseIdx) {
        var segStartMs = bounds[i] * 60000;
        var segEndMs = (i + 1 < bounds.length ? bounds[i + 1] : s.durationMin) * 60000;
        var segPct = Math.min(100, Math.max(0, ((effectiveElapsedMs - segStartMs) / (segEndMs - segStartMs)) * 100));
        fill.style.width = segPct + "%";
      }
      seg.appendChild(fill);
      el.wbSegments.appendChild(seg);
    });

    // carried-over strip: unticked items from all completed phases
    var carriedLines = [];
    for (var i = 0; i < phaseIdx; i++) {
      var ticks = s.checklist[i] || [];
      plan[i].items.forEach(function (item, itemIdx) {
        if (!ticks[itemIdx]) {
          carriedLines.push(plan[i].name + ": " + item);
        }
      });
    }
    if (carriedLines.length > 0) {
      el.wbCarryover.hidden = false;
      el.wbCarryover.innerHTML = "";
      var title = document.createElement("div");
      title.className = "carryover-title";
      title.textContent = "Carried over";
      el.wbCarryover.appendChild(title);
      carriedLines.forEach(function (line) {
        var d = document.createElement("div");
        d.className = "carryover-item";
        d.textContent = line;
        el.wbCarryover.appendChild(d);
      });
    } else {
      el.wbCarryover.hidden = true;
    }

    // current phase checklist
    renderChecklist(s, phase, phaseIdx);

    // upcoming phases, dim
    el.wbUpcoming.innerHTML = "";
    for (var u = phaseIdx + 1; u < plan.length; u++) {
      var line = document.createElement("div");
      line.className = "upcoming-item";
      line.textContent = plan[u].name + " · " + plan[u].minutes + " min";
      el.wbUpcoming.appendChild(line);
    }

    el.wbPauseBtn.textContent = s.pausedSince != null ? "Resume" : "Pause";
  }

  function renderChecklist(s, phase, phaseIdx) {
    // Rebuild only if the phase changed, to avoid clobbering focus/scroll
    // unnecessarily; simplest robust approach is to rebuild each tick since
    // it's cheap and state-driven.
    el.wbChecklist.innerHTML = "";
    var ticks = s.checklist[phaseIdx] || [];
    phase.items.forEach(function (itemText, itemIdx) {
      var li = document.createElement("li");
      li.className = "checklist-item" + (ticks[itemIdx] ? " checked" : "");
      li.setAttribute("role", "checkbox");
      li.setAttribute("aria-checked", ticks[itemIdx] ? "true" : "false");
      li.tabIndex = 0;

      var box = document.createElement("span");
      box.className = "checkbox";
      box.innerHTML =
        '<svg viewBox="0 0 16 16" fill="none"><path d="M3 8.5L6.5 12L13 4.5" stroke="#06130a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

      var label = document.createElement("span");
      label.className = "checklist-item-label";
      label.textContent = itemText;

      li.appendChild(box);
      li.appendChild(label);

      var toggle = function () {
        var arr = state.checklist[phaseIdx];
        arr[itemIdx] = !arr[itemIdx];
        saveSession();
        li.classList.toggle("checked", arr[itemIdx]);
        li.setAttribute("aria-checked", arr[itemIdx] ? "true" : "false");
      };
      li.addEventListener("click", toggle);
      li.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          toggle();
        }
      });

      el.wbChecklist.appendChild(li);
    });
  }

  // ============================================================
  // Master render
  // ============================================================

  function renderAll() {
    syncTabsWithState();

    el.timerView.hidden = uiMode !== "timer";
    el.wbView.hidden = uiMode !== "whiteboard";

    // ---- Timer view ----
    if (state && state.mode === "timer" && state.status === "running") {
      el.timerSetup.hidden = true;
      el.timerRunning.hidden = false;
      el.timerDone.hidden = true;
    } else if (transientDoneSummary && transientDoneSummary.kind === "timer" && uiMode === "timer" && !state) {
      el.timerSetup.hidden = true;
      el.timerRunning.hidden = true;
      el.timerDone.hidden = false;
      el.timerDoneSub.textContent = transientDoneSummary.durationMin + " minute session done.";
    } else if (!state || state.mode !== "timer") {
      el.timerSetup.hidden = false;
      el.timerRunning.hidden = true;
      el.timerDone.hidden = true;
    }

    // ---- Whiteboard view ----
    if (state && state.mode === "whiteboard" && state.status === "running") {
      el.wbSetup.hidden = true;
      el.wbRunning.hidden = false;
      el.wbDone.hidden = true;
    } else if (transientDoneSummary && transientDoneSummary.kind === "whiteboard" && uiMode === "whiteboard" && !state) {
      el.wbSetup.hidden = true;
      el.wbRunning.hidden = true;
      el.wbDone.hidden = false;
      renderWbDoneSummary(transientDoneSummary.perPhase, transientDoneSummary.earlyLine);
    } else if (!state || state.mode !== "whiteboard") {
      el.wbSetup.hidden = false;
      el.wbRunning.hidden = true;
      el.wbDone.hidden = true;
    }

    if (state && state.mode === "timer") {
      tickTimer();
    } else if (state && state.mode === "whiteboard") {
      tickWhiteboard();
    }
  }

  function renderWbDoneSummary(perPhase, earlyLine) {
    el.wbDoneSummary.innerHTML = "";
    if (earlyLine) {
      var earlyRow = document.createElement("div");
      earlyRow.className = "wb-done-row wb-done-early";
      earlyRow.textContent = earlyLine;
      el.wbDoneSummary.appendChild(earlyRow);
    }
    perPhase.forEach(function (p) {
      var row = document.createElement("div");
      row.className = "wb-done-row";
      var name = document.createElement("span");
      name.textContent = p.name;
      var count = document.createElement("span");
      count.className = "count" + (p.checked === p.total ? " all-done" : "");
      count.textContent = p.checked + " / " + p.total;
      row.appendChild(name);
      row.appendChild(count);
      el.wbDoneSummary.appendChild(row);
    });
  }

  // ============================================================
  // Init
  // ============================================================

  function init() {
    muted = loadMuted();
    updateMuteBtn();

    state = loadSession();
    if (state) {
      uiMode = state.mode;
      if (state.status === "running") requestWakeLock();
    }

    renderAll();

    // Re-render every second. This only recomputes UI from Date.now();
    // it never counts ticks, so background-tab throttling can't drift it.
    window.setInterval(renderAll, 1000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
