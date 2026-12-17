// HTTPS front door for the app's web test build: serves the exported web
// bundle and passes /api and /ws through to the e2e API server. The app
// always talks https/wss, so the test needs TLS (a throwaway self-signed
// certificate; the browser is told to ignore it).
// Usage: node e2e/web-proxy.mjs <web-export-dir> [port=8443] [apiPort=8099]
import https from "node:https";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import os from "node:os";

const [webDir, portArg, apiArg] = process.argv.slice(2);
const PORT = Number(portArg ?? 8443);
const API = Number(apiArg ?? 8099);

const certDir = fs.mkdtempSync(path.join(os.tmpdir(), "mage-cert-"));
execFileSync("openssl", [
  "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
  "-subj", "/CN=localhost",
  "-keyout", path.join(certDir, "key.pem"),
  "-out", path.join(certDir, "cert.pem"),
], { stdio: "ignore" });

const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".png": "image/png", ".ico": "image/x-icon", ".ttf": "font/ttf", ".wav": "audio/wav", ".json": "application/json", ".svg": "image/svg+xml", ".jpg": "image/jpeg" };

const server = https.createServer(
  { key: fs.readFileSync(path.join(certDir, "key.pem")), cert: fs.readFileSync(path.join(certDir, "cert.pem")) },
  (req, res) => {
    if (req.url.startsWith("/api")) {
      const up = http.request({ host: "127.0.0.1", port: API, path: req.url, method: req.method, headers: req.headers }, (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      });
      up.on("error", () => { res.writeHead(502); res.end(); });
      req.pipe(up);
      return;
    }
    const clean = decodeURIComponent(req.url.split("?")[0]);
    let file = path.join(webDir, clean);
    if (!file.startsWith(path.resolve(webDir)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(webDir, "index.html"); // single-page app routes
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  },
);

// WebSocket upgrades: raw TCP pass-through to the API server.
server.on("upgrade", (req, socket, head) => {
  const up = net.connect(API, "127.0.0.1", () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    up.write(lines.join("\r\n") + "\r\n\r\n");
    if (head?.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  up.on("error", () => socket.destroy());
  socket.on("error", () => up.destroy());
});

server.listen(PORT, () => console.log(`web proxy on https://localhost:${PORT} -> api :${API}`));
