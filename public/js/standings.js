function getHeadToHeadComparison(matches, idA, idB) {
  const match = matches.find(
    (m) => m.played && ((m.homeId === idA && m.awayId === idB) || (m.homeId === idB && m.awayId === idA))
  );
  if (!match) return 0;

  const goalsA = match.homeId === idA ? match.homeGoals : match.awayGoals;
  const goalsB = match.homeId === idA ? match.awayGoals : match.homeGoals;

  if (goalsA > goalsB) return -1;
  if (goalsB > goalsA) return 1;
  return 0;
}

function computeStandings(teams, matches) {
  const map = new Map();

  teams.forEach((team) => {
    map.set(team.id, {
      id: team.id,
      name: team.name,
      pj: 0,
      g: 0,
      e: 0,
      p: 0,
      gf: 0,
      gc: 0,
      dg: 0,
      pts: 0,
    });
  });

  matches.forEach((match) => {
    if (!match.played) return;
    const home = map.get(match.homeId);
    const away = map.get(match.awayId);
    if (!home || !away) return;

    home.pj++;
    away.pj++;
    home.gf += match.homeGoals;
    home.gc += match.awayGoals;
    away.gf += match.awayGoals;
    away.gc += match.homeGoals;

    if (match.homeGoals > match.awayGoals) {
      home.g++;
      home.pts += 3;
      away.p++;
    } else if (match.homeGoals < match.awayGoals) {
      away.g++;
      away.pts += 3;
      home.p++;
    } else {
      home.e++;
      away.e++;
      home.pts += 1;
      away.pts += 1;
    }
  });

  const rows = Array.from(map.values()).map((row) => ({
    ...row,
    dg: row.gf - row.gc,
  }));

  rows.sort((a, b) => {
    if (b.pts !== a.pts) return b.pts - a.pts;
    if (b.dg !== a.dg) return b.dg - a.dg;
    if (b.gf !== a.gf) return b.gf - a.gf;
    return getHeadToHeadComparison(matches, a.id, b.id);
  });

  return rows;
}