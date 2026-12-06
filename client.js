'use strict';
const $ = id => document.getElementById(id);
const VIEWS = ['menu', 'lobby', 'game'];
const AMBER = '#ffc14d', OK = '#4cd9a0', BAD = '#ff6b6b';
const SOLO_BONUS_MS = 10000; // janela visual do bônus de rapidez (o servidor calcula o valor)

let ws = null, me = 0, players = [], mode = 'duel', soloKind = 'name', busy = false;
let timerRaf = 0, lastFit = null, lastTap = null, again = null;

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
function startTimer(ms) {
  cancelAnimationFrame(timerRaf);
  const t0 = performance.now(), fill = $('bar-fill');
  const tick = () => {
    const left = Math.max(0, 1 - (performance.now() - t0) / ms);
    fill.style.width = left * 100 + '%';
    fill.className = left < 0.3 ? 'low' : '';
    if (left > 0) timerRaf = requestAnimationFrame(tick);
  };
  tick();
}
function stopTimer() { cancelAnimationFrame(timerRaf); }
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

// ---------- placar do duelo ----------
function renderScores(bumpWho) {
  const you = players[me], foe = players[1 - me];
  if (!you || !foe) return;
  $('n-you').textContent = you.name + ' (você)'; $('n-foe').textContent = foe.name;
  countTo($('s-you'), you.score); countTo($('s-foe'), foe.score);
  $('k-you').textContent = you.streak > 1 ? '🔥' + you.streak : '';
  $('k-foe').textContent = foe.streak > 1 ? '🔥' + foe.streak : '';
  const tot = you.score + foe.score;
  $('tug-fill').style.width = (tot ? (you.score / tot) * 100 : 50) + '%';
  if (bumpWho === me) bump($('s-you').parentElement); else if (bumpWho === 1 - me) bump($('s-foe').parentElement);
}
function setSolo(m) {
  countTo($('p-score'), m.score); countTo($('p-done'), m.done);
  $('p-mult').textContent = m.mult > 1 ? '×' + m.mult : '';
  $('p-total').textContent = '/ ' + m.total;
  $('p-fill').style.width = (m.total ? (m.done / m.total) * 100 : 0) + '%';
}
function startSoloUI() {
  mode = 'solo';
  $('duel-hud').hidden = true; $('solo-hud').hidden = false; $('btn-skip').hidden = false;
  $('endcard').hidden = true; $('p-score').dataset.v = 0; $('p-done').dataset.v = 0;
  show('game');
}

// ---------- rede ----------
function connect(onOpen) {
  if (ws) { ws.onclose = null; ws.close(); }
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  ws.onopen = onOpen;
  ws.onmessage = ev => { let m; try { m = JSON.parse(ev.data); } catch { return; } onMessage(m); };
  ws.onclose = () => { stopTimer(); $('menu-msg').textContent = 'Conexão encerrada.'; show('menu'); };
}
function sendMsg(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
function leave() {
  stopTimer();
  if (ws) { ws.onclose = null; ws.close(); ws = null; }
  $('menu-msg').textContent = '';
  show('menu');
}
const nextSolo = ms => setTimeout(() => { if (ws && mode === 'solo') sendMsg({ t: 'solo-next' }); }, ms);

function onMessage(m) {
  switch (m.t) {
    case 'joined':
      mode = 'duel'; me = m.you; players = m.players;
      $('room-code').textContent = m.code;
      $('lobby-rounds').textContent = m.rounds === 0 ? 'Partida com todos os países.' : `Partida de ${m.rounds} rodadas.`;
      show(players.length < 2 ? 'lobby' : 'game');
      break;
    case 'players': players = m.players; renderScores(); break;
    case 'start':
      mode = 'duel'; players = m.players;
      $('duel-hud').hidden = false; $('solo-hud').hidden = true; $('btn-skip').hidden = true; $('guess-row').hidden = false;
      $('s-you').dataset.v = 0; $('s-foe').dataset.v = 0;
      show('game'); renderScores();
      $('prompt').textContent = 'Prepare-se...'; setBanner(''); setInput(false);
      break;
    case 'round':
      players = m.players; renderScores();
      $('prompt').textContent = `Rodada ${m.n}/${m.total}`; setBanner('');
      globe.clearMarks(); globe.mark(m.id, AMBER, true); focusCountry(m.id, m.ctx);
      startTimer(m.ms); setInput(true);
      break;
    case 'wrong': {
      const g = $('guess');
      g.classList.remove('flash'); void g.offsetWidth; g.classList.add('flash');
      setTimeout(() => g.classList.remove('flash'), 320); g.select(); vib(40);
      break;
    }
    case 'opp-wrong': {
      const txt = `${players[1 - me] ? players[1 - me].name : 'O rival'} errou uma tentativa`;
      setBanner(txt);
      setTimeout(() => { if ($('banner').textContent === txt) setBanner(''); }, 1500);
      break;
    }
    case 'result': {
      stopTimer(); setInput(false); players = m.players;
      renderScores(m.winner);
      globe.clearMarks(); globe.mark(m.id, m.winner === me ? OK : m.winner < 0 ? AMBER : BAD, false);
      const secs = (m.ms / 1000).toFixed(1);
      if (m.winner === me) { setBanner(`Você acertou: ${m.answer} (${secs} s)`, 'ok'); flash('ok'); pop('+' + m.gain); vib([40, 40, 80]); }
      else if (m.winner < 0) setBanner(`Tempo esgotado. Era: ${m.answer}`, 'bad');
      else { setBanner(`${players[m.winner].name} acertou: ${m.answer} (${secs} s)`, 'bad'); flash('bad'); pop('+' + m.gain, 'bad'); vib(200); }
      break;
    }
    case 'end': {
      players = m.players; renderScores();
      const you = players[me], foe = players[1 - me];
      const title = you.score > foe.score ? 'Você venceu!' : you.score < foe.score ? 'Você perdeu' : 'Empate!';
      if (you.score > foe.score) { flash('ok'); vib([80, 60, 80, 60, 160]); }
      endCard(title, [
        line(you.name + ' (você)', `${you.score} pts, melhor sequência ${you.best}`),
        line(foe.name, `${foe.score} pts, melhor sequência ${foe.best}`),
      ], () => { sendMsg({ t: 'rematch' }); $('btn-again').disabled = true; });
      break;
    }
    case 'rematch': if (m.count === 1) setBanner('Aguardando o outro jogador aceitar a revanche...'); break;
    case 'left':
      stopTimer(); $('menu-msg').textContent = 'O outro jogador saiu da sala.';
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
      startTimer(SOLO_BONUS_MS);
      break;
    }
    case 'solo-res': {
      busy = false; setSolo(m);
      if (m.ok || m.reveal) {
        stopTimer(); setInput(false); globe.clearMarks();
        globe.mark(m.id, m.ok ? OK : AMBER, !m.ok); focusCountry(m.id, 3);
        if (m.ok) {
          setBanner(m.answer, 'ok'); flash('ok'); vib([40, 40, 80]);
          pop('+' + m.gain + (m.mult > 1 ? ' ×' + m.mult : ''));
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
      stopTimer(); setInput(false); globe.clearMarks();
      const rows = [
        line('Pontos', m.score), line('Acertos de primeira', m.accuracy + '%'),
        line('Melhor sequência', m.best), line('Tempo', `${Math.floor(m.secs / 60)} min ${m.secs % 60} s`),
      ];
      if (m.hard.length) rows.push(line('Mais difíceis', m.hard.map(h => h.name).join(', ')));
      endCard(`Você dominou os ${m.total} países!`, rows, startSolo);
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
  connect(() => sendMsg({ t: 'create', name: playerName(), rounds }));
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
$('btn-skip').onclick = () => { if (mode === 'solo' && !busy) sendMsg({ t: 'solo-skip' }); };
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
    $('tab-duel').hidden = t.dataset.tab !== 'duel'; $('tab-solo').hidden = t.dataset.tab !== 'solo';
  };
}

async function loadMap() {
  const res = await fetch('/api/map?v=2');
  if (!res.ok) throw new Error('mapa indisponível');
  globe.load(await res.json());
}
show('menu');
loadMap().catch(() => { $('menu-msg').textContent = 'Falha ao carregar o mapa.'; });
