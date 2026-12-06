'use strict';
const $ = id => document.getElementById(id);
const VIEWS = ['menu', 'lobby', 'game'];
const SVGNS = 'http://www.w3.org/2000/svg';
const MIN_W = 1.5;
const MAX_W = 360;
const SMALL_SPAN = 8; // países menores que isso (em graus) ganham o anel pulsante

const svg = $('map');
let ws = null;
let me = 0;
let players = [];
const elById = new Map();
const bboxById = new Map();
const dots = [];
let mapLayer = null;
let marker = null;
let currentTarget = null;
let lastFit = null;
let timerRaf = 0;

function show(v) { for (const x of VIEWS) $('view-' + x).hidden = x !== v; }
function setBanner(text, cls = '') { const b = $('banner'); b.textContent = text; b.className = cls; }

function renderScores() {
  const box = $('scores');
  box.replaceChildren();
  players.forEach((p, i) => {
    const d = document.createElement('div');
    d.textContent = `${p.name}${i === me ? ' (você)' : ''}: ${p.score}`;
    if (i === me) d.className = 'me';
    box.appendChild(d);
  });
}

// ---------- câmera do mapa (x, y = canto superior esquerdo; w = largura, em graus; y = -latitude) ----------
const view = { x: -180, y: -90, w: MAX_W };

function aspect() {
  const r = svg.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? r.height / r.width : 0.55;
}

function clampView() {
  view.w = Math.min(MAX_W, Math.max(MIN_W, view.w));
  const h = view.w * aspect();
  const cx = Math.max(-180, Math.min(180, view.x + view.w / 2));
  const cy = Math.max(-90, Math.min(90, view.y + h / 2));
  view.x = cx - view.w / 2;
  view.y = cy - h / 2;
}

function applyView() {
  clampView();
  const h = view.w * aspect();
  svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${h}`);
  const dotR = view.w * 0.006;
  for (const d of dots) d.setAttribute('r', dotR);
  if (marker) marker.setAttribute('r', view.w * 0.035);
}

function showWorld() {
  view.w = MAX_W;
  view.x = -180;
  view.y = -(MAX_W * aspect()) / 2;
  applyView();
}

function fitBox(b, ctx) {
  const ar = aspect();
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  let W = Math.max(w * ctx, 12 * ctx);
  const H = Math.max(h * ctx, 12 * ctx * ar);
  W = Math.max(W, H / ar);
  view.w = W;
  view.x = (b.minX + b.maxX) / 2 - W / 2;
  view.y = -(b.minY + b.maxY) / 2 - (W * ar) / 2;
  applyView();
}

function fitTarget() {
  if (!lastFit) return;
  if (lastFit.b.maxX - lastFit.b.minX > 180) showWorld();
  else fitBox(lastFit.b, lastFit.ctx);
}

function zoomAt(clientX, clientY, factor) {
  const r = svg.getBoundingClientRect();
  if (r.width <= 0) return;
  const u = view.w / r.width;
  const ax = view.x + (clientX - r.left) * u;
  const ay = view.y + (clientY - r.top) * u;
  const newW = Math.min(MAX_W, Math.max(MIN_W, view.w / factor));
  const u2 = newW / r.width;
  view.x = ax - (clientX - r.left) * u2;
  view.y = ay - (clientY - r.top) * u2;
  view.w = newW;
  applyView();
}

function zoomCenter(factor) {
  const r = svg.getBoundingClientRect();
  zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor);
}

// arrastar (1 dedo / mouse) e pinça (2 dedos)
const pointers = new Map();
let lastDist = 0;
svg.addEventListener('pointerdown', e => {
  svg.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  lastDist = 0;
});
svg.addEventListener('pointermove', e => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  if (pointers.size === 1) {
    const r = svg.getBoundingClientRect();
    const u = view.w / r.width;
    view.x -= (e.clientX - p.x) * u;
    view.y -= (e.clientY - p.y) * u;
    applyView();
  }
  p.x = e.clientX;
  p.y = e.clientY;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    if (lastDist > 0 && dist > 0) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, dist / lastDist);
    lastDist = dist;
  }
});
function endPointer(e) { pointers.delete(e.pointerId); lastDist = 0; }
svg.addEventListener('pointerup', endPointer);
svg.addEventListener('pointercancel', endPointer);
svg.addEventListener('wheel', e => {
  e.preventDefault();
  zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.2 : 1 / 1.2);
}, { passive: false });
window.addEventListener('resize', () => { if (!$('view-game').hidden) applyView(); });

$('z-in').onclick = () => zoomCenter(1.6);
$('z-out').onclick = () => zoomCenter(1 / 1.6);
$('z-fit').onclick = fitTarget;
$('z-world').onclick = showWorld;

// ---------- mapa ----------
function ringsToPath(polys) {
  let d = '';
  for (const poly of polys) {
    for (const ring of poly) {
      ring.forEach(([lon, lat], i) => { d += (i ? 'L' : 'M') + lon + ' ' + (-lat); });
      d += 'Z';
    }
  }
  return d;
}

function computeBBox(polys) {
  // usa só o maior polígono (por área da caixa) para ignorar ilhas distantes
  let best = null;
  let bestArea = -1;
  for (const poly of polys) {
    let minX = 181, maxX = -181, minY = 91, maxY = -91;
    for (const [lon, lat] of poly[0]) {
      if (lon < minX) minX = lon;
      if (lon > maxX) maxX = lon;
      if (lat < minY) minY = lat;
      if (lat > maxY) maxY = lat;
    }
    const area = (maxX - minX) * (maxY - minY);
    if (area > bestArea) { bestArea = area; best = { minX, maxX, minY, maxY }; }
  }
  return best;
}

async function loadMap() {
  const res = await fetch('/api/map?v=2');
  if (!res.ok) throw new Error('mapa indisponível');
  const list = await res.json();
  mapLayer = document.createElementNS(SVGNS, 'g');
  svg.appendChild(mapLayer);
  for (const item of list) {
    let el, box;
    if (item.s) {
      el = document.createElementNS(SVGNS, 'path');
      el.setAttribute('d', ringsToPath(item.s));
      box = computeBBox(item.s);
    } else if (item.p) {
      el = document.createElementNS(SVGNS, 'circle');
      el.classList.add('dot');
      el.setAttribute('cx', item.p[0]);
      el.setAttribute('cy', -item.p[1]);
      dots.push(el);
      box = { minX: item.p[0], maxX: item.p[0], minY: item.p[1], maxY: item.p[1] };
    }
    if (!el || !box) continue;
    mapLayer.appendChild(el);
    elById.set(item.id, el);
    bboxById.set(item.id, box);
  }
  marker = document.createElementNS(SVGNS, 'circle');
  marker.setAttribute('id', 'marker');
  marker.style.display = 'none';
  svg.appendChild(marker);
  showWorld();
}

function focusCountry(id, ctx) {
  if (currentTarget) currentTarget.classList.remove('target');
  const el = elById.get(id);
  const b = bboxById.get(id);
  if (!el || !b) return;
  el.classList.add('target');
  mapLayer.appendChild(el);
  currentTarget = el;
  if (Math.max(b.maxX - b.minX, b.maxY - b.minY) < SMALL_SPAN) {
    marker.setAttribute('cx', (b.minX + b.maxX) / 2);
    marker.setAttribute('cy', -(b.minY + b.maxY) / 2);
    marker.style.display = '';
  } else {
    marker.style.display = 'none';
  }
  lastFit = { b, ctx: ctx || 2.5 };
  fitTarget();
}

// ---------- tempo ----------
function startTimer(ms) {
  cancelAnimationFrame(timerRaf);
  const t0 = performance.now();
  const fill = $('bar-fill');
  const tick = () => {
    const left = Math.max(0, 1 - (performance.now() - t0) / ms);
    fill.style.width = (left * 100) + '%';
    if (left > 0) timerRaf = requestAnimationFrame(tick);
  };
  tick();
}
function stopTimer() { cancelAnimationFrame(timerRaf); }

function setInputEnabled(on) {
  $('guess').disabled = !on;
  $('btn-guess').disabled = !on;
  if (on) { $('guess').value = ''; $('guess').focus(); }
}

// ---------- rede ----------
function connect(onOpen) {
  if (ws) { ws.onclose = null; ws.close(); }
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  ws.onopen = onOpen;
  ws.onmessage = ev => { let m; try { m = JSON.parse(ev.data); } catch { return; } onMessage(m); };
  ws.onclose = () => {
    stopTimer();
    $('menu-msg').textContent = 'Conexão encerrada.';
    show('menu');
  };
}
function sendMsg(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }

function onMessage(m) {
  switch (m.t) {
    case 'joined':
      me = m.you;
      players = m.players;
      $('room-code').textContent = m.code;
      $('lobby-rounds').textContent = m.rounds === 0 ? 'Partida com todos os países.' : `Partida de ${m.rounds} rodadas.`;
      show(players.length < 2 ? 'lobby' : 'game');
      break;
    case 'players':
      players = m.players;
      renderScores();
      break;
    case 'start':
      players = m.players;
      renderScores();
      show('game');
      applyView();
      $('btn-rematch').hidden = true;
      $('btn-rematch').disabled = false;
      $('round-info').textContent = 'Prepare-se...';
      setBanner('');
      setInputEnabled(false);
      break;
    case 'round':
      players = m.players;
      renderScores();
      $('round-info').textContent = `Rodada ${m.n}/${m.total}`;
      setBanner('');
      focusCountry(m.id, m.ctx);
      startTimer(m.ms);
      setInputEnabled(true);
      break;
    case 'wrong': {
      const g = $('guess');
      g.classList.add('flash');
      setTimeout(() => g.classList.remove('flash'), 300);
      g.select();
      break;
    }
    case 'result':
      stopTimer();
      setInputEnabled(false);
      players = m.players;
      renderScores();
      if (m.winner === me) setBanner(`Você acertou: ${m.answer}`, 'ok');
      else if (m.winner < 0) setBanner(`Tempo esgotado. Era: ${m.answer}`, 'bad');
      else setBanner(`${players[m.winner].name} acertou: ${m.answer}`, 'bad');
      break;
    case 'end': {
      players = m.players;
      renderScores();
      const [a, b] = players;
      const mine = players[me].score;
      const theirs = players[1 - me].score;
      setBanner(mine > theirs ? 'Você venceu!' : mine < theirs ? 'Você perdeu.' : 'Empate!', mine >= theirs ? 'ok' : 'bad');
      $('round-info').textContent = `Fim de jogo (${a.score} x ${b.score})`;
      $('btn-rematch').hidden = false;
      break;
    }
    case 'rematch':
      if (m.count === 1) setBanner('Aguardando o outro jogador aceitar a revanche...');
      break;
    case 'left':
      stopTimer();
      $('menu-msg').textContent = 'O outro jogador saiu da sala.';
      if (ws) { ws.onclose = null; ws.close(); }
      show('menu');
      break;
    case 'error':
      $('menu-msg').textContent = m.msg;
      break;
  }
}

// ---------- UI ----------
function playerName() { return $('name').value.trim() || 'Jogador'; }

$('btn-create').onclick = () => {
  $('menu-msg').textContent = '';
  const rounds = Number($('rounds').value);
  connect(() => sendMsg({ t: 'create', name: playerName(), rounds }));
};
$('btn-join').onclick = () => {
  const code = $('code').value.trim().toUpperCase();
  if (code.length !== 4) { $('menu-msg').textContent = 'Digite o código de 4 letras.'; return; }
  $('menu-msg').textContent = '';
  connect(() => sendMsg({ t: 'join', code, name: playerName() }));
};
function submitGuess() {
  const text = $('guess').value.trim();
  if (text) sendMsg({ t: 'guess', text });
}
$('btn-guess').onclick = submitGuess;
$('guess').addEventListener('keydown', e => { if (e.key === 'Enter') submitGuess(); });
$('btn-rematch').onclick = () => { sendMsg({ t: 'rematch' }); $('btn-rematch').disabled = true; };
$('btn-leave').onclick = () => {
  stopTimer();
  if (ws) { ws.onclose = null; ws.close(); }
  $('menu-msg').textContent = '';
  show('menu');
};

loadMap().catch(() => { $('menu-msg').textContent = 'Falha ao carregar o mapa.'; });
