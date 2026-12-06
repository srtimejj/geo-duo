'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { randomInt } = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const ROUND_CHOICES = new Set([10, 20, 30, 50, 0]); // 0 = todos os países
const DEFAULT_ROUNDS = 20;
const ROUND_MS = Number(process.env.ROUND_MS) || 25000;
const COUNTDOWN_MS = Number(process.env.COUNTDOWN_MS) || 2000;
const BETWEEN_MS = Number(process.env.BETWEEN_MS) || 3500;
const BASE_POINTS = 100; // acerto no duelo
const SPEED_MAX = 50; // bônus de rapidez: decai linearmente durante a rodada
const STREAK_STEP = 25; // bônus por vitória seguida (a partir da 2ª)
const STREAK_CAP = 4;
const SOLO_BASE = [100, 50]; // pontos por tentativa no solo (2 tentativas)
const SOLO_SPEED_MS = 10000;
const CTX_CHOICES = [1.5, 2.5, 4, 7]; // quanto do entorno aparece no zoom inicial de cada rodada

const GEO_PATH = path.join(__dirname, 'countries.geojson');
const ALIASES_PATH = path.join(__dirname, 'aliases.json');
const GEO_BASE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/';
const GEO_URLS = process.env.GEO_URL
  ? [process.env.GEO_URL]
  : [GEO_BASE + 'ne_50m_admin_0_countries.geojson', GEO_BASE + 'ne_110m_admin_0_countries.geojson'];
const STATIC_FILES = new Set(['/index.html', '/style.css', '/client.js', '/globe.js']);

const EXCLUDED_NAMES = new Set(['Antarctica']);
const EXCLUDED_TYPES = new Set(['Dependency', 'Indeterminate', 'Lease']);
const MIN_DISPUTED_POP = 100000;

// Microestados e ilhas pequenas. Só entram (como ponto no mapa) se NENHUM dos nomes
// já existir no arquivo carregado. Coordenadas aproximadas, escritas de memória
// (margem de ~0,5 grau); NÃO vêm do Natural Earth. Formato: [nome, apelidos, lat, lon].
const MICRO_EXTRAS = [
  ['Mônaco', ['monaco'], 43.74, 7.42],
  ['Vaticano', ['cidade do vaticano', 'vatican', 'vatican city', 'santa se'], 41.90, 12.45],
  ['San Marino', ['sao marino'], 43.94, 12.46],
  ['Liechtenstein', [], 47.14, 9.55],
  ['Andorra', [], 42.55, 1.58],
  ['Malta', [], 35.94, 14.38],
  ['Singapura', ['singapore'], 1.35, 103.82],
  ['Maldivas', ['maldives'], 3.20, 73.22],
  ['Seicheles', ['seychelles'], -4.68, 55.49],
  ['Barbados', [], 13.19, -59.54],
  ['Granada', ['grenada'], 12.12, -61.68],
  ['São Vicente e Granadinas', ['saint vincent and the grenadines', 'st vincent and the grenadines', 'st vin and gren'], 13.25, -61.20],
  ['Santa Lúcia', ['saint lucia', 'st lucia'], 13.91, -60.98],
  ['Dominica', [], 15.41, -61.37],
  ['Antígua e Barbuda', ['antigua and barbuda', 'antigua and barb'], 17.06, -61.80],
  ['São Cristóvão e Nevis', ['saint kitts and nevis', 'st kitts and nevis', 'sao cristovao e neves', 'st kitts e nevis'], 17.36, -62.78],
  ['Tonga', [], -21.18, -175.20],
  ['Samoa', [], -13.76, -172.10],
  ['Tuvalu', [], -7.48, 178.68],
  ['Nauru', [], -0.52, 166.93],
  ['Palau', [], 7.50, 134.58],
  ['Ilhas Marshall', ['marshall islands', 'marshall is'], 7.13, 171.18],
  ['Micronésia', ['micronesia', 'federated states of micronesia', 'estados federados da micronesia'], 6.92, 158.16],
  ['Kiribati', [], 1.45, 173.00],
  ['Comores', ['comoros'], -11.65, 43.33],
  ['Maurício', ['mauritius'], -20.28, 57.55],
  ['São Tomé e Príncipe', ['sao tome and principe', 'sao tome e principe'], 0.25, 6.60],
  ['Bahrein', ['bahrain'], 26.07, 50.55],
  ['Cabo Verde', ['cape verde'], 15.95, -24.00],
];

function normalize(s) {
  return String(s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function geometryCenter(g) {
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  let best = null;
  let bestArea = -1;
  for (const poly of polys) {
    const ring = poly && poly[0];
    if (!ring || ring.length === 0) continue;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const pt of ring) {
      if (pt[0] < minX) minX = pt[0];
      if (pt[0] > maxX) maxX = pt[0];
      if (pt[1] < minY) minY = pt[1];
      if (pt[1] > maxY) maxY = pt[1];
    }
    const area = (maxX - minX) * (maxY - minY);
    if (area > bestArea) { bestArea = area; best = [(minX + maxX) / 2, (minY + maxY) / 2]; }
  }
  return best;
}

async function readGeoText() {
  if (fs.existsSync(GEO_PATH)) return fs.readFileSync(GEO_PATH, 'utf8');
  let lastErr = null;
  for (const url of GEO_URLS) {
    try {
      console.log('[mapa] baixando ' + url);
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      try { fs.writeFileSync(GEO_PATH, text); } catch (e) { console.warn('[mapa] não foi possível salvar o cache:', e.message); }
      return text;
    } catch (e) {
      lastErr = e;
      console.warn('[mapa] falhou: ' + e.message);
    }
  }
  throw new Error('Não foi possível baixar o mapa: ' + (lastErr && lastErr.message));
}

function loadCountries(geoText) {
  const gj = JSON.parse(geoText);
  if (!gj || !Array.isArray(gj.features)) throw new Error('countries.geojson não é um FeatureCollection.');
  const aliases = fs.existsSync(ALIASES_PATH) ? JSON.parse(fs.readFileSync(ALIASES_PATH, 'utf8')) : {};
  const includeDeps = process.env.INCLUDE_DEPENDENCIES === '1';

  const list = [];
  let withoutPt = 0;
  let skipped = 0;
  for (const f of gj.features) {
    const p = f.properties || {};
    const g = f.geometry;
    if (!g || (g.type !== 'Polygon' && g.type !== 'MultiPolygon')) continue;
    if (EXCLUDED_NAMES.has(p.ADMIN) || EXCLUDED_NAMES.has(p.NAME)) continue;
    if (!includeDeps && typeof p.TYPE === 'string') {
      const lowPopDisputed = p.TYPE === 'Disputed' && !(Number(p.POP_EST) >= MIN_DISPUTED_POP);
      if (EXCLUDED_TYPES.has(p.TYPE) || lowPopDisputed) { skipped++; continue; }
    }

    const display = p.NAME_PT || p.NAME || p.ADMIN;
    if (typeof display !== 'string' || !display) continue;
    if (!p.NAME_PT) withoutPt++;
    const center = geometryCenter(g);
    if (!center) continue;

    const names = new Set();
    for (const k of ['NAME_PT', 'NAME', 'NAME_EN', 'ADMIN', 'NAME_LONG', 'FORMAL_EN']) {
      if (typeof p[k] === 'string') names.add(normalize(p[k]));
    }
    for (const key of [display, p.NAME, p.ADMIN]) {
      const extra = key && aliases[key];
      if (Array.isArray(extra)) for (const a of extra) names.add(normalize(a));
    }
    names.delete('');
    if (names.size === 0) continue;

    list.push({ id: list.length, display, names, geometry: g, center, point: null });
  }

  const known = new Set();
  for (const c of list) for (const n of c.names) known.add(n);
  const added = [];
  for (const [display, aliasList, lat, lon] of MICRO_EXTRAS) {
    const names = new Set([display, ...aliasList, ...(aliases[display] || [])].map(normalize));
    names.delete('');
    if ([...names].some(n => known.has(n))) continue;
    list.push({ id: list.length, display, names, geometry: null, center: [lon, lat], point: [lon, lat] });
    for (const n of names) known.add(n);
    added.push(display);
  }

  if (list.length < 10) throw new Error('Países insuficientes no arquivo.');
  console.log(`[mapa] ${list.length} países carregados (${skipped} territórios ignorados, ${withoutPt} sem NAME_PT).`);
  console.log(`[mapa] microestados adicionados como ponto: ${added.length ? added.join(', ') : 'nenhum'}`);
  return list;
}

// ---------- mapa público (sem nomes) ----------
function simplifyRing(ring) {
  const out = [];
  let px = null, py = null;
  for (const pt of ring) {
    const x = Math.round(pt[0] * 100) / 100;
    const y = Math.round(pt[1] * 100) / 100;
    if (x === px && y === py) continue;
    out.push([x, y]);
    px = x; py = y;
  }
  return out;
}
function simplifyPolygon(poly) {
  const outer = simplifyRing(poly[0] || []);
  if (outer.length < 4) return null;
  const holes = poly.slice(1).map(simplifyRing).filter(r => r.length >= 4);
  return [outer, ...holes];
}
function buildPublicMap(list) {
  return list.map(c => {
    if (c.point) return { id: c.id, p: c.point };
    const polys = (c.geometry.type === 'Polygon' ? [c.geometry.coordinates] : c.geometry.coordinates)
      .map(simplifyPolygon)
      .filter(Boolean);
    if (polys.length === 0) return { id: c.id, p: c.center };
    return { id: c.id, s: polys };
  });
}

let countries = [];
let publicMapJson = '[]';
let publicMapGzip = null;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (pathname === '/api/map') {
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300', Vary: 'Accept-Encoding' };
    if (publicMapGzip && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      headers['Content-Encoding'] = 'gzip';
      res.writeHead(200, headers);
      res.end(publicMapGzip);
    } else {
      res.writeHead(200, headers);
      res.end(publicMapJson);
    }
    return;
  }
  const rel = pathname === '/' ? '/index.html' : pathname;
  if (!STATIC_FILES.has(rel)) {
    res.writeHead(404).end('Not found');
    return;
  }
  fs.readFile(path.join(__dirname, rel), (err, buf) => {
    if (err) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(rel)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
});

// ---------- salas ----------
const rooms = new Map();

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function broadcast(room, obj) {
  for (const p of room.players) send(p.ws, obj);
}
const scoresOf = room => room.players.map(p => ({ name: p.name, score: p.score, streak: p.streak, best: p.best }));

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += letters[randomInt(letters.length)];
    if (!rooms.has(c)) return c;
  }
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function createRoom(rounds) {
  const room = {
    code: makeCode(),
    rounds,
    players: [],
    state: 'lobby', // lobby | countdown | round | between | ended
    round: 0,
    order: [],
    seen: new Set(), // países já jogados nesta sala (revanche evita repetir)
    current: null,
    ctx: 2.5,
    timer: null,
    t0: 0,
    rematch: new Set(),
    dead: false,
  };
  rooms.set(room.code, room);
  return room;
}

function destroyRoom(room, leaver) {
  if (room.dead) return;
  room.dead = true;
  clearTimeout(room.timer);
  rooms.delete(room.code);
  for (const p of room.players) {
    p.ws.room = null;
    p.ws.player = null;
    if (p !== leaver) send(p.ws, { t: 'left' });
  }
}

function pickOrder(room) {
  const total = room.rounds === 0 ? countries.length : Math.min(room.rounds, countries.length);
  let pool = countries.map(c => c.id).filter(id => !room.seen.has(id));
  if (pool.length < total) {
    room.seen.clear();
    pool = countries.map(c => c.id);
  }
  const order = shuffle(pool).slice(0, total);
  for (const id of order) room.seen.add(id);
  return order;
}

function startGame(room) {
  room.state = 'countdown';
  room.round = 0;
  room.rematch.clear();
  for (const p of room.players) { p.score = 0; p.streak = 0; p.best = 0; }
  room.order = pickOrder(room);
  broadcast(room, { t: 'start', players: scoresOf(room), ms: COUNTDOWN_MS });
  room.timer = setTimeout(() => nextRound(room), COUNTDOWN_MS);
}

function nextRound(room) {
  if (room.dead) return;
  room.round++;
  room.current = countries[room.order[room.round - 1]];
  room.ctx = CTX_CHOICES[randomInt(CTX_CHOICES.length)];
  room.state = 'round';
  room.t0 = Date.now();
  broadcast(room, {
    t: 'round',
    n: room.round,
    total: room.order.length,
    id: room.current.id,
    ctx: room.ctx,
    ms: ROUND_MS,
    players: scoresOf(room),
  });
  room.timer = setTimeout(() => endRound(room, -1), ROUND_MS);
}

function endRound(room, winnerIdx) {
  if (room.dead || room.state !== 'round') return;
  clearTimeout(room.timer);
  room.state = 'between';
  let gain = 0;
  let ms = 0;
  room.players.forEach((p, i) => { if (i !== winnerIdx) p.streak = 0; });
  if (winnerIdx >= 0) {
    const w = room.players[winnerIdx];
    ms = Date.now() - room.t0;
    w.streak++;
    w.best = Math.max(w.best, w.streak);
    gain = BASE_POINTS + Math.round(SPEED_MAX * Math.max(0, 1 - ms / ROUND_MS)) + STREAK_STEP * Math.min(STREAK_CAP, w.streak - 1);
    w.score += gain;
  }
  broadcast(room, {
    t: 'result',
    winner: winnerIdx,
    answer: room.current.display,
    gain,
    ms,
    id: room.current.id,
    players: scoresOf(room),
  });
  if (room.round >= room.order.length) {
    room.timer = setTimeout(() => {
      if (room.dead) return;
      room.state = 'ended';
      broadcast(room, { t: 'end', players: scoresOf(room) });
    }, BETWEEN_MS);
  } else {
    room.timer = setTimeout(() => nextRound(room), BETWEEN_MS);
  }
}

function cleanName(n) {
  return String(n ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 16) || 'Jogador';
}

// ---------- modo solo (aprender todos os países) ----------
const soloMult = s => 1 + Math.min(3, Math.floor((s.streak - 1) / 3));
const soloStats = s => ({ score: s.score, streak: s.streak, mult: s.streak > 0 ? soloMult(s) : 1, done: s.done.size, total: s.total });

function soloNext(ws) {
  const s = ws.solo;
  if (!s.queue.length) {
    const hard = [...s.misses].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, n]) => ({ name: countries[id].display, n }));
    send(ws, { t: 'solo-end', score: s.score, best: s.best, accuracy: s.asked ? Math.round(100 * s.firstTry / s.asked) : 0, secs: Math.round((Date.now() - s.started) / 1000), total: s.total, hard });
    ws.solo = null;
    return;
  }
  s.cur = countries[s.queue.shift()];
  s.kind = s.mode === 'mix' ? (randomInt(2) ? 'find' : 'name') : s.mode;
  s.attempts = 0;
  s.t0 = Date.now();
  const q = { t: 'solo-q', kind: s.kind, ...soloStats(s) };
  if (s.kind === 'find') q.name = s.cur.display;
  else { q.id = s.cur.id; q.ctx = CTX_CHOICES[randomInt(CTX_CHOICES.length)]; }
  send(ws, q);
}

// ok=true: acertou; ok=false: errou de vez (pulou ou esgotou as tentativas) e o país volta à fila
function soloResolve(ws, ok, tapped) {
  const s = ws.solo;
  const c = s.cur;
  s.asked++;
  let gain = 0;
  if (ok) {
    s.streak++;
    s.best = Math.max(s.best, s.streak);
    const fast = s.attempts === 1 ? Math.round(SPEED_MAX * Math.max(0, 1 - (Date.now() - s.t0) / SOLO_SPEED_MS)) : 0;
    gain = (SOLO_BASE[s.attempts - 1] + fast) * soloMult(s);
    s.score += gain;
    s.done.add(c.id);
    if (s.attempts === 1) s.firstTry++;
  } else {
    s.streak = 0;
    s.misses.set(c.id, (s.misses.get(c.id) || 0) + 1);
    s.queue.splice(Math.min(s.queue.length, 3 + randomInt(4)), 0, c.id);
  }
  s.cur = null;
  send(ws, { t: 'solo-res', ok, reveal: !ok, answer: c.display, id: c.id, tapped, gain, attempts: s.attempts, ...soloStats(s) });
}

function soloAnswer(ws, m) {
  const s = ws.solo;
  if (!s || !s.cur) return;
  let ok;
  let tapped = null;
  if (s.kind === 'find') {
    const id = Number(m.id);
    if (!Number.isInteger(id) || !countries[id]) return;
    ok = id === s.cur.id;
    if (!ok) tapped = countries[id].display;
  } else {
    if (typeof m.text !== 'string' || m.text.length > 60) return;
    ok = s.cur.names.has(normalize(m.text));
  }
  s.attempts++;
  if (ok) return soloResolve(ws, true, null);
  if (s.attempts >= SOLO_BASE.length) return soloResolve(ws, false, tapped);
  s.streak = 0;
  const d = s.cur.display;
  send(ws, { t: 'solo-res', ok: false, reveal: false, tapped, hint: s.kind === 'name' ? `Começa com ${d[0]} e tem ${d.length} letras.` : null, ...soloStats(s) });
}

function handle(ws, m) {
  switch (m.t) {
    case 'create': {
      if (ws.room || ws.solo) return;
      const asked = Number(m.rounds);
      const room = createRoom(ROUND_CHOICES.has(asked) ? asked : DEFAULT_ROUNDS);
      const p = { ws, name: cleanName(m.name), score: 0, streak: 0, best: 0 };
      room.players.push(p);
      ws.room = room;
      ws.player = p;
      send(ws, { t: 'joined', code: room.code, you: 0, rounds: room.rounds, players: scoresOf(room) });
      break;
    }
    case 'join': {
      if (ws.room || ws.solo) return;
      const room = rooms.get(String(m.code ?? '').trim().toUpperCase());
      if (!room || room.state !== 'lobby' || room.players.length >= 2) {
        send(ws, { t: 'error', msg: 'Sala não encontrada ou já cheia.' });
        return;
      }
      const p = { ws, name: cleanName(m.name), score: 0, streak: 0, best: 0 };
      room.players.push(p);
      ws.room = room;
      ws.player = p;
      send(ws, { t: 'joined', code: room.code, you: 1, rounds: room.rounds, players: scoresOf(room) });
      broadcast(room, { t: 'players', players: scoresOf(room) });
      startGame(room);
      break;
    }
    case 'guess': {
      const room = ws.room;
      if (!room || room.state !== 'round' || typeof m.text !== 'string' || m.text.length > 60) return;
      const idx = room.players.indexOf(ws.player);
      if (idx < 0) return;
      if (room.current.names.has(normalize(m.text))) endRound(room, idx);
      else {
        send(ws, { t: 'wrong' });
        const now = Date.now();
        if (now - (ws.player.lastWrong || 0) > 800) {
          ws.player.lastWrong = now;
          for (const q of room.players) if (q !== ws.player) send(q.ws, { t: 'opp-wrong' });
        }
      }
      break;
    }
    case 'solo': {
      if (ws.room || ws.solo) return;
      const mode = ['find', 'name', 'mix'].includes(m.mode) ? m.mode : 'mix';
      ws.solo = { mode, queue: shuffle(countries.map(c => c.id)), total: countries.length, done: new Set(), misses: new Map(),
        cur: null, kind: 'name', attempts: 0, t0: 0, score: 0, streak: 0, best: 0, asked: 0, firstTry: 0, started: Date.now() };
      soloNext(ws);
      break;
    }
    case 'solo-ans': soloAnswer(ws, m); break;
    case 'solo-skip': if (ws.solo && ws.solo.cur) soloResolve(ws, false, null); break;
    case 'solo-next': if (ws.solo && !ws.solo.cur) soloNext(ws); break;
    case 'solo-quit': ws.solo = null; break;
    case 'rematch': {
      const room = ws.room;
      if (!room || room.state !== 'ended' || room.players.length !== 2) return;
      room.rematch.add(room.players.indexOf(ws.player));
      broadcast(room, { t: 'rematch', count: room.rematch.size });
      if (room.rematch.size === 2) startGame(room);
      break;
    }
  }
}

const wss = new WebSocketServer({ server, maxPayload: 1024 });
wss.on('connection', ws => {
  ws.isAlive = true;
  ws.room = null;
  ws.player = null;
  ws.solo = null;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', () => {});
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let m;
    try { m = JSON.parse(data.toString()); } catch { return; }
    if (m && typeof m === 'object') handle(ws, m);
  });
  ws.on('close', () => {
    if (ws.room) destroyRoom(ws.room, ws.player);
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

readGeoText()
  .then(text => {
    countries = loadCountries(text);
    publicMapJson = JSON.stringify(buildPublicMap(countries));
    publicMapGzip = zlib.gzipSync(Buffer.from(publicMapJson));
    console.log(`[mapa] payload: ${(publicMapJson.length / 1024).toFixed(0)} KB (${(publicMapGzip.length / 1024).toFixed(0)} KB gzip)`);
    if (process.argv.includes('--list')) {
      for (const c of countries) console.log(c.display);
      process.exit(0);
    }
    server.listen(PORT, () => console.log(`http://localhost:${PORT}`));
  })
  .catch(err => { console.error(err); process.exit(1); });
