// Timer, question queue and scoring rules. Run with: npm test
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TIMER_CFG as CFG,
  clampDuration,
  formatClock,
  freshLive,
  reduceLive,
  remainingAt,
  syncFromHost,
  toBroadcast,
} from "../src/live.js";
import { computeResults, median, placeResults } from "../src/scoring.js";

const T0 = 1_000_000;
const run = (live, type, now, extra) => reduceLive(live, { type, ...extra }, now, CFG);

test("defaults are 3:30 to pitch and 3:00 for Q&A", () => {
  assert.equal(formatClock(CFG.pitchMs), "3:30");
  assert.equal(formatClock(CFG.qaMs), "3:00");
});

test("pitch counts down, stops at zero, and Q&A starts on the host's say-so", () => {
  let live = run(freshLive(0), "startPitch", T0);
  assert.equal(remainingAt(live, T0 + 60_000), 150_000);
  assert.equal(remainingAt(live, T0 + 999_000), 0);
  assert.equal(live.stage, "pitch"); // running out does not move on by itself
  live = run(live, "startQa", T0 + 210_000);
  assert.equal(live.stage, "qa");
  assert.equal(remainingAt(live, T0 + 210_000), 180_000);
});

test("pause holds the clock, resume continues, +30s adds time", () => {
  let live = run(freshLive(0), "startPitch", T0);
  live = run(live, "pause", T0 + 10_000);
  assert.equal(remainingAt(live, T0 + 500_000), 200_000);
  live = run(live, "resume", T0 + 500_000);
  assert.equal(remainingAt(live, T0 + 505_000), 195_000);
  live = run(live, "addTime", T0 + 505_000, { ms: 30_000 });
  assert.equal(remainingAt(live, T0 + 505_000), 225_000);
});

test("Q&A can be ended early", () => {
  let live = run(freshLive(0), "startQa", T0);
  live = run(live, "end", T0 + 45_000);
  assert.equal(live.stage, "done");
  assert.equal(live.running, false);
  assert.equal(remainingAt(live, T0 + 50_000), 0);
});

test("hands queue in the order raised, with no duplicates", () => {
  let live = freshLive(0);
  live = run(live, "handUp", T0, { name: "Ana" });
  live = run(live, "handUp", T0 + 1, { name: "Bo" });
  const same = run(live, "handUp", T0 + 2, { name: "Ana" });
  assert.equal(same, live); // repeat requests change nothing
  assert.deepEqual(live.hands.map((h) => h.name), ["Ana", "Bo"]);
});

test("host can call anyone in the queue, in any order", () => {
  let live = freshLive(0);
  for (const name of ["Ana", "Bo", "Cy"]) live = run(live, "handUp", T0, { name });
  live = run(live, "call", T0, { name: "Cy" });
  assert.equal(live.speaker, "Cy");
  assert.deepEqual(live.hands.map((h) => h.name), ["Ana", "Bo"]);
  assert.equal(run(live, "handUp", T0, { name: "Cy" }), live); // already has the floor
  live = run(live, "clearSpeaker", T0);
  assert.equal(live.speaker, null);
  live = run(live, "handDown", T0, { name: "Ana" });
  assert.deepEqual(live.hands.map((h) => h.name), ["Bo"]);
});

test("a listener's clock matches the host's without sharing a clock", () => {
  const host = run(freshLive(2), "startPitch", T0);
  // Listener's clock is 5 minutes off, and the message took 120ms.
  const skew = 300_000;
  const sentAt = T0 + 20_000;
  const heardAt = sentAt + 120 + skew;
  const mine = syncFromHost(null, toBroadcast(host, CFG, sentAt), heardAt);
  assert.equal(remainingAt(mine, heardAt), 190_000);
  assert.equal(remainingAt(mine, heardAt + 10_000), 180_000);
  // The next heartbeat agrees to within jitter, so the local anchor is kept.
  const again = syncFromHost(mine, toBroadcast(host, CFG, sentAt + 2_000), heardAt + 2_090);
  assert.equal(again.at, mine.at);
});

test("durations stay between 30 seconds and 20 minutes", () => {
  assert.equal(clampDuration(1_000), 30_000);
  assert.equal(clampDuration(99 * 60_000), 20 * 60_000);
  assert.equal(clampDuration(NaN), 30_000);
});

const CATS = [{ id: "c1" }, { id: "c2" }];
const vote = (voter, who, c1, c2, ceo = false) => [
  { voter_name: voter, participant_name: who, category_id: "c1", score: c1, is_ceo: ceo },
  { voter_name: voter, participant_name: who, category_id: "c2", score: c2, is_ceo: ceo },
];

test("median takes the middle vote, or halfway between the two middle votes", () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([4, 1, 5, 2]), 3);
  assert.equal(median([2, 3]), 2.5);
  assert.equal(median([4]), 4);
  assert.equal(median([]), 0);
});

test("each category scores the median of everyone's votes, the CEO counting like anyone else", () => {
  const rows = [...vote("Ben", "Ana", 5, 1, true), ...vote("Bo", "Ana", 3, 3), ...vote("Cy", "Ana", 4, 5)];
  const [ana] = computeResults(rows, ["Ana"], CATS);
  assert.deepEqual(ana.catBreakdown.map((c) => c.median), [4, 3]);
  assert.equal(ana.total, 7);
  assert.equal(ana.avgTotal, 7);
  assert.equal(ana.voterAudit.length, 3);
  assert.equal(ana.voterAudit[0].name, "Ben");
});

test("one extreme vote does not move the score", () => {
  const fair = [...vote("Ben", "Ana", 4, 4, true), ...vote("Bo", "Ana", 4, 4), ...vote("Cy", "Ana", 4, 4)];
  const sabotaged = [...vote("Ben", "Ana", 4, 4, true), ...vote("Bo", "Ana", 4, 4), ...vote("Cy", "Ana", 1, 1)];
  assert.equal(computeResults(fair, ["Ana"], CATS)[0].total, 8);
  assert.equal(computeResults(sabotaged, ["Ana"], CATS)[0].total, 8);
});

test("only presenters are ranked, and a tie on medians goes to the higher average", () => {
  const rows = [
    ...vote("Ben", "Ana", 3, 3, true), ...vote("Cy", "Ana", 3, 3), ...vote("Di", "Ana", 3, 3),
    ...vote("Ben", "Bo", 3, 3, true), ...vote("Cy", "Bo", 3, 3), ...vote("Di", "Bo", 5, 5),
    ...vote("Ben", "Ed", 2, 2, true), ...vote("Cy", "Ed", 2, 2), ...vote("Di", "Ed", 2, 2),
    ...vote("Cy", "Ghost", 5, 5),
  ];
  const ranked = computeResults(rows, ["Ana", "Bo", "Ed"], CATS);
  assert.deepEqual(ranked.map((r) => r.name), ["Bo", "Ana", "Ed"]);
  assert.equal(ranked[0].total, ranked[1].total);
  assert.deepEqual(ranked.map((r) => r.tied), [true, true, false]);
});

test("a vote for yourself is ignored", () => {
  const rows = [...vote("Ana", "Ana", 5, 5), ...vote("Ben", "Ana", 2, 2, true), ...vote("Bo", "Ana", 2, 2)];
  assert.equal(computeResults(rows, ["Ana"], CATS)[0].total, 4);
});

test("the CEO pitches too: scored by everyone else, his own vote for himself ignored", () => {
  const rows = [
    ...vote("Ben", "Ben", 5, 5, true), ...vote("Ana", "Ben", 2, 3), ...vote("Bo", "Ben", 4, 3),
    ...vote("Ben", "Ana", 1, 1, true), ...vote("Bo", "Ana", 1, 1),
  ];
  const ranked = computeResults(rows, ["Ana", "Ben"], CATS);
  assert.deepEqual(ranked.map((r) => [r.name, r.total]), [["Ben", 6], ["Ana", 2]]);
  assert.deepEqual(ranked[0].voterAudit.map((v) => v.name).sort(), ["Ana", "Bo"]);
});

test("a presenter nobody scored is left out instead of coming last on zero", () => {
  const rows = [
    ...vote("Bo", "Ana", 1, 1), ...vote("Cy", "Ana", 1, 1),
    ...vote("Ana", "Bo", 4, 4), ...vote("Cy", "Bo", 4, 4),
    ...vote("Gone", "Gone", 5, 5), // a vote for yourself doesn't count as being scored
  ];
  const ranked = computeResults(rows, ["Ana", "Gone", "Bo"], CATS);
  assert.deepEqual(ranked.map((r) => r.name), ["Bo", "Ana"]);
  assert.deepEqual(placeResults(ranked, []).map((r) => r.prizeRank), [1, 2]);
});

test("two people barred from the top three: both are skipped and three others take the cash", () => {
  const placed = placeResults(
    ["Ben", "Sam", "Ana", "Bo", "Cy", "Di"].map((name) => ({ name })),
    ["Sam", "Ben"]
  );
  assert.deepEqual(placed.map((r) => r.name), ["Ana", "Bo", "Cy", "Ben", "Sam", "Di"]);
  assert.deepEqual(placed.map((r) => r.prizeRank), [1, 2, 3, null, null, null]);
  assert.deepEqual(placed.map((r) => r.skipped), [false, false, false, true, true, false]);
  // Where the votes alone put each of them: Ben first and Sam second, on show but unpaid.
  assert.deepEqual(placed.map((r) => r.naturalRank), [3, 4, 5, 1, 2, 6]);
});

const names = (list) => list.map((r) => r.name);
const byScore = (...list) => list.map((name) => ({ name }));

test("someone barred from the top three is skipped and the next person moves up", () => {
  const placed = placeResults(byScore("Ana", "Sam", "Bo", "Cy", "Di"), ["Sam"]);
  assert.deepEqual(names(placed), ["Ana", "Bo", "Cy", "Sam", "Di"]);
  assert.deepEqual(placed.map((r) => r.prizeRank), [1, 2, 3, null, null]);
  assert.equal(placed[3].skipped, true);
});

test("the barred person keeps their place when outside the top three, and can come last", () => {
  const mid = placeResults(byScore("Ana", "Bo", "Cy", "Di", "Sam", "Ed"), ["Sam"]);
  assert.deepEqual(names(mid), ["Ana", "Bo", "Cy", "Di", "Sam", "Ed"]);
  assert.equal(mid[4].skipped, false);
  const last = placeResults(byScore("Ana", "Bo", "Cy", "Di", "Sam"), ["Sam"]);
  assert.equal(names(last).at(-1), "Sam");
});

test("with few presenters the barred person still never gets a cash place", () => {
  const placed = placeResults(byScore("Sam", "Ana", "Bo"), ["Sam"]);
  assert.deepEqual(names(placed), ["Ana", "Bo", "Sam"]);
  assert.deepEqual(placed.map((r) => r.prizeRank), [1, 2, null]);
});
