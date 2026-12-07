'use strict';
const $ = id => document.getElementById(id);
const VIEWS = ['menu', 'lobby', 'game'];
const AMBER = '#ffc14d', OK = '#4cd9a0', BAD = '#ff6b6b';

let ws = null, me = 0, players = [], size = 2, newSize = 2, mode = 'duel', soloKind = 'name', busy = false;
let mapV = '', queue = Promise.resolve(), lastFit = null, lastTap = null, again = null;

const globe = Globe.create($('globe'), {
  onTap: id => {
    if (mode !== 'solo' || soloKind !== 'find' || busy || id === null || $('view-game').hidden) return;
    busy = true; lastTap = id;
    sendMsg({ t: 'solo-ans', id });
  },
});

function show(v) {
  for (const x of VIEWS) $('view-' + x).hidden = x !== v;
  globe.useSlot($('slot-' + v));
  globe.spin(v !== 'game');
  if (v !== 'game') { globe.clearMarks(); globe.world(900); $('endcard').hidden = true; }
}
function setBanner(text, cls = '') { const b = $('banner'); b.textContent = text; b.className = cls; }
function vib(p) { if (navigator.vibrate) navigator.vibrate(p); }
function flash(cls) { const f = $('flash'); f.className = ''; void f.offsetWidth; f.className = cls; }
function pop(text, cls = '') {
  const s = document.createElement('span');
  s.className = 'pop ' + cls; s.textContent = text;
  $('pop').appendChild(s);
  setTimeout(() => s.remove(), 1400);
}
function bump(el) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
function countTo(el, to) {
  const from = Number(el.dataset.v || 0), t0 = performance.now();
  el.dataset.v = to;
  const f = t => { const k = Math.min(1, (t - t0) / 500); el.textContent = Math.round(from + (to - from) * k); if (k < 1) requestAnimationFrame(f); };
  requestAnimationFrame(f);
}
function setInput(on) {
  $('guess').disabled = !on; $('btn-guess').disabled = !on;
  if (on) { $('guess').value = ''; $('guess').focus({ preventScroll: true }); }
}
function line(label, value) {
  const d = document.createElement('div'), b = document.createElement('b');
  b.textContent = value; d.append(label + ': ', b);
  return d;
}
function endCard(title, rows, onAgain) {
  $('end-title').textContent = title;
  $('end-body').replaceChildren(...rows);
  again = onAgain; $('btn-again').disabled = false; $('endcard').hidden = false;
}
const focusCountry = (id, ctx) => { lastFit = { id, ctx }; globe.fit(id, ctx); };

// ---------- placar do duelo e do trio ----------
const SLOT = ['you', 'foe', 'third']; // eu primeiro, depois os outros na ordem da sala
function renderScores(bumpWho) {
  if (players.length < 2 || !players[me]) return;
  const order = [me, ...players.map((_, i) => i).filter(i => i !== me)];
  const total = players.reduce((a, p) => a + p.score, 0);
  $('duel-hud').classList.toggle('trio', players.length === 3);
  $('card-third').hidden = players.length < 3;
  order.forEach((idx, k) => {
    const p = players[idx], sl = SLOT[k];
    $('n-' + sl).textContent = p.name + (idx === me ? ' (você)' : '');
    countTo($('s-' + sl), p.score);
    $('k-' + sl).textContent = p.streak > 1 ? '🔥' + p.streak : '';
    $('tug-' + sl).style.width = (total ? (p.score / total) * 100 : 100 / players.length) + '%';
    if (idx === bumpWho) bump($('s-' + sl).parentElement);
  });
  if (players.length < 3) $('tug-third').style.width = '0%';
}
function setLobbyNote() {
  $('lobby-note').textContent = size === 3
    ? `Passe o código para os outros dois jogadores e aguarde (${players.length}/3 na sala).`
    : 'Passe o código para o seu adversário e aguarde.';
}
function setSolo(m) {
  countTo($('p-done'), m.done);
  $('p-total').textContent = '/ ' + m.total;
  $('p-fill').style.width = (m.total ? (m.done / m.total) * 100 : 0) + '%';
}
function startSoloUI() {
  mode = 'solo';
  $('duel-hud').hidden = true; $('solo-hud').hidden = false; $('btn-skip').hidden = false;
  $('endcard').hidden = true; $('p-done').dataset.v = 0;
  show('game');
}

// ---------- rede ----------
function connect(onOpen) {
  if (ws) { ws.onclose = null; ws.close(); }
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  ws.onopen = onOpen;
  // processa uma mensagem por vez (o onMessage pode esperar o mapa recarregar)
  ws.onmessage = ev => { let m; try { m = JSON.parse(ev.data); } catch { return; } queue = queue.then(() => onMessage(m)).catch(console.error); };
  ws.onclose = () => { $('menu-msg').textContent = 'Conexão encerrada.'; show('menu'); };
}
function sendMsg(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
function leave() {
    if (ws) { ws.onclose = null; ws.close(); ws = null; }
  $('menu-msg').textContent = '';
  show('menu');
}
const nextSolo = ms => setTimeout(() => { if (ws && mode === 'solo') sendMsg({ t: 'solo-next' }); }, ms);

async function onMessage(m) {
  if (m.mapV && m.mapV !== mapV) {
    setBanner('Atualizando o mapa...');
    try { await loadMap(); } catch { setBanner('Não foi possível atualizar o mapa. Recarregue a página.', 'bad'); }
  }
  switch (m.t) {
    case 'joined':
      mode = 'duel'; me = m.you; players = m.players; size = m.size === 3 ? 3 : 2;
      $('room-code').textContent = m.code;
      $('lobby-rounds').textContent = (size === 3 ? 'Trio. ' : '') + (m.rounds === 0 ? 'Partida com todos os países.' : `Partida de ${m.rounds} rodadas.`);
      setLobbyNote();
      show(players.length < size ? 'lobby' : 'game');
      break;
    case 'players': players = m.players; setLobbyNote(); renderScores(); break;
    case 'start':
      mode = 'duel'; players = m.players;
      $('duel-hud').hidden = false; $('solo-hud').hidden = true; $('btn-skip').hidden = false; $('btn-skip').disabled = true; $('guess-row').hidden = false;
      $('s-you').dataset.v = 0; $('s-foe').dataset.v = 0; $('s-third').dataset.v = 0;
      show('game'); renderScores();
      $('prompt').textContent = 'Prepare-se...'; setBanner(''); setInput(false);
      break;
    case 'round':
      players = m.players; renderScores();
      $('prompt').textContent = `Rodada ${m.n}/${m.total}`; setBanner('');
      globe.clearMarks(); globe.mark(m.id, AMBER, true); focusCountry(m.id, m.ctx);
      setInput(true); $('btn-skip').disabled = false;
      break;
    case 'wrong': {
      const g = $('guess');
      g.classList.remove('flash'); void g.offsetWidth; g.classList.add('flash');
      setTimeout(() => g.classList.remove('flash'), 320); g.select(); vib(40);
      break;
    }
    case 'opp-wrong': {
      const txt = `${players[m.who] ? players[m.who].name : 'O rival'} errou uma tentativa`;
      setBanner(txt);
      setTimeout(() => { if ($('banner').textContent === txt) setBanner(''); }, 1500);
      break;
    }
    case 'result': {
      setInput(false); $('btn-skip').disabled = true; players = m.players;
      renderScores(m.winner);
      globe.clearMarks(); globe.mark(m.id, m.winner === me ? OK : m.winner < 0 ? AMBER : BAD, false);
      if (m.winner === me) { setBanner(`Você acertou: ${m.answer}`, 'ok'); flash('ok'); pop('+1'); vib([40, 40, 80]); }
      else if (m.winner < 0) setBanner(`Ninguém acertou. Era: ${m.answer}`, 'bad');
      else { setBanner(`${players[m.winner].name} acertou: ${m.answer}`, 'bad'); flash('bad'); pop('+1', 'bad'); vib(200); }
      break;
    }
    case 'skip-wait': setBanner(m.of === 2 ? 'Pedido enviado. Aguardando o rival aceitar pular...' : `Pedido enviado (${m.n}/${m.of}). Aguardando os outros aceitarem pular...`); break;
    case 'opp-skip': setBanner(m.of === 2 ? 'O rival quer pular. Toque em Pular para concordar.' : `${m.n} de ${m.of} querem pular. Toque em Pular para concordar.`); break;
    case 'end': {
      players = m.players; renderScores();
      const mine = players[me].score;
      const rank = 1 + players.filter(p => p.score > mine).length;
      const tied = players.some((p, i) => i !== me && p.score === mine);
      const title = rank === 1 ? (tied ? 'Empate!' : 'Você venceu!') : players.length === 2 ? 'Você perdeu' : `Você ficou em ${rank}º lugar`;
      if (rank === 1 && !tied) { flash('ok'); vib([80, 60, 80, 60, 160]); }
      const rows = players.map((p, i) => ({ p, i })).sort((x, y) => y.p.score - x.p.score || x.i - y.i)
        .map(({ p, i }) => line(p.name + (i === me ? ' (você)' : ''), `${p.score} acertos, melhor sequência ${p.best}`));
      endCard(title, rows, () => { sendMsg({ t: 'rematch' }); $('btn-again').disabled = true; });
      break;
    }
    case 'rematch': if (m.count < m.of) setBanner(m.of === 2 ? 'Aguardando o outro jogador aceitar a revanche...' : `Revanche: ${m.count}/${m.of} jogadores prontos...`); break;
    case 'left':
      $('menu-msg').textContent = size === 3 ? 'Um jogador saiu e a sala foi encerrada.' : 'O outro jogador saiu da sala.';
      if (ws) { ws.onclose = null; ws.close(); ws = null; }
      show('menu');
      break;
    case 'error': $('menu-msg').textContent = m.msg; break;

    case 'solo-q': {
      if (mode !== 'solo' || $('view-game').hidden) startSoloUI();
      soloKind = m.kind; busy = false; lastTap = null;
      globe.clearMarks(); setSolo(m); setBanner('');
      $('guess-row').hidden = m.kind === 'find';
      if (m.kind === 'find') { $('prompt').textContent = `Onde fica ${m.name}?`; setInput(false); lastFit = null; globe.world(); }
      else { $('prompt').textContent = 'Que país é este?'; globe.mark(m.id, AMBER, true); focusCountry(m.id, m.ctx); setInput(true); }
            break;
    }
    case 'solo-res': {
      busy = false; setSolo(m);
      if (m.ok || m.reveal) {
        setInput(false); globe.clearMarks();
        globe.mark(m.id, m.ok ? OK : AMBER, !m.ok); focusCountry(m.id, 3);
        if (m.ok) {
          setBanner(m.answer, 'ok'); flash('ok'); vib([40, 40, 80]);
          pop('+1');
        } else { setBanner(`Era ${m.answer}. Ele volta mais tarde.`, 'bad'); flash('bad'); vib(200); }
        nextSolo(m.ok ? 1300 : 2400);
      } else {
        flash('bad'); vib(60);
        if (soloKind === 'find') {
          const id = lastTap;
          if (id !== null) { globe.mark(id, BAD, false); setTimeout(() => globe.unmark(id), 900); }
          setBanner(`Esse é ${m.tapped}. Tente de novo.`, 'bad');
        } else {
          setBanner(m.hint || 'Tente de novo.', 'bad');
          const g = $('guess'); g.classList.remove('flash'); void g.offsetWidth; g.classList.add('flash'); g.select();
        }
      }
      break;
    }
    case 'solo-end': {
      setInput(false); globe.clearMarks();
      const rows = [
        line('Acertos de primeira', m.accuracy + '%'),
        line('Melhor sequência', m.best), line('Tempo', `${Math.floor(m.secs / 60)} min ${m.secs % 60} s`),
      ];
      if (m.hard.length) rows.push(line('Mais difíceis', m.hard.map(h => h.name).join(', ')));
      endCard(`Você acertou os ${m.total} países!`, rows, startSolo);
      break;
    }
  }
}

// ---------- ações ----------
const playerName = () => $('name').value.trim() || 'Jogador';
function startSolo() { mode = 'solo'; connect(() => sendMsg({ t: 'solo', mode: $('solo-mode').value })); }
$('btn-create').onclick = () => {
  $('menu-msg').textContent = '';
  const rounds = Number($('rounds').value);
  connect(() => sendMsg({ t: 'create', name: playerName(), rounds, size: newSize }));
};
$('btn-join').onclick = () => {
  const code = $('code').value.trim().toUpperCase();
  if (code.length !== 4) { $('menu-msg').textContent = 'Digite o código de 4 letras.'; return; }
  $('menu-msg').textContent = '';
  connect(() => sendMsg({ t: 'join', code, name: playerName() }));
};
$('btn-solo').onclick = () => { $('menu-msg').textContent = ''; startSolo(); };
function submitGuess() {
  const text = $('guess').value.trim();
  if (!text) return;
  if (mode === 'duel') sendMsg({ t: 'guess', text });
  else if (!busy) { busy = true; sendMsg({ t: 'solo-ans', text }); }
}
$('guess').maxLength = 40;
$('btn-guess').onclick = submitGuess;
$('guess').addEventListener('keydown', e => { if (e.key === 'Enter') submitGuess(); });
$('btn-skip').onclick = () => { if (mode === 'solo') { if (!busy) sendMsg({ t: 'solo-skip' }); } else sendMsg({ t: 'skip' }); };
$('btn-again').onclick = () => { if (again) again(); };
for (const id of ['btn-leave', 'btn-end-leave', 'btn-lobby-leave']) $(id).onclick = leave;
$('btn-share').onclick = async () => {
  const code = $('room-code').textContent, text = `Venha jogar Geo Duo comigo! Código da sala: ${code}`;
  try {
    if (navigator.share) await navigator.share({ text, url: location.origin });
    else { await navigator.clipboard.writeText(text); $('btn-share').textContent = 'Copiado!'; }
  } catch { /* o usuário cancelou o compartilhamento */ }
};
$('z-in').onclick = () => globe.zoomBy(1.6);
$('z-out').onclick = () => globe.zoomBy(1 / 1.6);
$('z-fit').onclick = () => (lastFit ? globe.fit(lastFit.id, lastFit.ctx) : globe.world());
for (const t of document.querySelectorAll('.tab')) {
  t.onclick = () => {
    for (const x of document.querySelectorAll('.tab')) x.classList.toggle('on', x === t);
    const multi = t.dataset.tab === 'duel' || t.dataset.tab === 'trio';
    $('tab-duel').hidden = !multi; $('tab-solo').hidden = multi;
    if (multi) {
      newSize = t.dataset.tab === 'trio' ? 3 : 2;
      $('mode-note').textContent = newSize === 3 ? 'Trio: você contra mais 2 jogadores. A partida começa quando os 3 entrarem.' : 'Duelo: você contra mais 1 jogador.';
      $('btn-create').textContent = newSize === 3 ? 'Criar sala de trio' : 'Criar sala';
    }
  };
}

async function loadMap() {
  const res = await fetch('/api/map', { cache: 'no-cache' });
  if (!res.ok) throw new Error('mapa indisponível');
  const data = await res.json();
  mapV = data.v;
  globe.load(data.items);
}
show('menu');
loadMap().catch(() => { $('menu-msg').textContent = 'Falha ao carregar o mapa.'; });
