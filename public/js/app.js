// Ajusta aquí para pruebas o torneo real:
// Pruebas: matchSeconds = 60, breakSeconds = 20
// Real:    matchSeconds = 14 * 60, breakSeconds = 2 * 60
const TIMER_CONFIG = {
  matchSeconds: 14 * 60,
  breakSeconds: 2 * 60,
};

let state = loadTournamentState();
let readOnly = !isAdminSyncEnabled();
let lastProclaimedKey = null;

// --- Cronómetro ---
let timerInterval = null;
let timerSeconds = computeSyncedTimerSeconds(state);

function computeSyncedTimerSeconds(srcState) {
  const phaseDefault =
    srcState.timerPhase === "break" ? TIMER_CONFIG.breakSeconds : TIMER_CONFIG.matchSeconds;
  const baseRemaining =
    typeof srcState.timerRemaining === "number" ? srcState.timerRemaining : phaseDefault;

  if (srcState.timerRunning && srcState.timerUpdatedAt) {
    const elapsed = Math.max(0, Math.floor((Date.now() - srcState.timerUpdatedAt) / 1000));
    return Math.max(0, baseRemaining - elapsed);
  }
  return Math.max(0, baseRemaining);
}

function formatTime(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function formatDurationLabel(totalSeconds) {
  if (totalSeconds >= 60 && totalSeconds % 60 === 0) {
    return `${totalSeconds / 60} min`;
  }
  return formatTime(totalSeconds);
}

function playBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = 880;
    osc.connect(ctx.destination);
    osc.start();
    setTimeout(() => osc.stop(), 600);
  } catch {}
  if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
}

function stopTimer(syncRemote = false) {
  clearInterval(timerInterval);
  timerInterval = null;
  if (syncRemote) {
    state.timerRunning = false;
    state.timerRemaining = timerSeconds;
    state.timerUpdatedAt = Date.now();
    saveTournamentState(state);
  }
}

function setPhase(phase, autoStart = false) {
  stopTimer(false);
  state.timerPhase = phase;
  timerSeconds =
    phase === "break" ? TIMER_CONFIG.breakSeconds : TIMER_CONFIG.matchSeconds;
  state.timerRunning = Boolean(autoStart);
  state.timerRemaining = timerSeconds;
  state.timerUpdatedAt = Date.now();
  saveTournamentState(state);
  if (autoStart) startTimer(true);
  renderTimer();
}

function startTimer(syncRemote = true) {
  if (timerInterval) return;
  if (timerSeconds <= 0) {
    timerSeconds =
      state.timerPhase === "break" ? TIMER_CONFIG.breakSeconds : TIMER_CONFIG.matchSeconds;
  }

  if (syncRemote) {
    state.timerRunning = true;
    state.timerRemaining = timerSeconds;
    state.timerUpdatedAt = Date.now();
    saveTournamentState(state);
  }

  timerInterval = setInterval(() => {
    timerSeconds = computeSyncedTimerSeconds(state);
    if (timerSeconds <= 0) {
      timerSeconds = 0;
      stopTimer(false);
      playBeep();
      if (state.timerPhase === "break") {
        state.timerPhase = "match";
        timerSeconds = TIMER_CONFIG.matchSeconds;
        state.timerRunning = false;
        state.timerRemaining = timerSeconds;
        state.timerUpdatedAt = Date.now();
        saveTournamentState(state);
      }
    }
    renderTimer();
  }, 1000);

  renderTimer();
}

function renderTimer() {
  const hasTarget = Boolean(getActiveMatch() || isFinalActive());
  const timerBox = document.getElementById("timerBox");
  if (!timerBox) return;

  if (!hasTarget) {
    timerBox.classList.add("hidden");
    return;
  }
  timerBox.classList.remove("hidden");

  const isBreak = state.timerPhase === "break";
  const prefix = isFinalActive() ? "Gran Final · " : "";
  document.getElementById("timerPhaseLabel").textContent = isBreak
    ? `${prefix}Fase: Cambio / Descanso (${formatDurationLabel(TIMER_CONFIG.breakSeconds)})`
    : `${prefix}Fase: Partido (${formatDurationLabel(TIMER_CONFIG.matchSeconds)})`;
  document.getElementById("timerDisplay").textContent = formatTime(timerSeconds);
  document.getElementById("timerToggleBtn").textContent = timerInterval ? "Pausar" : "Iniciar";
  document.getElementById("timerSkipBreakBtn").classList.toggle("hidden", !isBreak);
}

// --- Helpers ---
function getTeamName(teamId) {
  return state.teams.find((t) => t.id === teamId)?.name || `Equipo ${teamId}`;
}

function isFinalActive() {
  return state.activeTarget?.type === "final";
}

function getActiveMatch() {
  if (isFinalActive()) return null;
  return state.matches.find((m) => m.id === state.activeTarget?.id) || state.matches[0] || null;
}

function getNextTargetAfterMatch(currentId) {
  const idx = state.matches.findIndex((m) => m.id === currentId);
  const after = state.matches.slice(idx + 1).find((m) => !m.finalized);
  if (after) return { type: "match", id: after.id };

  const anyPending = state.matches.find((m) => !m.finalized);
  if (anyPending) return { type: "match", id: anyPending.id };

  return { type: "final" };
}

function getFinalists() {
  const standings = computeStandings(state.teams, state.matches);
  return {
    standings,
    f1: standings[0] || { id: null, name: "1º Tabla" },
    f2: standings[1] || { id: null, name: "2º Tabla" },
  };
}

function allGroupMatchesFinalized() {
  return state.matches.length > 0 && state.matches.every((m) => m.finalized);
}

function isFinalWinnerDeclared() {
  const f = state.final;
  if (!f.finalized) return false;
  if (f.homeGoals !== f.awayGoals) return true;
  return Boolean(f.shootoutFinalized && f.homePens !== f.awayPens);
}

function shouldShowFinalSection() {
  const f = state.final;
  return Boolean(
    isFinalActive() ||
      allGroupMatchesFinalized() ||
      f.played ||
      f.finalized ||
      f.shootoutOpen
  );
}

function normalizeFinalShots() {
  state.final.homeShots = Array.isArray(state.final.homeShots) ? state.final.homeShots : [];
  state.final.awayShots = Array.isArray(state.final.awayShots) ? state.final.awayShots : [];
}

function syncPensCount() {
  normalizeFinalShots();
  const f = state.final;
  f.homePens = f.homeShots.filter((s) => s === "goal").length;
  f.awayPens = f.awayShots.filter((s) => s === "goal").length;
}

function getChampionSummary() {
  if (!isFinalWinnerDeclared()) return null;
  const { standings, f1, f2 } = getFinalists();
  const f = state.final;

  let champion = f1;
  let runnerUp = f2;
  let method = "tiempo reglamentario";

  if (f.awayGoals > f.homeGoals) {
    champion = f2;
    runnerUp = f1;
  } else if (f.homeGoals === f.awayGoals) {
    champion = f.homePens > f.awayPens ? f1 : f2;
    runnerUp = f.homePens > f.awayPens ? f2 : f1;
    method = `penales (${f.homePens}-${f.awayPens})`;
  }

  return {
    key: `${champion.id}-${runnerUp.id}-${method}`,
    champion,
    runnerUp,
    third: standings[2] || { name: "—" },
    fourth: standings[3] || { name: "—" },
    method,
  };
}

function nextTeamId() {
  return state.teams.reduce((max, t) => Math.max(max, t.id), 0) + 1;
}

// --- Modales ---
function openModal(id) {
  document.getElementById(id)?.classList.remove("hidden");
}

function closeModal(id) {
  document.getElementById(id)?.classList.add("hidden");
}

document.querySelectorAll("[data-close-modal]").forEach((btn) => {
  btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
});

// --- Renderizado ---
function renderActiveMatch() {
  const { f1, f2 } = getFinalists();

  if (isFinalActive()) {
    const f = state.final;
    const isLocked = Boolean(f.finalized);
    document.getElementById("activeMatchMeta").textContent = "🏆 GRAN FINAL · 21:36 - 21:50";

    const statusEl = document.getElementById("activeMatchStatus");
    statusEl.textContent = isLocked ? "Finalizada" : f.played ? "En curso" : "Pendiente";
    statusEl.className = isLocked
      ? "ml-2 text-[11px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300"
      : "ml-2 text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-amber-300";

    document.getElementById("activeHomeName").textContent = `1º ${f1.name}`;
    document.getElementById("activeAwayName").textContent = `2º ${f2.name}`;
    document.getElementById("activeHomeGoals").textContent = f.homeGoals;
    document.getElementById("activeAwayGoals").textContent = f.awayGoals;

    document.querySelectorAll(".match-score-btn").forEach((btn) => {
      btn.disabled = isLocked;
    });

    document.getElementById("lockNotice").textContent = isLocked
      ? "Gran Final bloqueada. Reabre solo si necesitas corregir."
      : "Final activa: si empatan al cerrar, se habilitarán los penales aquí mismo.";

    document.getElementById("finalizeMatchBtn").textContent = "✅ Finalizar Gran Final";
    document.getElementById("finalizeMatchBtn").classList.toggle("hidden", isLocked);
    document.getElementById("reopenMatchBtn").classList.toggle("hidden", !isLocked);
    return;
  }

  const match = getActiveMatch();
  if (!match) return;

  const isLocked = Boolean(match.finalized);
  document.getElementById("activeMatchMeta").textContent = `P${match.id} · ${match.time}`;

  const statusEl = document.getElementById("activeMatchStatus");
  statusEl.textContent = isLocked ? "Finalizado" : match.played ? "En curso" : "Pendiente";
  statusEl.className = isLocked
    ? "ml-2 text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300"
    : "ml-2 text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300";

  document.getElementById("activeHomeName").textContent = getTeamName(match.homeId);
  document.getElementById("activeAwayName").textContent = getTeamName(match.awayId);
  document.getElementById("activeHomeGoals").textContent = match.homeGoals;
  document.getElementById("activeAwayGoals").textContent = match.awayGoals;

  document.querySelectorAll(".match-score-btn").forEach((btn) => {
    btn.disabled = isLocked;
  });

  document.getElementById("lockNotice").textContent = isLocked
    ? "Partido finalizado: marcador bloqueado. Reabre solo si necesitas corregir."
    : "Edición habilitada mientras el partido no esté finalizado.";

  document.getElementById("finalizeMatchBtn").textContent = "✅ Finalizar partido y pasar a cambio";
  document.getElementById("finalizeMatchBtn").classList.toggle("hidden", isLocked);
  document.getElementById("reopenMatchBtn").classList.toggle("hidden", !isLocked);
}

function renderShotDots(shots, totalSlots = 3) {
  const list = Array.isArray(shots) ? shots : [];
  const count = Math.max(totalSlots, list.length);
  const dots = [];
  for (let i = 0; i < count; i++) {
    const shot = list[i];
    const isSudden = i >= 3;
    if (shot === "goal") {
      dots.push(
        `<span title="Gol" class="w-6 h-6 rounded-full bg-emerald-500/20 border border-emerald-400 text-emerald-300 flex items-center justify-center text-xs font-bold">⚽</span>`
      );
    } else if (shot === "miss") {
      dots.push(
        `<span title="Falló" class="w-6 h-6 rounded-full bg-rose-500/20 border border-rose-400 text-rose-300 flex items-center justify-center text-xs font-bold">✕</span>`
      );
    } else {
      dots.push(
        `<span class="w-6 h-6 rounded-full bg-slate-900 border ${
          isSudden ? "border-amber-500/40 border-dashed" : "border-slate-700"
        } text-[10px] text-slate-500 flex items-center justify-center">${i + 1}</span>`
      );
    }
  }
  return dots.join("");
}

function renderActiveShootout() {
  const box = document.getElementById("activeShootoutBox");
  if (!box) return;

  const f = state.final;
  const isDraw = f.homeGoals === f.awayGoals;
  const show = Boolean(isFinalActive() && (f.shootoutOpen || (f.finalized && isDraw)));

  box.classList.toggle("hidden", !show);
  if (!show) return;

  normalizeFinalShots();
  const { f1, f2 } = getFinalists();
  const suddenDeath = f.homeShots.length > 3 || f.awayShots.length > 3;
  const penLocked = Boolean(f.shootoutFinalized);

  document.getElementById("activeShootoutTitle").textContent = `⚽ Empate · ${
    suddenDeath ? "Muerte súbita" : "Tanda de 3 penales"
  } (${f.homePens} - ${f.awayPens})`;

  const badge = document.getElementById("activeShootoutBadge");
  badge.textContent = penLocked ? "Definidos" : "En curso";
  badge.className = penLocked
    ? "text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300"
    : "text-[11px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-200";

  document.getElementById("shootoutHomeName").textContent = `1º ${f1.name}`;
  document.getElementById("shootoutAwayName").textContent = `2º ${f2.name}`;
  document.getElementById("shootoutHomeDots").innerHTML = renderShotDots(f.homeShots);
  document.getElementById("shootoutAwayDots").innerHTML = renderShotDots(f.awayShots);

  [
    "shootoutHomeGoalBtn",
    "shootoutHomeMissBtn",
    "shootoutHomeUndoBtn",
    "shootoutAwayGoalBtn",
    "shootoutAwayMissBtn",
    "shootoutAwayUndoBtn",
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.disabled = penLocked;
  });

  document.getElementById("shootoutFinalizeBtn").classList.toggle("hidden", penLocked);
  document.getElementById("shootoutReopenBtn").classList.toggle("hidden", !penLocked);
}

function renderTeamsModal() {
  const container = document.getElementById("teamsInputs");
  if (!container) return;
  container.innerHTML = "";

  state.teams.forEach((team, idx) => {
    const row = document.createElement("div");
    row.className = "flex items-center gap-2";

    const input = document.createElement("input");
    input.type = "text";
    input.value = team.name;
    input.className =
      "w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-emerald-500";
    input.addEventListener("input", (e) => {
      state.teams[idx].name = e.target.value.trim() || `Team ${idx + 1}`;
      saveTournamentState(state);
      renderActiveMatch();
      renderActiveShootout();
      renderStandings();
      renderFinal();
      renderPodiumModal(false);
    });

    row.appendChild(input);

    if (state.teams.length > 2) {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.textContent = "×";
      delBtn.className = "px-3 py-2 rounded-xl bg-slate-800 hover:bg-rose-900/60 text-slate-300 font-bold";
      delBtn.addEventListener("click", () => removeTeam(team.id));
      row.appendChild(delBtn);
    }

    container.appendChild(row);
  });
}

function renderMatchesModal() {
  const container = document.getElementById("matchesSelectorList");
  if (!container) return;
  const { f1, f2 } = getFinalists();

  const matchesHtml = state.matches
    .map((m) => {
      const active = !isFinalActive() && m.id === getActiveMatch()?.id;
      const badge = m.finalized ? "Finalizado" : m.played ? "En curso" : "Pendiente";
      return `
        <button onclick="selectMatch(${m.id})" class="w-full text-left p-3 rounded-xl border ${
          active
            ? "border-emerald-500 bg-emerald-500/10"
            : "border-slate-800 bg-slate-950 hover:bg-slate-800/70"
        } flex items-center justify-between gap-2 transition">
          <div>
            <div class="text-xs text-slate-400">P${m.id} · ${m.time}</div>
            <div class="text-sm font-semibold">${getTeamName(m.homeId)} vs ${getTeamName(m.awayId)}</div>
          </div>
          <div class="text-right">
            <div class="font-mono font-bold text-sm">${m.homeGoals} - ${m.awayGoals}</div>
            <div class="text-[11px] text-slate-400">${badge}</div>
          </div>
        </button>`;
    })
    .join("");

  const finalActive = isFinalActive();
  const finalBadge = state.final.finalized ? "Finalizada" : state.final.played ? "En curso" : "Pendiente";
  const finalHtml = `
    <button onclick="selectFinal()" class="w-full text-left p-3 rounded-xl border ${
      finalActive
        ? "border-amber-500 bg-amber-500/15"
        : "border-amber-500/30 bg-slate-950 hover:bg-slate-800/70"
    } flex items-center justify-between gap-2 transition mt-2">
      <div>
        <div class="text-xs text-amber-400 font-semibold">🏆 GRAN FINAL · 21:36 - 21:50</div>
        <div class="text-sm font-semibold">1º ${f1.name} vs 2º ${f2.name}</div>
      </div>
      <div class="text-right">
        <div class="font-mono font-bold text-sm">${state.final.homeGoals} - ${state.final.awayGoals}</div>
        <div class="text-[11px] text-slate-400">${finalBadge}</div>
      </div>
    </button>`;

  container.innerHTML = matchesHtml + finalHtml;
}

function renderStandings() {
  const body = document.getElementById("standingsBody");
  if (!body) return;
  const rows = computeStandings(state.teams, state.matches);

  body.innerHTML = rows
    .map((r, i) => {
      const isFinalist = i < 2;
      return `
        <tr class="${isFinalist ? "bg-emerald-500/5" : ""}">
          <td class="py-2 pr-2 font-bold ${isFinalist ? "text-emerald-400" : "text-slate-400"}">${i + 1}</td>
          <td class="py-2 font-semibold whitespace-nowrap">${r.name}</td>
          <td class="py-2 text-center text-slate-300">${r.pj}</td>
          <td class="py-2 text-center text-slate-300">${r.g}</td>
          <td class="py-2 text-center text-slate-300">${r.e}</td>
          <td class="py-2 text-center text-slate-300">${r.p}</td>
          <td class="py-2 text-center text-slate-300">${r.gf}</td>
          <td class="py-2 text-center text-slate-300">${r.gc}</td>
          <td class="py-2 text-center font-medium ${
            r.dg > 0 ? "text-emerald-400" : r.dg < 0 ? "text-rose-400" : "text-slate-400"
          }">${r.dg > 0 ? "+" : ""}${r.dg}</td>
          <td class="py-2 text-center font-extrabold text-emerald-400">${r.pts}</td>
        </tr>`;
    })
    .join("");
}

function renderFinal() {
  const section = document.getElementById("finalSection");
  const container = document.getElementById("finalContainer");
  if (!section || !container) return;

  if (!shouldShowFinalSection()) {
    section.classList.add("hidden");
    return;
  }
  section.classList.remove("hidden");

  const { f1, f2 } = getFinalists();
  const f = state.final;
  const locked = Boolean(f.finalized);

  container.innerHTML = `
    <div class="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] items-center gap-2">
      <div class="flex items-center justify-between sm:justify-end gap-2 bg-slate-950/80 border border-amber-500/20 rounded-xl px-3 py-2">
        <span class="font-bold text-sm text-amber-200">1º ${f1.name}</span>
        <div class="flex items-center gap-1.5">
          <button onclick="changeFinalScore('home', -1)" ${locked ? "disabled" : ""} class="admin-only w-7 h-7 rounded-lg bg-slate-800 font-bold">−</button>
          <span class="w-6 text-center font-mono font-bold text-lg">${f.homeGoals}</span>
          <button onclick="changeFinalScore('home', 1)" ${locked ? "disabled" : ""} class="admin-only w-7 h-7 rounded-lg bg-amber-600 text-white font-bold">+</button>
        </div>
      </div>

      <span class="hidden sm:inline text-xs font-mono text-amber-400/80 px-1">VS</span>

      <div class="flex items-center justify-between sm:justify-start gap-2 bg-slate-950/80 border border-amber-500/20 rounded-xl px-3 py-2">
        <span class="font-bold text-sm text-amber-200">2º ${f2.name}</span>
        <div class="flex items-center gap-1.5">
          <button onclick="changeFinalScore('away', -1)" ${locked ? "disabled" : ""} class="admin-only w-7 h-7 rounded-lg bg-slate-800 font-bold">−</button>
          <span class="w-6 text-center font-mono font-bold text-lg">${f.awayGoals}</span>
          <button onclick="changeFinalScore('away', 1)" ${locked ? "disabled" : ""} class="admin-only w-7 h-7 rounded-lg bg-amber-600 text-white font-bold">+</button>
        </div>
      </div>
    </div>

    <div class="mt-3 flex flex-wrap justify-end gap-2 admin-only">
      <button onclick="selectFinal()" class="text-xs px-3 py-1.5 rounded-lg font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
        ⏱ Cargar en consola
      </button>
      <button onclick="toggleFinalFinalize()" class="text-xs px-3 py-1.5 rounded-lg font-semibold ${
        locked ? "bg-amber-600/20 text-amber-300 border border-amber-500/30" : "bg-slate-800 text-slate-200"
      }">
        ${locked ? "🔓 Reabrir Final" : "✅ Finalizar Gran Final"}
      </button>
    </div>
  `;
}

function renderPodiumModal(autoOpen = false) {
  const btn = document.getElementById("openPodiumModalBtn");
  const summary = getChampionSummary();

  if (!summary) {
    btn?.classList.add("hidden");
    lastProclaimedKey = null;
    return;
  }

  btn?.classList.remove("hidden");
  document.getElementById("podiumModalSubtitle").textContent = `Definido por ${summary.method}`;

  const cards = [
    { medal: "🥇 1º Campeón", name: summary.champion.name, cls: "border-amber-400/50 bg-amber-950/30" },
    { medal: "🥈 2º Subcampeón", name: summary.runnerUp.name, cls: "border-slate-500/40 bg-slate-950/70" },
    { medal: "🥉 3º Puesto", name: summary.third.name, cls: "border-orange-700/40 bg-slate-950/50" },
    { medal: "4º Puesto", name: summary.fourth.name, cls: "border-slate-800 bg-slate-950/40" },
  ];

  document.getElementById("podiumList").innerHTML = cards
    .map(
      (c) => `
      <div class="border ${c.cls} rounded-xl p-3">
        <div class="text-xs font-semibold text-slate-400">${c.medal}</div>
        <div class="text-sm font-bold text-white mt-0.5">${c.name}</div>
      </div>`
    )
    .join("");

  if (autoOpen && summary.key !== lastProclaimedKey) {
    lastProclaimedKey = summary.key;
    openModal("podiumModal");
  }
}

// --- Acciones ---
window.selectMatch = (id) => {
  state.activeTarget = { type: "match", id };
  setPhase("match", false);
  closeModal("matchesModal");
  renderAll(false);
};

window.selectFinal = () => {
  state.activeTarget = { type: "final" };
  setPhase("match", false);
  closeModal("matchesModal");
  renderAll(false);
};

function changeActiveScore(side, delta) {
  if (isFinalActive()) {
    if (state.final.finalized) return;
    changeFinalScore(side, delta);
    return;
  }
  const match = getActiveMatch();
  if (!match || match.finalized) return;
  if (side === "home") match.homeGoals = Math.max(0, (Number(match.homeGoals) || 0) + delta);
  else match.awayGoals = Math.max(0, (Number(match.awayGoals) || 0) + delta);
  match.played = true;
  saveTournamentState(state);
  renderActiveMatch();
  renderStandings();
  renderFinal();
  renderPodiumModal(false);
}

function finalizeCurrentTarget() {
  if (!isFinalActive()) {
    const match = getActiveMatch();
    if (!match) return;
    if (
      !confirm(
        `¿Finalizar P${match.id} (${getTeamName(match.homeId)} ${match.homeGoals} - ${match.awayGoals} ${getTeamName(
          match.awayId
        )}) y pasar al tiempo de cambio?`
      )
    ) {
      return;
    }

    match.played = true;
    match.finalized = true;
    state.activeTarget = getNextTargetAfterMatch(match.id);
    setPhase("break", false);
    renderAll(false);
    return;
  }

  const f = state.final;
  if (!confirm("¿Finalizar el tiempo reglamentario de la Gran Final?")) return;

  f.played = true;
  f.finalized = true;
  stopTimer(false);
  state.timerRunning = false;
  state.timerRemaining = timerSeconds;
  state.timerUpdatedAt = Date.now();

  if (f.homeGoals === f.awayGoals) {
    f.shootoutOpen = true;
    f.shootoutFinalized = false;
    saveTournamentState(state);
    renderAll(false);
    return;
  }

  f.shootoutOpen = false;
  f.shootoutFinalized = true;
  saveTournamentState(state);
  renderAll(true);
}

function recordShot(side, outcome) {
  const f = state.final;
  if (f.shootoutFinalized) return;
  normalizeFinalShots();
  const list = side === "home" ? f.homeShots : f.awayShots;
  list.push(outcome);
  syncPensCount();
  saveTournamentState(state);
  renderActiveShootout();
  renderPodiumModal(false);
}

function undoShot(side) {
  const f = state.final;
  if (f.shootoutFinalized) return;
  normalizeFinalShots();
  const list = side === "home" ? f.homeShots : f.awayShots;
  list.pop();
  syncPensCount();
  saveTournamentState(state);
  renderActiveShootout();
  renderPodiumModal(false);
}

function resetShootout() {
  const f = state.final;
  if (!confirm("¿Reiniciar la tanda de penales?")) return;
  f.homeShots = [];
  f.awayShots = [];
  f.homePens = 0;
  f.awayPens = 0;
  f.shootoutFinalized = false;
  saveTournamentState(state);
  renderActiveShootout();
  renderPodiumModal(false);
}

function finalizeShootout() {
  const f = state.final;
  syncPensCount();
  if (f.homePens === f.awayPens) {
    alert("En penales no puede quedar igualado (continúa tanda / muerte súbita hasta definir).");
    return;
  }
  if (!confirm("¿Cerrar y confirmar el resultado por penales?")) return;
  f.shootoutFinalized = true;
  saveTournamentState(state);
  renderAll(true);
}

function reopenShootout() {
  if (!confirm("¿Reabrir la tanda de penales para corregir?")) return;
  state.final.shootoutFinalized = false;
  saveTournamentState(state);
  renderAll(false);
}

window.changeFinalScore = (side, delta) => {
  if (state.final.finalized) return;
  if (side === "home") state.final.homeGoals = Math.max(0, (Number(state.final.homeGoals) || 0) + delta);
  else state.final.awayGoals = Math.max(0, (Number(state.final.awayGoals) || 0) + delta);
  state.final.played = true;
  saveTournamentState(state);
  renderActiveMatch();
  renderFinal();
  renderPodiumModal(false);
};

window.toggleFinalFinalize = () => {
  if (!state.final.finalized) {
    finalizeCurrentTarget();
    return;
  }
  if (!confirm("¿Reabrir la Gran Final para corregir el marcador?")) return;
  state.final.finalized = false;
  state.final.shootoutOpen = false;
  state.final.shootoutFinalized = false;
  state.final.homeShots = [];
  state.final.awayShots = [];
  state.final.homePens = 0;
  state.final.awayPens = 0;
  saveTournamentState(state);
  renderAll(false);
};

function removeTeam(teamId) {
  if (!confirm("¿Quitar este equipo y regenerar el fixture todos contra todos?")) return;
  state.teams = state.teams.filter((t) => t.id !== teamId);
  state.matches = buildRoundRobinMatches(state.teams);
  state.activeTarget = state.matches[0] ? { type: "match", id: state.matches[0].id } : { type: "final" };
  state.final = cloneData(DEFAULT_STATE.final);
  setPhase("match", false);
  renderAll(false);
}

function applyReadOnlyUI() {
  document.body.classList.toggle("read-only", readOnly);
  document.getElementById("modeBadge").textContent = readOnly
    ? "Espectador (En vivo)"
    : "Organizador (Edición activa)";
}

function renderAll(autoOpenPodium = false) {
  applyReadOnlyUI();
  renderActiveMatch();
  renderTimer();
  renderActiveShootout();
  renderStandings();
  renderFinal();
  renderPodiumModal(autoOpenPodium);
  if (!document.getElementById("teamsModal")?.classList.contains("hidden")) renderTeamsModal();
  if (!document.getElementById("matchesModal")?.classList.contains("hidden")) renderMatchesModal();
}

// --- Eventos ---
document.getElementById("homePlusBtn")?.addEventListener("click", () => changeActiveScore("home", 1));
document.getElementById("homeMinusBtn")?.addEventListener("click", () => changeActiveScore("home", -1));
document.getElementById("awayPlusBtn")?.addEventListener("click", () => changeActiveScore("away", 1));
document.getElementById("awayMinusBtn")?.addEventListener("click", () => changeActiveScore("away", -1));

document.getElementById("finalizeMatchBtn")?.addEventListener("click", finalizeCurrentTarget);

document.getElementById("reopenMatchBtn")?.addEventListener("click", () => {
  if (isFinalActive()) {
    toggleFinalFinalize();
    return;
  }
  const match = getActiveMatch();
  if (!match) return;
  if (!confirm(`¿Reabrir P${match.id} para corregir el marcador?`)) return;
  match.finalized = false;
  saveTournamentState(state);
  renderAll(false);
});

document.getElementById("resetActiveMatchBtn")?.addEventListener("click", () => {
  if (isFinalActive()) {
    if (!confirm("¿Reiniciar la Gran Final a 0-0 y desbloquear?")) return;
    state.final = cloneData(DEFAULT_STATE.final);
    setPhase("match", false);
    renderAll(false);
    return;
  }
  const match = getActiveMatch();
  if (!match) return;
  if (!confirm(`¿Reiniciar P${match.id} a 0-0 y desbloquear?`)) return;
  match.homeGoals = 0;
  match.awayGoals = 0;
  match.played = false;
  match.finalized = false;
  setPhase("match", false);
  renderAll(false);
});

document.getElementById("shootoutHomeGoalBtn")?.addEventListener("click", () => recordShot("home", "goal"));
document.getElementById("shootoutHomeMissBtn")?.addEventListener("click", () => recordShot("home", "miss"));
document.getElementById("shootoutHomeUndoBtn")?.addEventListener("click", () => undoShot("home"));
document.getElementById("shootoutAwayGoalBtn")?.addEventListener("click", () => recordShot("away", "goal"));
document.getElementById("shootoutAwayMissBtn")?.addEventListener("click", () => recordShot("away", "miss"));
document.getElementById("shootoutAwayUndoBtn")?.addEventListener("click", () => undoShot("away"));
document.getElementById("shootoutResetBtn")?.addEventListener("click", resetShootout);
document.getElementById("shootoutFinalizeBtn")?.addEventListener("click", finalizeShootout);
document.getElementById("shootoutReopenBtn")?.addEventListener("click", reopenShootout);
document.getElementById("openPodiumModalBtn")?.addEventListener("click", () => openModal("podiumModal"));

document.getElementById("timerToggleBtn")?.addEventListener("click", () => {
  if (timerInterval) {
    stopTimer(true);
    renderTimer();
  } else {
    startTimer(true);
  }
});

document.getElementById("timerResetPhaseBtn")?.addEventListener("click", () => {
  setPhase(state.timerPhase, false);
});

document.getElementById("timerSkipBreakBtn")?.addEventListener("click", () => {
  setPhase("match", false);
});

document.getElementById("openTeamsModalBtn")?.addEventListener("click", () => {
  renderTeamsModal();
  openModal("teamsModal");
});

document.getElementById("openMatchesModalBtn")?.addEventListener("click", () => {
  renderMatchesModal();
  openModal("matchesModal");
});

document.getElementById("addTeamBtn")?.addEventListener("click", () => {
  state.teams.push({ id: nextTeamId(), name: `Team ${state.teams.length + 1}` });
  state.matches = buildRoundRobinMatches(state.teams);
  state.activeTarget = state.matches[0] ? { type: "match", id: state.matches[0].id } : { type: "final" };
  state.final = cloneData(DEFAULT_STATE.final);
  setPhase("match", false);
  renderAll(false);
});

document.getElementById("regenerateFixtureBtn")?.addEventListener("click", () => {
  if (!confirm("¿Regenerar el fixture todos contra todos y reiniciar marcadores?")) return;
  state.matches = buildRoundRobinMatches(state.teams);
  state.activeTarget = state.matches[0] ? { type: "match", id: state.matches[0].id } : { type: "final" };
  state.final = cloneData(DEFAULT_STATE.final);
  setPhase("match", false);
  renderAll(false);
});

document.getElementById("resetNamesBtn")?.addEventListener("click", () => {
  if (!confirm("¿Restaurar los nombres por defecto?")) return;
  state.teams = state.teams.map((t, i) => ({ ...t, name: `Team ${i + 1}` }));
  saveTournamentState(state);
  renderAll(false);
});

document.getElementById("resetFinalBtn")?.addEventListener("click", () => {
  state.final = cloneData(DEFAULT_STATE.final);
  saveTournamentState(state);
  renderAll(false);
});

document.getElementById("resetScoresBtn")?.addEventListener("click", () => {
  if (!confirm("¿Reiniciar todos los marcadores a 0-0 manteniendo los equipos?")) return;
  state.matches = state.matches.map((m) => ({
    ...m,
    homeGoals: 0,
    awayGoals: 0,
    played: false,
    finalized: false,
  }));
  state.activeTarget = state.matches[0] ? { type: "match", id: state.matches[0].id } : { type: "final" };
  state.final = cloneData(DEFAULT_STATE.final);
  setPhase("match", false);
  renderAll(false);
});

document.getElementById("exportJsonBtn")?.addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "torneo-futbol-backup.json";
  a.click();
  URL.revokeObjectURL(url);
});

document.getElementById("clearStorageBtn")?.addEventListener("click", () => {
  if (!confirm("¿Borrar TODOS los datos guardados en localStorage?")) return;
  clearTournamentStorage();
  state = cloneData(DEFAULT_STATE);
  setPhase("match", false);
  renderAll(false);
});

document.getElementById("shareWhatsappBtn")?.addEventListener("click", () => {
  const rows = computeStandings(state.teams, state.matches);
  let text = "⚽ *TORNEO - TABLA ACTUAL*\n\n";
  rows.forEach((r, i) => {
    text += `${i + 1}. *${r.name}* — ${r.pts} pts (PJ:${r.pj} DG:${r.dg > 0 ? "+" : ""}${r.dg} GF:${r.gf})\n`;
  });
  text += "\n📅 *RESULTADOS*\n";
  state.matches.forEach((m) => {
    const h = getTeamName(m.homeId);
    const a = getTeamName(m.awayId);
    text += m.played
      ? `P${m.id}: ${h} ${m.homeGoals} - ${m.awayGoals} ${a}${m.finalized ? " (FIN)" : ""}\n`
      : `P${m.id}: ${h} vs ${a} (${m.time})\n`;
  });
  const f1 = rows[0]?.name || "1º Tabla";
  const f2 = rows[1]?.name || "2º Tabla";
  if (state.final.played) {
    const penText =
      state.final.homeGoals === state.final.awayGoals
        ? ` (PEN ${state.final.homePens}-${state.final.awayPens})`
        : "";
    text += `\n🏆 *GRAN FINAL*: ${f1} ${state.final.homeGoals} - ${state.final.awayGoals} ${f2}${penText}${
      state.final.finalized ? " (FIN)" : ""
    }`;
  }
  window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank");
});

initRealtimeSync(
  (remoteState, onAuthError) => {
    stopTimer(false);
    state = {
      ...cloneData(DEFAULT_STATE),
      ...remoteState,
      final: {
        ...cloneData(DEFAULT_STATE.final),
        ...(remoteState.final || {}),
        homeShots: Array.isArray(remoteState.final?.homeShots) ? remoteState.final.homeShots : [],
        awayShots: Array.isArray(remoteState.final?.awayShots) ? remoteState.final.awayShots : [],
      },
    };

    timerSeconds = computeSyncedTimerSeconds(state);
    if (state.timerRunning && timerSeconds > 0) {
      startTimer(false);
    }
    renderAll(false);
  },
  () => {
    stopTimer(false);
    readOnly = true;
    document.getElementById("accessDeniedScreen")?.classList.remove("hidden");
  }
);

timerSeconds = computeSyncedTimerSeconds(state);
if (state.timerRunning && timerSeconds > 0) {
  startTimer(false);
}
renderAll(false);