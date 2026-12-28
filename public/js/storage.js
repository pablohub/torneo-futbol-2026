const STORAGE_KEY = "torneo_futbol_state_v2";
const TOKEN_SESSION_KEY = "torneo_futbol_admin_token";

const DEFAULT_MATCH_TIMES = [
  "20:00 - 20:14",
  "20:16 - 20:30",
  "20:32 - 20:46",
  "20:48 - 21:02",
  "21:04 - 21:18",
  "21:20 - 21:34",
];

const DEFAULT_STATE = {
  activeTarget: { type: "match", id: 1 }, // { type: "match", id } | { type: "final" }
  timerPhase: "match", // "match" | "break"
  timerRunning: false,
  timerRemaining: 14 * 60,
  timerUpdatedAt: 0,
  teams: [
    { id: 1, name: "Team 1" },
    { id: 2, name: "Team 2" },
    { id: 3, name: "Team 3" },
    { id: 4, name: "Team 4" },
  ],
  matches: [
    { id: 1, time: DEFAULT_MATCH_TIMES[0], homeId: 1, awayId: 2, homeGoals: 0, awayGoals: 0, played: false, finalized: false },
    { id: 2, time: DEFAULT_MATCH_TIMES[1], homeId: 3, awayId: 4, homeGoals: 0, awayGoals: 0, played: false, finalized: false },
    { id: 3, time: DEFAULT_MATCH_TIMES[2], homeId: 1, awayId: 3, homeGoals: 0, awayGoals: 0, played: false, finalized: false },
    { id: 4, time: DEFAULT_MATCH_TIMES[3], homeId: 2, awayId: 4, homeGoals: 0, awayGoals: 0, played: false, finalized: false },
    { id: 5, time: DEFAULT_MATCH_TIMES[4], homeId: 1, awayId: 4, homeGoals: 0, awayGoals: 0, played: false, finalized: false },
    { id: 6, time: DEFAULT_MATCH_TIMES[5], homeId: 2, awayId: 3, homeGoals: 0, awayGoals: 0, played: false, finalized: false },
  ],
  final: {
    homeGoals: 0,
    awayGoals: 0,
    played: false,
    finalized: false,
    shootoutOpen: false,
    shootoutFinalized: false,
    homeShots: [],
    awayShots: [],
    homePens: 0,
    awayPens: 0,
  },
};

function getSameOriginWsUrl() {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}`;
}

function resolveAdminToken() {
  const params = new URLSearchParams(window.location.search);
  if (params.has("token")) {
    const urlToken = (params.get("token") || "").trim();
    if (urlToken) {
      try { sessionStorage.setItem(TOKEN_SESSION_KEY, urlToken); } catch {}
    } else {
      try { sessionStorage.removeItem(TOKEN_SESSION_KEY); } catch {}
    }
    return urlToken;
  }
  try {
    return sessionStorage.getItem(TOKEN_SESSION_KEY) || "";
  } catch {
    return "";
  }
}

function clearAdminToken() {
  WS_CONFIG.adminToken = "";
  try { sessionStorage.removeItem(TOKEN_SESSION_KEY); } catch {}
}

const WS_CONFIG = {
  enabled: true,
  url: getSameOriginWsUrl(),
  adminToken: resolveAdminToken(),
};

let wsSocket = null;
let wsReconnectTimer = null;
let suppressNextPush = false;
let onRemoteStateCallback = null;

function cloneData(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function loadTournamentState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return cloneData(DEFAULT_STATE);
    const parsed = JSON.parse(raw);

    const activeTarget = parsed.activeTarget
      ? parsed.activeTarget
      : { type: "match", id: parsed.activeMatchId ?? 1 };

    const mergedFinal = { ...cloneData(DEFAULT_STATE.final), ...(parsed.final || {}) };
    mergedFinal.homeShots = Array.isArray(mergedFinal.homeShots) ? mergedFinal.homeShots : [];
    mergedFinal.awayShots = Array.isArray(mergedFinal.awayShots) ? mergedFinal.awayShots : [];

    return {
      activeTarget,
      timerPhase: parsed.timerPhase || "match",
      timerRunning: Boolean(parsed.timerRunning),
      timerRemaining: typeof parsed.timerRemaining === "number" ? parsed.timerRemaining : 14 * 60,
      timerUpdatedAt: typeof parsed.timerUpdatedAt === "number" ? parsed.timerUpdatedAt : 0,
      teams: Array.isArray(parsed.teams) && parsed.teams.length ? parsed.teams : cloneData(DEFAULT_STATE.teams),
      matches: Array.isArray(parsed.matches) ? parsed.matches : cloneData(DEFAULT_STATE.matches),
      final: mergedFinal,
    };
  } catch {
    return cloneData(DEFAULT_STATE);
  }
}

function isAdminSyncEnabled() {
  return Boolean(WS_CONFIG.adminToken);
}

function pushTournamentState(nextState) {
  if (suppressNextPush || !WS_CONFIG.enabled) return;
  if (!isAdminSyncEnabled()) return;
  if (wsSocket && wsSocket.readyState === WebSocket.OPEN) {
    wsSocket.send(JSON.stringify({ type: "state_sync", state: nextState }));
  }
}

function saveTournamentState(state) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  pushTournamentState(state);
}

function clearTournamentStorage() {
  Object.keys(localStorage)
    .filter((key) => key.startsWith("torneo_futbol_"))
    .forEach((key) => localStorage.removeItem(key));
}

function buildRoundRobinMatches(teams) {
  const matches = [];
  let matchNumber = 1;

  for (let i = 0; i < teams.length; i++) {
    for (let j = i + 1; j < teams.length; j++) {
      matches.push({
        id: matchNumber,
        time: DEFAULT_MATCH_TIMES[matchNumber - 1] || `Partido ${matchNumber}`,
        homeId: teams[i].id,
        awayId: teams[j].id,
        homeGoals: 0,
        awayGoals: 0,
        played: false,
        finalized: false,
      });
      matchNumber++;
    }
  }

  return matches;
}

let authRejected = false;

function initRealtimeSync(onRemoteState, onAuthError) {
  onRemoteStateCallback = onRemoteState;
  if (!WS_CONFIG.enabled || typeof WebSocket === "undefined" || authRejected) return;

  const query = new URLSearchParams();
  if (isAdminSyncEnabled()) {
    query.set("role", "admin");
    query.set("token", WS_CONFIG.adminToken);
  }

  const endpoint = query.toString() ? `${WS_CONFIG.url}?${query.toString()}` : WS_CONFIG.url;
  wsSocket = new WebSocket(endpoint);
  window.wsSocket = wsSocket;

  wsSocket.addEventListener("open", () => {
    console.log(`[WS] conectado (${isAdminSyncEnabled() ? "ADMIN" : "ESPECTADOR"})`);
  });

  wsSocket.addEventListener("message", (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === "auth_error") {
      authRejected = true;
      clearAdminToken();
      if (typeof onAuthError === "function") onAuthError(msg.message);
      return;
    }

    if (msg.type === "error") {
      console.warn("[WS]", msg.message);
      return;
    }

    if ((msg.type === "init" || msg.type === "state_update") && msg.state) {
      suppressNextPush = true;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(msg.state));
      if (typeof onRemoteStateCallback === "function") {
        onRemoteStateCallback(msg.state);
      }
      suppressNextPush = false;
    }
  });

  wsSocket.addEventListener("close", () => {
    if (authRejected) return;
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = setTimeout(() => initRealtimeSync(onRemoteStateCallback, onAuthError), 2500);
  });
}