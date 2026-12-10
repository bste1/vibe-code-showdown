// Final scoring: the CEO's 1-5 per category (up to 25) plus the team's
// per-category average (up to 25), for a total out of 50.

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * @param voteRows   rows from the votes table for one session
 * @param presenters names to rank (the people who actually presented)
 * @param categories [{ id, icon, name }]
 */
export function computeResults(voteRows, presenters, categories) {
  // Index every row once so large sessions (thousands of rows) stay fast.
  const ceoIndex = {}; // presenter -> { catId: score }
  const teamIndex = {}; // presenter -> { voter -> { catId: score } }
  for (const v of voteRows) {
    if (v.is_ceo) {
      (ceoIndex[v.participant_name] ||= {})[v.category_id] = v.score;
    } else {
      const byVoter = (teamIndex[v.participant_name] ||= {});
      (byVoter[v.voter_name] ||= {})[v.category_id] = v.score;
    }
  }

  const scored = presenters.map((p) => {
    const ceoForP = ceoIndex[p] || {};
    const ceoTotal = categories.reduce((s, c) => s + (ceoForP[c.id] || 0), 0);

    const voterMap = teamIndex[p] || {};
    const voterNames = Object.keys(voterMap);

    const catMeans = categories.map((cat) => {
      const vals = voterNames.map((vn) => voterMap[vn][cat.id]).filter((v) => v != null);
      if (!vals.length) return 0;
      return vals.reduce((a, b) => a + b, 0) / vals.length;
    });
    const teamRaw = catMeans.reduce((a, b) => a + b, 0);

    const voterAudit = voterNames.map((vn) => {
      const scores = {};
      let total = 0;
      categories.forEach((cat) => {
        const sc = voterMap[vn][cat.id] || 0;
        scores[cat.id] = sc;
        total += sc;
      });
      return { name: vn, scores, total };
    });

    return {
      name: p,
      rawTotal: ceoTotal + teamRaw,
      ceoTotal: round1(ceoTotal),
      teamTotal: round1(teamRaw),
      total: round1(ceoTotal + teamRaw),
      catBreakdown: categories.map((cat, i) => ({
        id: cat.id,
        icon: cat.icon,
        name: cat.name,
        ceo: ceoForP[cat.id] || 0,
        team: round1(catMeans[i]),
      })),
      voterAudit,
      ceoBreakdown: ceoForP,
    };
  });

  // Rank on the unrounded total so a 0.04 gap isn't hidden by rounding.
  // An exact tie goes to whoever the CEO scored higher.
  scored.sort((a, b) => b.rawTotal - a.rawTotal || b.ceoTotal - a.ceoTotal);
  return scored;
}

/**
 * Final placings. Anyone in `noPodium` still competes and can come last, but
 * can't take first, second or third: they are skipped, the next people move
 * up, and the skipped person places fourth at best.
 *
 * Each entry gets `prizeRank` (1-3 for the cash places, otherwise null) and
 * `skipped` (true when their score would have put them in the top three).
 */
export function placeResults(ranked, noPodium = []) {
  const blocked = new Set(noPodium);
  const podium = [];
  const rest = [];
  for (const r of ranked) {
    if (podium.length < 3 && !blocked.has(r.name)) {
      podium.push({ ...r, prizeRank: podium.length + 1, skipped: false });
    } else {
      rest.push({ ...r, prizeRank: null, skipped: podium.length < 3 });
    }
  }
  return [...podium, ...rest];
}
