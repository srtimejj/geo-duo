'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const ROUNDS = 10;
const ROUND_MS = 25000;
const COUNTDOWN_MS = 2000;
const BETWEEN_MS = 3500;
const POINTS = 10;

const GEO_PATH = path.join(__dirname, 'countries.geojson');
const ALIASES_PATH = path.join(__dirname, 'aliases.json');
const GEO_URL = process.env.GEO_URL ||
  'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson';
const STATIC_FILES = new Set(['/index.html', '/style.css', '/client.js']);
const EXCLUDED = new Set(['Antarctica']);

function normalize(s) {
  return String(s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function readGeoText() {
  if (fs.existsSync(GEO_PATH)) return fs.readFileSync(GEO_PATH, 'utf8');
  console.log('[mapa] countries.geojson não encontrado, baixando de ' + GEO_URL);
  const res = await fetch(GEO_URL);
  if (!res.ok) throw new Error('Falha ao baixar o mapa: HTTP ' + res.status);
  const text = await res.text();
  try { fs.writeFileSync(GEO_PATH, text); } catch (e) { console.warn('[mapa] não foi possível salvar o cache:', e.message); }
  return text;
}

function loadCountries(geoText) {
  const gj = JSON.parse(geoText);
  if (!gj || !Array.isArray(gj.features)) {
    throw new Error('countries.geojson não é um FeatureCollection.');
  }
  const aliases = fs.existsSync(ALIASES_PATH)
    ? JSON.parse(fs.readFileSync(ALIASES_PATH, 'utf8'))
    : {};

  const countries = [];
  let withoutPt = 0;
  for (const f of gj.features) {
    const p = f.properties || {};
    const g = f.geometry;
    if (!g || (g.type !== 'Polygon' && g.type !== 'MultiPolygon')) continue;
    if (EXCLUDED.has(p.ADMIN) || EXCLUDED.has(p.NAME)) continue;

    const display = p.NAME_PT || p.NAME || p.ADMIN;
    if (typeof display !== 'string' || !display) continue;
    if (!p.NAME_PT) withoutPt++;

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

    countries.push({ id: countries.length, display, names, geometry: g });
  }
  if (countries.length < ROUNDS) throw new Error('Países insuficientes no arquivo.');
  console.log(`[mapa] ${countries.length} países carregados, ${withoutPt} sem NAME_PT (usam nome em inglês).`);
  return countries;
}

let countries = [];
let publicMapJson = '[]';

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
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=3600',
    });
    res.end(publicMapJson);
    return;
  }
  const rel = pathname === '/' ? '/index.html' : pathname;
  if (!STATIC_FILES.has(rel)) {
    res.writeHead(404).end('Not found');
    return;
  }
  const file = path.join(__dirname, rel);
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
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
const scoresOf = room => room.players.map(p => ({ name: p.name, score: p.score }));

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += letters[Math.floor(Math.random() * letters.length)];
    if (!rooms.has(c)) return c;
  }
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function createRoom() {
  const room = {
    code: makeCode(),
    players: [],
    state: 'lobby', // lobby | countdown | round | between | ended
    round: 0,
    order: [],
    current: null,
    timer: null,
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

function startGame(room) {
  room.state = 'countdown';
  room.round = 0;
  room.rematch.clear();
  for (const p of room.players) p.score = 0;
  room.order = shuffle(countries.map(c => c.id)).slice(0, ROUNDS);
  broadcast(room, { t: 'start', players: scoresOf(room), ms: COUNTDOWN_MS });
  room.timer = setTimeout(() => nextRound(room), COUNTDOWN_MS);
}

function nextRound(room) {
  if (room.dead) return;
  room.round++;
  room.current = countries[room.order[room.round - 1]];
  room.state = 'round';
  broadcast(room, {
    t: 'round',
    n: room.round,
    total: room.order.length,
    id: room.current.id,
    ms: ROUND_MS,
    players: scoresOf(room),
  });
  room.timer = setTimeout(() => endRound(room, -1), ROUND_MS);
}

function endRound(room, winnerIdx) {
  if (room.dead || room.state !== 'round') return;
  clearTimeout(room.timer);
  room.state = 'between';
  if (winnerIdx >= 0) room.players[winnerIdx].score += POINTS;
  broadcast(room, {
    t: 'result',
    winner: winnerIdx,
    answer: room.current.display,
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

function handle(ws, m) {
  switch (m.t) {
    case 'create': {
      if (ws.room) return;
      const room = createRoom();
      const p = { ws, name: cleanName(m.name), score: 0 };
      room.players.push(p);
      ws.room = room;
      ws.player = p;
      send(ws, { t: 'joined', code: room.code, you: 0, players: scoresOf(room) });
      break;
    }
    case 'join': {
      if (ws.room) return;
      const room = rooms.get(String(m.code ?? '').trim().toUpperCase());
      if (!room || room.state !== 'lobby' || room.players.length >= 2) {
        send(ws, { t: 'error', msg: 'Sala não encontrada ou já cheia.' });
        return;
      }
      const p = { ws, name: cleanName(m.name), score: 0 };
      room.players.push(p);
      ws.room = room;
      ws.player = p;
      send(ws, { t: 'joined', code: room.code, you: 1, players: scoresOf(room) });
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
      else send(ws, { t: 'wrong' });
      break;
    }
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
    publicMapJson = JSON.stringify(countries.map(c => ({ id: c.id, g: c.geometry })));
    if (process.argv.includes('--list')) {
      for (const c of countries) console.log(c.display);
      process.exit(0);
    }
    server.listen(PORT, () => console.log(`http://localhost:${PORT}`));
  })
  .catch(err => { console.error(err); process.exit(1); });
