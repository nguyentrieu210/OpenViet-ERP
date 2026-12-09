#!/usr/bin/env node
/**
 * Lightweight zero-dependency SPA static server + /api reverse proxy (incl. SSE) for local Windows preview.
 * Usage: node scripts/serve-web-local.mjs [web_dist_dir] [port] [api_origin]
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const WEB_DIR = path.resolve(process.argv[2] || '.local-runtime/web');
const PORT = Number(process.argv[3] || 4173);
const API_URL = new URL(process.argv[4] || 'http://127.0.0.1:8080');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (urlPath.startsWith('/api/')) {
    const proxyReq = http.request(
      {
        hostname: API_URL.hostname,
        port: API_URL.port || 80,
        path: req.url,
        method: req.method,
        headers: { ...req.headers, host: API_URL.host },
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res, { end: true });
      }
    );
    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
      }
      res.end(JSON.stringify({ error: 'bad_gateway', message: err.message }));
    });
    req.pipe(proxyReq, { end: true });
    return;
  }

  let filePath = path.join(WEB_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!filePath.startsWith(WEB_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(WEB_DIR, 'index.html');
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`OpenViet-ERP Web UI listening on http://127.0.0.1:${PORT} (proxying /api -> ${API_URL.origin})`);
});
