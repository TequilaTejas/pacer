(function () {
  "use strict";

  // ============================================================
  // Constants
  // ============================================================

  var STORAGE_SESSION_KEY = "pacer.session.v1";
  var STORAGE_MUTED_KEY = "pacer.muted.v1";

  var WB_PLANS = {
    "60": [
      {
        name: "Frame it",
        minutes: 12,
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
        minutes: 12,
        items: [
          "List all pain points",
          "Reverse pain points into How-Might-We statements",
          "Ideate on each HMW",
          "Pros & cons of each idea"
        ]
      },
      {
        name: "Prioritize",
        minutes: 9,
        items: [
          "Pick top HMWs / ideas",
          "Plot ideas on effort vs impact",
          "Write the job-to-be-done per idea"
        ]
      },
      {
        name: "Design",
        minutes: 21,
        items: ["Wireframe sketches", "Key design decisions"]
      },
      {
        name: "Wrap",
        minutes: 6,
        items: [
          "What could go wrong (risks)",
          "Metrics to watch",
          "Summarize everything"
        ]
      }
    ],
    "75": [
      {
        name: "Frame it",
        minutes: 12,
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
        minutes: 17,
        items: [
          "List all pain points",
          "Reverse pain points into How-Might-We statements",
          "Ideate on each HMW",
          "Pros & cons of each idea"
        ]
      },
      {
        name: "Prioritize",
        minutes: 9,
        items: [
          "Pick top HMWs / ideas",
          "Plot ideas on effort vs impact",
          "Write the job-to-be-done per idea"
        ]
      },
      {
        name: "Design",
        minutes: 30,
        items: ["Wireframe sketches", "Key design decisions"]
      },
      {
        name: "Wrap",
        minutes: 7,
        items: [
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
      // timer mode no longer exists in the UI; an old persisted timer
      // session must not resume into it
      if (parsed.mode !== "whiteboard") return null;
      // drop sessions whose plan no longer exists (e.g. the old 90-min plan)
      if (!WB_PLANS[parsed.presetKey]) return null;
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

  var pendingWbPreset = null; // "60" | "75"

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
      checklist: checklist,
      phaseFloor: 0, // the only phase index that matters — manual advance moves this
      phaseEndAnnounced: false, // "time for this phase is up" already said for the current phase
      lastBehindReminderMs: null, // elapsed-ms timestamp of the last "you're behind" nag
      sessionEndAnnounced: false,
      finished: false
    };
    saveSession();
    requestWakeLock();
    // Phases never auto-advance and are never auto-announced by the tick
    // loop anymore, so phase 1's announcement has to happen explicitly
    // here, once, on Start.
    fireWhiteboardPhaseNudge(state, plan, 0);
    renderAll();
  }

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
    pendingWbPreset = null;
    el.wbPresetBtns.forEach(function (b) {
      b.classList.remove("selected");
    });
    el.wbStartBtn.disabled = true;
    releaseWakeLock();
    renderAll();
  }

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
    if (!state || state.pausedSince != null) return;
    var plan = wbPlanFor(state);
    var currentIdx = Math.min(Math.max(state.phaseFloor || 0, 0), plan.length - 1);

    if (currentIdx >= plan.length - 1) {
      // already on the last phase: this tap is "Finish session"
      finishWhiteboardSession(state);
      return;
    }

    var newFloor = currentIdx + 1;
    state.phaseFloor = newFloor;
    state.phaseEndAnnounced = false;
    state.lastBehindReminderMs = null;
    // Manual advance is the only way phases change now, so always
    // announce the phase we just moved into.
    fireWhiteboardPhaseNudge(state, plan, newFloor);
    saveSession();
    renderAll();
  });

  el.wbResetBtn.addEventListener("click", resetSession);
  el.wbDoneResetBtn.addEventListener("click", resetSession);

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

  // How long to wait between repeated "you're behind" voice nags, in ms.
  var BEHIND_REMINDER_INTERVAL_MS = 120000;

  function tickWhiteboard() {
    var s = state;
    var plan = wbPlanFor(s);
    var bounds = wbBoundariesMin(plan);
    var elapsedMs = getElapsedMs(s);
    var durationMs = s.durationMin * 60000;

    // Phases never auto-advance on time; the only announcements the tick
    // loop makes on its own are "your current phase's time is up" (once)
    // and periodic "still behind" nags, plus a one-time session-end nag.
    // None of this runs while paused, and none of it ever ends the
    // session automatically.
    if (s.pausedSince == null && !s.finished) {
      var floor = s.phaseFloor || 0;
      var phaseIdx = Math.min(Math.max(floor, 0), plan.length - 1);
      var boundEndMs = (phaseIdx + 1 < bounds.length ? bounds[phaseIdx + 1] : s.durationMin) * 60000;

      if (elapsedMs >= durationMs && !s.sessionEndAnnounced) {
        playChime("end");
        speak("Time's up. You're over time.");
        s.sessionEndAnnounced = true;
        saveSession();
      } else if (elapsedMs > boundEndMs) {
        if (!s.phaseEndAnnounced) {
          playChime("nudge");
          var phaseName = wbSpeechName(plan[phaseIdx].name);
          var text;
          if (phaseIdx === plan.length - 1) {
            text = "Time for " + phaseName + " is up. Wrap up and finish.";
          } else {
            var nextName = wbSpeechName(plan[phaseIdx + 1].name);
            text = "Time for " + phaseName + " is up. Move to " + nextName + " when you're ready.";
          }
          speak(text);
          s.phaseEndAnnounced = true;
          s.lastBehindReminderMs = elapsedMs;
          saveSession();
        } else if (s.lastBehindReminderMs != null && elapsedMs - s.lastBehindReminderMs >= BEHIND_REMINDER_INTERVAL_MS) {
          var behindMin = Math.round((elapsedMs - boundEndMs) / 60000);
          if (behindMin >= 1) {
            playChime("nudge");
            speak("You're behind by " + behindMin + " minute" + (behindMin === 1 ? "" : "s") + ".");
          }
          s.lastBehindReminderMs = elapsedMs;
          saveSession();
        }
      }
    }

    renderWhiteboardRunning(s, plan, bounds, elapsedMs, durationMs);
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
    // Live "ahead of schedule" buffer at the moment this phase is
    // announced: how much earlier than its original scheduled start we
    // got here (0 for a natural, on-time boundary crossing).
    var bounds = wbBoundariesMin(plan);
    var boundStartMs = bounds[phaseIdx] * 60000;
    var aheadMs = Math.max(0, boundStartMs - getElapsedMs(s));
    if (aheadMs >= 60000) {
      text += " You're ahead by " + Math.round(aheadMs / 60000) + " minutes.";
    } else if (aheadMs >= 1000) {
      text += " You're ahead by under a minute.";
    }
    speak(text);
  }

  function finishWhiteboardSession(s) {
    var elapsedMs = getElapsedMs(s);
    var durationMs = s.durationMin * 60000;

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
    var diffMs = durationMs - elapsedMs; // positive = finished early, negative = ran over
    var earlyLine = null;
    if (diffMs >= 1000) {
      earlyLine = "Finished " + formatMinSec(diffMs) + " early.";
    } else if (diffMs <= -1000) {
      earlyLine = "Went " + formatMinSec(-diffMs) + " over.";
    }
    transientDoneSummary = { kind: "whiteboard", perPhase: perPhase, earlyLine: earlyLine };

    releaseWakeLock();
    clearSession();
    renderAll();
  }

  function renderWhiteboardRunning(s, plan, bounds, elapsedMs, durationMs) {
    // The current phase is ALWAYS just the manual-advance floor — never
    // time-derived. Phases never auto-advance; boundaries are only ever
    // used to measure how far ahead or behind schedule the current phase
    // is running.
    var phaseIdx = Math.min(Math.max(s.phaseFloor || 0, 0), plan.length - 1);
    var phase = plan[phaseIdx];
    var boundStartMs = bounds[phaseIdx] * 60000;
    var boundEndMs = (phaseIdx + 1 < bounds.length ? bounds[phaseIdx + 1] : s.durationMin) * 60000;

    var phaseDiffMs = boundEndMs - elapsedMs; // positive = time left, negative = over
    var phaseTimeText =
      phaseDiffMs >= 0 ? formatMinSec(phaseDiffMs) + " left in phase" : formatMinSec(-phaseDiffMs) + " over";

    var overallDiffMs = durationMs - elapsedMs;
    var overallTimeText =
      overallDiffMs >= 0 ? formatClock(overallDiffMs, s.durationMin >= 60) + " left overall" : formatMinSec(-overallDiffMs) + " over";

    el.wbPhaseLine.textContent =
      "Phase " + (phaseIdx + 1) + " of " + plan.length + " · " + phase.name + " · " + phaseTimeText;
    el.wbOverallLine.textContent = overallTimeText + (s.pausedSince != null ? " · Paused" : "");

    el.wbAheadLine.classList.remove("ahead", "behind");
    if (elapsedMs < boundStartMs) {
      el.wbAheadLine.textContent = "Ahead by " + formatMinSec(boundStartMs - elapsedMs);
      el.wbAheadLine.classList.add("ahead");
    } else if (elapsedMs > boundEndMs) {
      el.wbAheadLine.textContent = "Behind by " + formatMinSec(elapsedMs - boundEndMs);
      el.wbAheadLine.classList.add("behind");
    } else {
      el.wbAheadLine.textContent = "On pace";
    }

    el.wbNextPhaseBtn.textContent = phaseIdx + 1 < plan.length ? "Next phase" : "Finish session";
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
        var segPct = Math.min(100, Math.max(0, ((elapsedMs - segStartMs) / (segEndMs - segStartMs)) * 100));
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
    if (state && state.status === "running") {
      el.wbSetup.hidden = true;
      el.wbRunning.hidden = false;
      el.wbDone.hidden = true;
    } else if (transientDoneSummary && !state) {
      el.wbSetup.hidden = true;
      el.wbRunning.hidden = true;
      el.wbDone.hidden = false;
      renderWbDoneSummary(transientDoneSummary.perPhase, transientDoneSummary.earlyLine);
    } else if (!state) {
      el.wbSetup.hidden = false;
      el.wbRunning.hidden = true;
      el.wbDone.hidden = true;
    }

    if (state) {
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
    if (state && state.status === "running") {
      requestWakeLock();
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
