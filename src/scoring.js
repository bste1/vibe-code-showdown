// Final scoring: everyone who voted counts the same, the CEO included. Each
// category scores the median of all the 1-5 votes it got, and the five
// medians add up to a total out of 25.

const round2 = (n) => Math.round(n * 100) / 100;

/** Middle value; with an even count, halfway between the two middle values. */
export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((x, y) => x - y);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * A presenter nobody scored is left out of the ranking altogether: they were
 * skipped (left early, never pitched), and must not land in last place on 0.
 *
 * @param voteRows   rows from the votes table for one session
 * @param presenters names to rank (the people who actually presented)
 * @param categories [{ id, icon, name }]
 */
export function computeResults(voteRows, presenters, categories) {
  // Index every row once so large sessions (thousands of rows) stay fast.
  const index = {}; // presenter -> { voter -> { isCeo, scores: { catId: score } } }
  for (const v of voteRows) {
    if (v.voter_name === v.participant_name) continue; // nobody scores themselves
    const byVoter = (index[v.participant_name] ||= {});
    const entry = (byVoter[v.voter_name] ||= { isCeo: false, scores: {} });
    entry.scores[v.category_id] = v.score;
    if (v.is_ceo) entry.isCeo = true;
  }

  const scored = presenters.filter((p) => index[p]).map((p) => {
    const voters = Object.entries(index[p]);

    const cats = categories.map((cat) => {
      const vals = voters.map(([, e]) => e.scores[cat.id]).filter((x) => x != null);
      const mean = vals.length ? vals.reduce((x, y) => x + y, 0) / vals.length : 0;
      return { median: median(vals), mean };
    });
    // Medians are whole or half numbers, so this sum is exact.
    const total = cats.reduce((sum, c) => sum + c.median, 0);
    const rawAvg = cats.reduce((sum, c) => sum + c.mean, 0);

    const voterAudit = voters
      .map(([name, e]) => ({
        name,
        isCeo: e.isCeo,
        scores: Object.fromEntries(categories.map((cat) => [cat.id, e.scores[cat.id] || 0])),
        total: categories.reduce((sum, cat) => sum + (e.scores[cat.id] || 0), 0),
      }))
      .sort((x, y) => Number(y.isCeo) - Number(x.isCeo));

    return {
      name: p,
      total,
      rawAvg,
      avgTotal: round2(rawAvg),
      tied: false,
      catBreakdown: categories.map((cat, i) => ({
        id: cat.id,
        icon: cat.icon,
        name: cat.name,
        median: cats[i].median,
        mean: round2(cats[i].mean),
      })),
      voterAudit,
    };
  });

  // Medians of 1-5 votes tie often. A tie goes to the higher average of all
  // votes; if that is level too, the earlier presenter keeps the higher place.
  scored.sort((x, y) => y.total - x.total || y.rawAvg - x.rawAvg);
  const perTotal = new Map();
  for (const r of scored) perTotal.set(r.total, (perTotal.get(r.total) || 0) + 1);
  for (const r of scored) r.tied = perTotal.get(r.total) > 1;
  return scored;
}

/**
 * Final placings. Anyone in `noPodium` still competes and can come last, but
 * can't take first, second or third: they are skipped, the next people move
 * up, and the skipped person places fourth at best.
 *
 * Each entry gets `prizeRank` (1-3 for the prize places, otherwise null),
 * `skipped` (true when their score would have put them in the top three) and
 * `naturalRank` (where the votes alone put them, before anyone was skipped).
 */
export function placeResults(ranked, noPodium = []) {
  const blocked = new Set(noPodium);
  const podium = [];
  const rest = [];
  ranked.forEach((r, i) => {
    const naturalRank = i + 1;
    if (podium.length < 3 && !blocked.has(r.name)) {
      podium.push({ ...r, naturalRank, prizeRank: podium.length + 1, skipped: false });
    } else {
      rest.push({ ...r, naturalRank, prizeRank: null, skipped: podium.length < 3 });
    }
  });
  return [...podium, ...rest];
}
