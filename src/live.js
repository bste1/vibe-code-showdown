// Pitch / Q&A timer and the raised-hand queue for one round.
//
// The host's browser owns this state and broadcasts it over a Supabase
// Realtime channel. Everyone else renders the copy they last heard and sends
// "hand" requests back. Nothing here is stored in the database.

export const DEFAULT_TIMER_CFG = { pitchMs: 210000, qaMs: 180000 };
export const TIMER_STEP_MS = 15000;
export const TIMER_MIN_MS = 30000;
export const TIMER_MAX_MS = 20 * 60000;
export const ADD_TIME_MS = 30000;

export function clampDuration(ms) {
  if (!Number.isFinite(ms)) return TIMER_MIN_MS;
  return Math.min(TIMER_MAX_MS, Math.max(TIMER_MIN_MS, Math.round(ms)));
}

export function normalizeTimerCfg(cfg) {
  return {
    pitchMs: clampDuration(cfg?.pitchMs ?? DEFAULT_TIMER_CFG.pitchMs),
    qaMs: clampDuration(cfg?.qaMs ?? DEFAULT_TIMER_CFG.qaMs),
  };
}

export function freshLive(round) {
  return {
    v: 0,
    round,
    stage: "idle", // idle | pitch | qa | done
    running: false,
    remainingMs: 0,
    at: 0,
    hands: [], // [{ name, t }] in the order hands went up
    speaker: null,
  };
}

/** Time left at `now`. `live.at` must be on the same clock as `now`. */
export function remainingAt(live, now) {
  if (!live) return 0;
  if (!live.running) return Math.max(0, live.remainingMs);
  return Math.max(0, live.remainingMs - (now - live.at));
}

function step(live, action, now, cfg) {
  const timed = live.stage === "pitch" || live.stage === "qa";
  switch (action.type) {
    case "startPitch":
      return { ...live, stage: "pitch", running: true, remainingMs: cfg.pitchMs, at: now };
    case "startQa":
      return { ...live, stage: "qa", running: true, remainingMs: cfg.qaMs, at: now };
    case "pause":
      if (!timed || !live.running) return live;
      return { ...live, running: false, remainingMs: remainingAt(live, now), at: now };
    case "resume":
      if (!timed || live.running || live.remainingMs <= 0) return live;
      return { ...live, running: true, at: now };
    case "addTime":
      if (!timed) return live;
      return { ...live, remainingMs: remainingAt(live, now) + action.ms, at: now };
    case "end":
      if (!timed) return live;
      return { ...live, stage: "done", running: false, remainingMs: 0, at: now };
    case "reset":
      if (live.stage === "idle") return live;
      return { ...live, stage: "idle", running: false, remainingMs: 0, at: now };
    case "handUp": {
      if (!action.name || live.speaker === action.name) return live;
      if (live.hands.some((h) => h.name === action.name)) return live;
      return { ...live, hands: [...live.hands, { name: action.name, t: now }] };
    }
    case "handDown": {
      const inQueue = live.hands.some((h) => h.name === action.name);
      if (!inQueue && live.speaker !== action.name) return live;
      return {
        ...live,
        hands: live.hands.filter((h) => h.name !== action.name),
        speaker: live.speaker === action.name ? null : live.speaker,
      };
    }
    case "call":
      if (!live.hands.some((h) => h.name === action.name)) return live;
      return {
        ...live,
        hands: live.hands.filter((h) => h.name !== action.name),
        speaker: action.name,
      };
    case "clearSpeaker":
      if (live.speaker == null) return live;
      return { ...live, speaker: null };
    case "clearHands":
      if (live.hands.length === 0 && live.speaker == null) return live;
      return { ...live, hands: [], speaker: null };
    default:
      return live;
  }
}

/** Apply a host action. Returns the same object when nothing changed. */
export function reduceLive(live, action, now, cfg) {
  const next = step(live, action, now, cfg);
  return next === live ? live : { ...next, v: live.v + 1 };
}

/** What the host sends: time left is computed at send time, so no clocks are shared. */
export function toBroadcast(live, cfg, now) {
  return {
    v: live.v,
    round: live.round,
    stage: live.stage,
    running: live.running,
    remainingMs: remainingAt(live, now),
    hands: live.hands,
    speaker: live.speaker,
    pitchMs: cfg.pitchMs,
    qaMs: cfg.qaMs,
  };
}

/**
 * Merge a host broadcast into a listener's copy. The listener re-anchors the
 * countdown to its own clock, but keeps its existing anchor when the host's
 * number agrees with it, so network jitter doesn't make the seconds stutter.
 */
export function syncFromHost(prev, payload, now) {
  let at = now;
  let remainingMs = payload.remainingMs;
  if (
    prev &&
    prev.running &&
    payload.running &&
    prev.stage === payload.stage &&
    prev.round === payload.round
  ) {
    const localEstimate = prev.remainingMs - (now - prev.at);
    if (Math.abs(localEstimate - payload.remainingMs) < 500) {
      at = prev.at;
      remainingMs = prev.remainingMs;
    }
  }
  return { ...payload, remainingMs, at, heardAt: now };
}

export function formatClock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
