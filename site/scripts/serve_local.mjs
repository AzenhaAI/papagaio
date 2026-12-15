// A local stand for the built site: dist/ served the way azenha.ai serves it.
//
//   node scripts/serve_local.mjs [port] [--api=live|off] [--cache=<dir>]
//
// - /papagaio/...            the files of dist/
// - /papagaio/palavra/<w>/   put together from _words/shell.html and the
//                            shards, as the Pages Function does in production
//                            (azenha: functions/papagaio/palavra/[[path]].js)
// - /api/...                 with --api=live, passed to https://azenha.ai and
//                            every GET answer kept on disk (--cache), so a test
//                            run asks the real Worker for a word once, not on
//                            every reload. Default is off: 503, like offline.
//
// For looking at a build before it ships, and for test agents: they must not
// hammer the live D1, and with the cache they cannot.
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const args = process.argv.slice(2);
const port = Number(args.find((a) => /^\d+$/.test(a)) ?? 8136);
const api = (args.find((a) => a.startsWith('--api='))?.slice(6)) ?? 'off';
const cacheDir = args.find((a) => a.startsWith('--cache='))?.slice(8) ?? join(DIST, '..', '.astro', 'api-cache');
const ORIGIN = 'https://azenha.ai';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };

const canonical = (s) => s.normalize('NFC').toLowerCase()
  .replace(/\.\.\.|…/g, ' ').replace(/[?!¿¡.,;:"«»()\[\]/\\]+/g, ' ').replace(/['’`´]/g, '')
  .trim().replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
const shardOf = (slug, n) => { let h = 0; for (const ch of slug) h = (h * 31 + ch.codePointAt(0)) >>> 0; return h % n; };

let shell = null;
let shardCount = 0;
const shards = new Map();
let shellStamp = 0;
function wordPage(slug) {
  // A new build while the stand is running: forget the old shell and shards.
  const stamp = statSync(join(DIST, '_words', 'shell.html')).mtimeMs;
  if (stamp !== shellStamp) { shell = null; shards.clear(); shellStamp = stamp; }
  if (!shell) {
    const raw = readFileSync(join(DIST, '_words', 'shell.html'), 'utf8');
    const m = raw.match(/^<!--pg-shards:(\d+)(?::([0-9a-z]+))?-->/);
    if (!m) throw new Error('word shell has no pg-shards marker');
    shardCount = Number(m[1]);
    shell = raw.slice(m[0].length);
  }
  const n = shardOf(slug, shardCount);
  // Index line, then each word's JSON (pack_word_pages.mjs, encodeShard).
  if (!shards.has(n)) {
    const bytes = readFileSync(join(DIST, '_words', `${n}.json`));
    const nl = bytes.indexOf(10);
    shards.set(n, { index: JSON.parse(bytes.subarray(0, nl).toString('utf8')), words: bytes.subarray(nl + 1) });
  }
  const { index, words } = shards.get(n);
  const spot = Object.hasOwn(index, slug) ? index[slug] : null;
  const p = spot && JSON.parse(words.subarray(spot[0], spot[0] + spot[1]).toString('utf8'));
  return p ? shell.replace(/@@(title|desc|canon|ogt|ogd|ogu|ogi|twi|ld|main)@@/g, (_, k) => p[k] ?? '') : null;
}

async function proxy(req, res, url) {
  if (api !== 'live') {
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'offline', message: 'local stand: the API is off (start with --api=live)' }));
    return;
  }
  const key = createHash('sha1').update(req.method + ' ' + url.pathname + url.search).digest('hex');
  const file = join(cacheDir, key + '.json');
  if (req.method === 'GET' && existsSync(file)) {
    const kept = JSON.parse(readFileSync(file, 'utf8'));
    res.writeHead(kept.status, { 'content-type': kept.type, 'x-local-cache': 'hit' });
    res.end(Buffer.from(kept.body, 'base64'));
    return;
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const r = await fetch(ORIGIN + url.pathname + url.search, {
    method: req.method,
    headers: { 'content-type': req.headers['content-type'] ?? 'application/json', 'user-agent': 'papagaio-local-stand' },
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks),
  });
  const body = Buffer.from(await r.arrayBuffer());
  const type = r.headers.get('content-type') ?? 'application/octet-stream';
  if (req.method === 'GET' && r.ok) {
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(file, JSON.stringify({ url: url.pathname + url.search, status: r.status, type, body: body.toString('base64') }));
  }
  console.log(`api ${req.method} ${url.pathname}${url.search} -> ${r.status}`);
  res.writeHead(r.status, { 'content-type': type, 'x-local-cache': 'miss' });
  res.end(body);
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) return await proxy(req, res, url);
    if (url.pathname === '/') { res.writeHead(302, { location: '/papagaio/' }); return res.end(); }
    if (!url.pathname.startsWith('/papagaio')) { res.writeHead(404); return res.end('not found'); }
    let rel = decodeURIComponent(url.pathname.slice('/papagaio'.length)) || '/';
    const word = rel.match(/^\/palavra\/([^/]+)\/?$/);
    if (word) {
      const canon = canonical(word[1]);
      if (canon !== word[1].normalize('NFC') || !rel.endsWith('/')) {
        res.writeHead(301, { location: `/papagaio/palavra/${encodeURIComponent(canon)}/${url.search}` });
        return res.end();
      }
      const html = wordPage(canon);
      if (html) { res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-store' }); return res.end(html); }
    }
    let file = join(DIST, rel);
    if (existsSync(file) && statSync(file).isDirectory()) {
      if (!rel.endsWith('/')) { res.writeHead(301, { location: url.pathname + '/' + url.search }); return res.end(); }
      file = join(file, 'index.html');
    }
    if (!existsSync(file) && existsSync(file + '.html')) file += '.html';
    if (!file.startsWith(DIST) || !existsSync(file)) {
      res.writeHead(404, { 'content-type': TYPES['.html'] });
      return res.end(existsSync(join(DIST, '404.html')) ? readFileSync(join(DIST, '404.html')) : 'not found');
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(file));
  } catch (e) {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end(String(e?.stack ?? e));
  }
}).listen(port, '127.0.0.1', () => console.log(`PapaGaio local stand: http://localhost:${port}/papagaio/  (api: ${api})`));
