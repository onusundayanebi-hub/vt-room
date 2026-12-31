// Web server for Render (and any other Node host). It serves the app from /public and runs the same API handlers
// the page already calls, at /.netlify/functions/<name> (kept so the page needs no changes) and at /api/<name>.
// No dependencies: Node 20 or newer is all it needs.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = resolve(ROOT, 'public');
const PORT = Number(process.env.PORT) || 10000;
const MAX_BODY = 2 * 1024 * 1024;

const API = new Set(['lk', 'config', 'billing', 'paystack-webhook']);
const handlers = new Map();
async function handler(name) {
  if (!handlers.has(name)) handlers.set(name, import(pathToFileURL(join(ROOT, 'functions', name + '.mjs')).href).then((m) => m.default));
  return handlers.get(name);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
};
const SECURITY = {
  'permissions-policy': 'camera=(self), microphone=(self), display-capture=(self), speaker-selection=(self)',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'SAMEORIGIN',
};

function readBody(req) {
  return new Promise((ok, no) => {
    const parts = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { no(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); } else parts.push(c); });
    req.on('end', () => ok(Buffer.concat(parts)));
    req.on('error', no);
  });
}

async function runApi(name, req, res, origin) {
  const method = req.method || 'GET';
  const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
  const webReq = new Request(origin + req.url, { method, headers, body });
  const out = await (await handler(name))(webReq);
  res.statusCode = out.status;
  out.headers.forEach((v, k) => res.setHeader(k, v));
  res.setHeader('cache-control', 'no-store');
  res.end(Buffer.from(await out.arrayBuffer()));
}

async function serveFile(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = resolve(PUBLIC, '.' + normalize('/' + rel));
  if (file !== PUBLIC && !file.startsWith(PUBLIC + sep)) return false;
  let st;
  try { st = await stat(file); } catch { return false; }
  if (!st.isFile()) return false;
  const ext = extname(file).toLowerCase();
  res.statusCode = 200;
  res.setHeader('content-type', TYPES[ext] || 'application/octet-stream');
  res.setHeader('cache-control', ext === '.html' || file.endsWith('sw.js') || ext === '.webmanifest' ? 'no-cache' : 'public, max-age=86400');
  if (req.method === 'HEAD') { res.end(); return true; }
  res.end(await readFile(file));
  return true;
}

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  if (proto === 'https') res.setHeader('strict-transport-security', 'max-age=31536000');
  const origin = `${proto}://${req.headers.host || 'localhost'}`;
  try {
    const { pathname } = new URL(req.url || '/', origin);
    if (pathname === '/healthz') { res.setHeader('content-type', 'text/plain'); return res.end('ok'); }
    const m = pathname.match(/^\/(?:\.netlify\/functions|api)\/([a-z-]+)\/?$/);
    if (m) {
      if (!API.has(m[1])) { res.statusCode = 404; return res.end('Not found'); }
      return await runApi(m[1], req, res, origin);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; return res.end('Method not allowed'); }
    if (await serveFile(req, res, pathname)) return;
    // Anything that looks like a file but is not one is a plain 404. Other addresses open the app (class links use #fragments).
    if (extname(pathname) || /\/\.[^/]*$/.test(pathname)) { res.statusCode = 404; res.setHeader('content-type', 'text/plain'); return res.end('Not found'); }
    res.statusCode = 200; res.setHeader('content-type', TYPES['.html']); res.setHeader('cache-control', 'no-cache');
    res.end(await readFile(join(PUBLIC, 'index.html')));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) { res.statusCode = e.status || 500; res.setHeader('content-type', 'application/json'); }
    res.end(JSON.stringify({ error: e.status === 413 ? 'That request is too large.' : 'Something went wrong on the server.' }));
  }
});

// Hourly safety net: close free classes that are past their time limit (the same job Netlify ran on a schedule).
const enforce = async () => { try { await (await handler('enforce'))(); } catch (e) { console.error('enforce failed', e); } };
handlers.set('enforce', import(pathToFileURL(join(ROOT, 'functions', 'enforce.mjs')).href).then((m) => m.default));
setTimeout(enforce, 60_000).unref();
setInterval(enforce, 3_600_000).unref();

server.listen(PORT, '0.0.0.0', () => console.log(`Class app listening on port ${PORT}`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { console.log(sig + ': shutting down'); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 8000).unref(); });
