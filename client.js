'use strict';
const $ = id => document.getElementById(id);
const VIEWS = ['menu', 'lobby', 'game'];
const SVGNS = 'http://www.w3.org/2000/svg';
const WORLD_VIEWBOX = '-180 -90 360 180';

let ws = null;
let me = 0;
let players = [];
let pathById = new Map();
let bboxById = new Map();
let mapLayer = null;
let currentTarget = null;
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
  let best = null, bestArea = -1;
  for (const poly of polys) {
    let minX = 181, maxX = -181, minY = 91, maxY = -91;
    for (const [lon, lat] of poly[0]) {
      if (lon < minX) minX = lon; if (lon > maxX) maxX = lon;
      if (lat < minY) minY = lat; if (lat > maxY) maxY = lat;
    }
    const area = (maxX - minX) * (maxY - minY);
    if (area > bestArea) { bestArea = area; best = { minX, maxX, minY, maxY }; }
  }
  return best;
}

async function loadMap() {
  const res = await fetch('/api/map');
  if (!res.ok) throw new Error('mapa indisponível');
  const list = await res.json();
  const svg = $('map');
  mapLayer = document.createElementNS(SVGNS, 'g');
  for (const { id, g } of list) {
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', ringsToPath(polys));
    mapLayer.appendChild(p);
    pathById.set(id, p);
    bboxById.set(id, computeBBox(polys));
  }
  svg.appendChild(mapLayer);
  svg.setAttribute('viewBox', WORLD_VIEWBOX);
}

function focusCountry(id) {
  if (currentTarget) currentTarget.classList.remove('target');
  const p = pathById.get(id);
  const b = bboxById.get(id);
  if (!p || !b) return;
  p.classList.add('target');
  mapLayer.appendChild(p);
  currentTarget = p;
  const w = b.maxX - b.minX;
  if (w > 180) { $('map').setAttribute('viewBox', WORLD_VIEWBOX); return; }
  const h = b.maxY - b.minY;
  const W = Math.max(w * 1.5, 40);
  const H = Math.max(h * 1.5, 25);
  const cx = (b.minX + b.maxX) / 2;
  const cy = -(b.minY + b.maxY) / 2;
  $('map').setAttribute('viewBox', `${cx - W / 2} ${cy - H / 2} ${W} ${H}`);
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
  if (ws) ws.close();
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
      me = m.you; players = m.players;
      $('room-code').textContent = m.code;
      show(players.length < 2 ? 'lobby' : 'game');
      break;
    case 'players':
      players = m.players; renderScores();
      break;
    case 'start':
      players = m.players; renderScores();
      show('game');
      $('btn-rematch').hidden = true;
      $('btn-rematch').disabled = false;
      $('round-info').textContent = 'Prepare-se...';
      setBanner('');
      setInputEnabled(false);
      break;
    case 'round':
      players = m.players; renderScores();
      $('round-info').textContent = `Rodada ${m.n}/${m.total}`;
      setBanner('');
      focusCountry(m.id);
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
      stopTimer(); setInputEnabled(false);
      players = m.players; renderScores();
      if (m.winner === me) setBanner(`Você acertou: ${m.answer}`, 'ok');
      else if (m.winner < 0) setBanner(`Tempo esgotado. Era: ${m.answer}`, 'bad');
      else setBanner(`${players[m.winner].name} acertou: ${m.answer}`, 'bad');
      break;
    case 'end': {
      players = m.players; renderScores();
      const [a, b] = players;
      const mine = players[me].score, theirs = players[1 - me].score;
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
  connect(() => sendMsg({ t: 'create', name: playerName() }));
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

loadMap().catch(() => { $('menu-msg').textContent = 'Falha ao carregar o mapa.'; });
