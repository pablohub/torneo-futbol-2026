const fs = require("fs");
const path = require("path");
const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 3001;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "cambia-este-token";
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.join(__dirname, "data");
const STATE_FILE = path.join(DATA_DIR, "state.json");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

fs.mkdirSync(DATA_DIR, { recursive: true });

let latestState = null;
if (fs.existsSync(STATE_FILE)) {
  try {
    latestState = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch {
    latestState = null;
  }
}

function persistState(nextState) {
  latestState = nextState;
  fs.writeFile(STATE_FILE, JSON.stringify(nextState, null, 2), (err) => {
    if (err) console.error("Error guardando state.json:", err.message);
  });
}

function serveStaticFile(req, res) {
  const reqUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  let pathname = decodeURIComponent(reqUrl.pathname);
  if (pathname === "/") pathname = "/index.html";

  const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, safePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Acceso denegado");
    return;
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("No encontrado");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, clients: wss.clients.size, hasState: Boolean(latestState) }));
    return;
  }
  serveStaticFile(req, res);
});

const wss = new WebSocketServer({ server });

function broadcast(payload, sender = null) {
  const raw = JSON.stringify(payload);
  wss.clients.forEach((client) => {
    if (client.readyState === 1 && client !== sender) {
      client.send(raw);
    }
  });
}

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const token = url.searchParams.get("token");
  const hasTokenParam = Boolean(token);
  ws.isAdmin = hasTokenParam && token === ADMIN_TOKEN;

  console.log(`[WS] conectado hasToken=${hasTokenParam} isAdmin=${ws.isAdmin}`);

  // Si mandó un token pero es incorrecto
  if (hasTokenParam && !ws.isAdmin) {
    ws.send(JSON.stringify({ type: "auth_error", message: "Token de administrador inválido." }));
    ws.close();
    return;
  }

  ws.send(JSON.stringify({ type: "init", state: latestState }));

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === "state_sync" && msg.state) {
      if (!ws.isAdmin) {
        ws.send(JSON.stringify({ type: "error", message: "Solo lectura: sin permiso de edición." }));
        return;
      }
      persistState(msg.state);
      broadcast({ type: "state_update", state: latestState }, ws);
    }
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Torneo corriendo en http://0.0.0.0:${PORT}`);
});