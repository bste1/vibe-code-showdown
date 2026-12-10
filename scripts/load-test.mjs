#!/usr/bin/env node
// Load test against the real Supabase project in .env.
//
//   node scripts/load-test.mjs                 full show: 35 voters, every round
//   node scripts/load-test.mjs --voters 40 --rounds 5
//   node scripts/load-test.mjs --join <sessionId> --bots 6
//                                              bots join a session you are
//                                              hosting in the browser, raise
//                                              hands and vote each round
//
// Each run creates its own session. The app's key cannot delete rows, so the
// test session's rows stay in the database (the session id is printed).

import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { computeResults } from "../src/scoring.js";
import { DEFAULT_TIMER_CFG, freshLive, reduceLive, toBroadcast } from "../src/live.js";

const CATEGORIES = ["c1", "c2", "c3", "c4", "c5"].map((id) => ({ id, icon: id, name: id }));
const CEO = "Ben";
// Same options the app uses: a repeat of an already-saved vote is ignored.
const VOTE_OPTS = { onConflict: "session_id,voter_name,participant_name,category_id", ignoreDuplicates: true };

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const env = Object.fromEntries(
  readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l.includes("=") && !l.trim().startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()])
);
const URL_ = env.VITE_SUPABASE_URL;
const KEY = env.VITE_SUPABASE_ANON_KEY;
if (!URL_ || !KEY) {
  console.error("Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY in .env");
  process.exit(2);
}

const newClient = () =>
  createClient(URL_, KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { params: { eventsPerSecond: 10 } },
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, timeoutMs, stepMs = 50) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (cond()) return Date.now() - start;
    await sleep(stepMs);
  }
  return cond() ? Date.now() - start : -1;
}
async function withRetry(fn, attempts = 4, baseDelay = 400) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fn();
      if (!res?.error) return res;
      lastErr = res.error;
      if (res.error.code === "23505") return res;
    } catch (e) {
      lastErr = e;
    }
    await sleep(baseDelay * 2 ** i);
  }
  return { error: lastErr };
}
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pct = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
function subscribed(channel, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), timeoutMs);
    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") {
        clearTimeout(t);
        resolve(true);
      }
    });
  });
}
async function allVotes(client, sid) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await client
      .from("votes")
      .select("*")
      .eq("session_id", sid)
      .order("id")
      .range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}
const voteRows = (sid, voter, presenter, scores, isCeo) =>
  CATEGORIES.map((c) => ({
    session_id: sid,
    voter_name: voter,
    participant_name: presenter,
    category_id: c.id,
    score: scores[c.id],
    is_ceo: isCeo,
  }));

/* ───────────────────────── full headless show ───────────────────────── */

async function fullRun() {
  const voterCount = Number(arg("voters", 35));
  const names = [CEO, ...Array.from({ length: voterCount - 1 }, (_, i) => `Bot ${String(i + 1).padStart(2, "0")}`)];
  const presenters = [...names.filter((n) => n !== CEO), CEO]; // the host pitches too (last here)
  const rounds = Math.min(Number(arg("rounds", presenters.length)), presenters.length);
  const rand = rng(20261209);
  const checks = [];
  const check = (name, ok, detail = "") => {
    checks.push({ name, ok });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  };

  const host = newClient();
  const { data: session, error: sErr } = await host
    .from("sessions")
    .insert({ phase: "login", participants: names, presentation_order: [], voter_order: names, current_round: 0, locked: false })
    .select()
    .single();
  if (sErr) throw sErr;
  const sid = session.id;
  console.log(`Session ${sid}: ${voterCount} voters, ${rounds} of ${presenters.length} rounds\n`);

  // One connection per voter, subscribed to everything the app subscribes to.
  const bots = names.map((name) => ({
    name,
    client: name === CEO ? host : newClient(),
    roundSeen: 0,
    liveV: -1,
    voteEvents: 0,
  }));
  let live = freshLive(0);
  const ready = await Promise.all(
    bots.map(async (b) => {
      const db = b.client
        .channel(`sim-db-${sid}-${b.name}`)
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "sessions", filter: `id=eq.${sid}` }, (p) => {
          b.roundSeen = p.new.current_round;
        })
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "votes", filter: `session_id=eq.${sid}` }, () => {
          b.voteEvents++;
        })
        .on("postgres_changes", { event: "*", schema: "public", table: "claims", filter: `session_id=eq.${sid}` }, () => {});
      b.live = b.client.channel(`live-${sid}`, { config: { broadcast: { self: false } } });
      if (b.name === CEO) {
        b.live.on("broadcast", { event: "hand" }, ({ payload }) => {
          live = reduceLive(live, { type: payload.up ? "handUp" : "handDown", name: payload.name }, Date.now(), DEFAULT_TIMER_CFG);
        });
      } else {
        b.live.on("broadcast", { event: "state" }, ({ payload }) => {
          b.liveV = payload.v;
          b.liveHands = payload.hands.length;
        });
      }
      const [a, c] = await Promise.all([subscribed(db), subscribed(b.live)]);
      return a && c;
    })
  );
  check("all realtime channels subscribed", ready.every(Boolean), `${ready.filter(Boolean).length}/${bots.length}`);
  await sleep(1500); // let postgres_changes subscriptions settle

  // Everyone taps their name at once.
  const claimRes = await Promise.all(
    bots.map((b) => withRetry(() => b.client.from("claims").insert({ session_id: sid, voter_name: b.name, status: "claimed" })))
  );
  const { data: claims } = await host.from("claims").select("voter_name").eq("session_id", sid);
  check("every claim recorded", claimRes.every((r) => !r.error) && claims.length === voterCount, `${claims.length}/${voterCount}`);
  const dup = await bots[1].client.from("claims").insert({ session_id: sid, voter_name: bots[2].name, status: "claimed" });
  check("a taken name cannot be claimed twice", dup.error?.code === "23505");

  await host.from("sessions").update({ locked: true }).eq("id", sid);
  await host.from("sessions").update({ presentation_order: presenters, current_round: 0, phase: "voting" }).eq("id", sid);

  const expected = {}; // presenter -> voter -> { catId: score }
  const voteLatency = [];
  const stateLatency = [];
  const roundLatency = [];
  let voteFailures = 0;
  let countMismatches = 0;
  let stateMisses = 0;
  let roundMisses = 0;
  let handMisses = 0;
  const listeners = bots.filter((b) => b.name !== CEO);
  const hostBot = bots[0];

  for (let r = 0; r < rounds; r++) {
    const presenter = presenters[r];
    live = { ...freshLive(r), v: live.v + 1 };

    // Host starts the pitch clock; every listener should hear it.
    live = reduceLive(live, { type: "startPitch" }, Date.now(), DEFAULT_TIMER_CFG);
    await hostBot.live.send({ type: "broadcast", event: "state", payload: toBroadcast(live, DEFAULT_TIMER_CFG, Date.now()) });
    const sv = live.v;
    const sl = await waitFor(() => listeners.every((b) => b.liveV >= sv), 5000);
    if (sl < 0) stateMisses += listeners.filter((b) => b.liveV < sv).length;
    else stateLatency.push(sl);

    // Three people raise a hand; the host should end up with all three queued.
    const raisers = listeners.filter((b) => b.name !== presenter).sort(() => rand() - 0.5).slice(0, 3);
    await Promise.all(raisers.map((b) => b.live.send({ type: "broadcast", event: "hand", payload: { name: b.name, up: true, round: r } })));
    const hl = await waitFor(() => live.hands.length === raisers.length, 5000);
    if (hl < 0) handMisses += raisers.length - live.hands.length;

    // Everyone except the presenter submits at the same instant.
    expected[presenter] = {};
    const voters = bots.filter((b) => b.name !== presenter);
    const results = await Promise.all(
      voters.map(async (b) => {
        const scores = Object.fromEntries(CATEGORIES.map((c) => [c.id, 1 + Math.floor(rand() * 5)]));
        expected[presenter][b.name] = scores;
        const t0 = Date.now();
        const res = await withRetry(() =>
          b.client.from("votes").upsert(voteRows(sid, b.name, presenter, scores, b.name === CEO), VOTE_OPTS)
        );
        voteLatency.push(Date.now() - t0);
        return res;
      })
    );
    voteFailures += results.filter((x) => x.error).length;

    const { data: counted } = await host.from("votes").select("voter_name").eq("session_id", sid).eq("participant_name", presenter);
    if (new Set(counted.map((v) => v.voter_name)).size !== voters.length) countMismatches++;

    // Host advances; every voter should see the new round.
    const next = r + 1;
    await host.from("sessions").update(next < rounds ? { current_round: next } : { current_round: next, phase: "results" }).eq("id", sid);
    const rl = await waitFor(() => listeners.every((b) => b.roundSeen === next), 5000);
    if (rl < 0) roundMisses += listeners.filter((b) => b.roundSeen !== next).length;
    else roundLatency.push(rl);

    process.stdout.write(`\rround ${next}/${rounds}`);
  }
  console.log("\n");

  const expectedVotes = rounds * (voterCount - 1);
  check("every vote written", voteFailures === 0, `${expectedVotes - voteFailures}/${expectedVotes} submissions, p50 ${pct(voteLatency, 50)}ms, p95 ${pct(voteLatency, 95)}ms, max ${Math.max(...voteLatency)}ms`);
  check("per-round vote count matches", countMismatches === 0, `${rounds - countMismatches}/${rounds} rounds`);
  check("timer broadcast reached every voter", stateMisses === 0, stateMisses ? `${stateMisses} missed` : `p95 ${pct(stateLatency, 95)}ms`);
  check("raised hands reached the host", handMisses === 0, handMisses ? `${handMisses} missed` : `${rounds * 3} hands`);
  check("round change reached every voter (realtime)", roundMisses === 0, roundMisses ? `${roundMisses} missed; the app's 4s poll covers these` : `p95 ${pct(roundLatency, 95)}ms`);

  const rows = await allVotes(host, sid);
  check("all rows read back past the 1000-row page limit", rows.length === expectedVotes * CATEGORIES.length, `${rows.length}/${expectedVotes * CATEGORIES.length} rows`);

  const ranked = computeResults(rows, presenters.slice(0, rounds), CATEGORIES);
  let scoreErrors = 0;
  for (const res of ranked) {
    // Worked out separately from the app's code: the median of every vote, per category.
    const byVoter = expected[res.name];
    const want = CATEGORIES.reduce((sum, c) => {
      const vals = Object.values(byVoter).map((sc) => sc[c.id]).sort((a, b) => a - b);
      const mid = Math.floor(vals.length / 2);
      return sum + (vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2);
    }, 0);
    if (res.total !== want || res.voterAudit.length !== voterCount - 1) scoreErrors++;
  }
  const sortedOk = ranked.every((x, i) => i === 0 || ranked[i - 1].total > x.total || (ranked[i - 1].total === x.total && ranked[i - 1].rawAvg >= x.rawAvg));
  check("final scores match what was submitted", scoreErrors === 0 && sortedOk && ranked.length === rounds, `${ranked.length} presenters ranked`);

  const voteEventTotal = bots.reduce((s, b) => s + b.voteEvents, 0);
  console.log(`\nINFO  live vote events delivered: ${voteEventTotal}/${rows.length * bots.length} (the app also polls the count every 3s)`);

  // A resubmit happens when a phone retries after a dropped response. It must
  // succeed and must not change the stored score.
  const p0 = presenters[0];
  const again = await bots[1].client.from("votes").upsert(voteRows(sid, CEO, p0, Object.fromEntries(CATEGORIES.map((c) => [c.id, 1])), true), VOTE_OPTS);
  const after = await allVotes(host, sid);
  const unchanged = after.length === rows.length && after.filter((v) => v.voter_name === CEO && v.participant_name === p0).every((v) => v.score === expected[p0][CEO][v.category_id]);
  check("resubmitting a saved vote is accepted and changes nothing", !again.error && unchanged, again.error ? again.error.message : "");

  const del = await host.from("sessions").delete().eq("id", sid).select("id");
  console.log(`INFO  cleanup: ${del.data?.length ? "test session deleted" : `not permitted with this key; session ${sid} stays in the database`}`);

  await Promise.all(bots.map((b) => b.client.removeAllChannels()));
  const failed = checks.filter((c) => !c.ok);
  console.log(`\n${failed.length ? `${failed.length} CHECK(S) FAILED` : "ALL CHECKS PASSED"}`);
  process.exit(failed.length ? 1 : 0);
}

/* ─────────────── bots that join a session hosted in the browser ─────────────── */

async function joinRun(sid) {
  const want = Number(arg("bots", 6));
  const probe = newClient();
  const { data: session, error } = await probe.from("sessions").select("*").eq("id", sid).single();
  if (error) throw error;
  const { data: claims } = await probe.from("claims").select("voter_name").eq("session_id", sid);
  const taken = new Set(claims.map((c) => c.voter_name));
  const names = session.participants.filter((n) => n !== CEO && !taken.has(n)).slice(0, want);
  console.log(`Joining ${sid} as: ${names.join(", ")}`);

  const rand = rng(Date.now());
  let liveState = null;
  const bots = [];
  for (const name of names) {
    const client = newClient();
    const res = await client.from("claims").insert({ session_id: sid, voter_name: name, status: "claimed" });
    if (res.error) {
      console.log(`  ${name}: claim failed (${res.error.message})`);
      continue;
    }
    const live = client.channel(`live-${sid}`, { config: { broadcast: { self: false } } });
    live.on("broadcast", { event: "state" }, ({ payload }) => {
      liveState = payload;
    });
    await subscribed(live);
    bots.push({ name, client, live, votedRound: -1, handRound: -1 });
  }
  console.log(`${bots.length} bots joined. Lock names and start the show in the browser.`);

  const deadline = Date.now() + 30 * 60000;
  while (Date.now() < deadline) {
    const { data: s } = await probe.from("sessions").select("phase, presentation_order, current_round").eq("id", sid).single();
    if (s?.phase === "results") break;
    const presenter = s?.presentation_order?.[s.current_round];
    if (presenter) {
      for (const b of bots) {
        if (b.votedRound === s.current_round || b.name === presenter) continue;
        b.votedRound = s.current_round;
        const round = s.current_round;
        setTimeout(async () => {
          const scores = Object.fromEntries(CATEGORIES.map((c) => [c.id, 1 + Math.floor(rand() * 5)]));
          const res = await withRetry(() => b.client.from("votes").upsert(voteRows(sid, b.name, presenter, scores, false), VOTE_OPTS));
          console.log(`  round ${round + 1}: ${b.name} voted for ${presenter}${res.error ? ` FAILED ${res.error.message}` : ""}`);
        }, 6000 + rand() * 9000);
      }
      // Two bots per round put a hand up, and keep asking until the host has them.
      const askers = bots.filter((b) => b.name !== presenter).slice(s.current_round % 2, (s.current_round % 2) + 2);
      for (const b of askers) {
        if (b.handRound === s.current_round) continue;
        b.handRound = s.current_round;
        const round = s.current_round;
        const tryRaise = async (left) => {
          const queued = liveState?.round === round && (liveState.hands.some((h) => h.name === b.name) || liveState.speaker === b.name);
          if (queued || left === 0) return;
          await b.live.send({ type: "broadcast", event: "hand", payload: { name: b.name, up: true, round } });
          setTimeout(() => tryRaise(left - 1), 1500);
        };
        setTimeout(() => tryRaise(8), 2000 + rand() * 3000);
      }
    }
    await sleep(2000);
  }
  await Promise.all(bots.map((b) => b.client.removeAllChannels()));
  console.log("Session finished.");
  process.exit(0);
}

const joinSid = arg("join");
(joinSid ? joinRun(joinSid) : fullRun()).catch((e) => {
  console.error(e);
  process.exit(1);
});
