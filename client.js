'use strict';
const $ = id => document.getElementById(id);
const VIEWS = ['menu', 'lobby', 'game'];
const MIN_ALTITUDE = 1.15;
const MAX_ALTITUDE = 4.2;
let ws = null, me = 0, players = [], currentTarget = null, globe = null;
let mapFeatures = [], mapPoints = [], lastTargetCenter = null;
function show(v) { for (const x of VIEWS) $('view-' + x).hidden = x !== v; }
function setBanner(text, cls = '') { const b = $('banner'); b.textContent = text; b.className = cls; }
function renderScores() {
  const box = $('scores'); box.replaceChildren();
  players.forEach((p,i) => { const d=document.createElement('div'); d.textContent=`${p.name}${i===me?' (você)':''}: ${p.score}`; if(i===me)d.className='me'; box.appendChild(d); });
}
function colorForCountry(id) { const palette=['#899b8d','#9aa394','#7f948c','#a2a695','#87968f','#929c9b']; return palette[(Number(id)*7+3)%palette.length]; }
function refreshGlobeColors() {
  if(!globe)return;
  globe.polygonCapColor(f=>Number(f.properties.id)===Number(currentTarget)?'#b9e6b8':colorForCountry(f.properties.id))
    .polygonSideColor(f=>Number(f.properties.id)===Number(currentTarget)?'#6eaa8a':'#536b65')
    .polygonAltitude(f=>Number(f.properties.id)===Number(currentTarget)?0.018:0.008)
    .pointColor(p=>Number(p.id)===Number(currentTarget)?'#b9e6b8':'#8fa69b')
    .pointAltitude(p=>Number(p.id)===Number(currentTarget)?0.025:0.012);
}
function showWorld(){ if(globe)globe.pointOfView({lat:12,lng:8,altitude:2.25},700); }
function focusCountry(id,ctx) {
  currentTarget=id;
  const feature=mapFeatures.find(f=>Number(f.properties.id)===Number(id));
  const point=mapPoints.find(p=>Number(p.id)===Number(id)); let center=null;
  if(feature){ const coords=feature.geometry.type==='Polygon'?feature.geometry.coordinates[0]:feature.geometry.coordinates[0][0]; let lon=0,lat=0; for(const c of coords){lon+=c[0];lat+=c[1];} center={lat:lat/coords.length,lng:lon/coords.length}; }
  else if(point)center={lat:point.lat,lng:point.lng};
  lastTargetCenter=center; refreshGlobeColors();
  if(center&&globe){const altitude=Math.max(1.55,Math.min(3.0,2.9/(ctx||2.5)));globe.pointOfView({...center,altitude},850);}
}
function zoomGlobe(factor){if(!globe)return;const p=globe.pointOfView();globe.pointOfView({lat:p.lat,lng:p.lng,altitude:Math.max(MIN_ALTITUDE,Math.min(MAX_ALTITUDE,p.altitude/factor))},250);}
$('z-in').onclick=()=>zoomGlobe(1.35); $('z-out').onclick=()=>zoomGlobe(1/1.35);
$('z-fit').onclick=()=>{if(lastTargetCenter&&globe){const p=globe.pointOfView();globe.pointOfView({...lastTargetCenter,altitude:Math.min(2.1,p.altitude)},650);}};
$('z-world').onclick=showWorld;
function mapItemToFeature(item){if(!item.s)return null;const coords=item.s.map(poly=>poly.map(ring=>ring.map(([lon,lat])=>[lon,lat])));const geometry=coords.length===1?{type:'Polygon',coordinates:coords[0]}:{type:'MultiPolygon',coordinates:coords};return{type:'Feature',properties:{id:item.id},geometry};}
async function loadMap(){
  const [res,module]=await Promise.all([fetch('/api/map?v=3'),import('https://esm.sh/globe.gl@2.41.9')]);
  if(!res.ok)throw new Error('mapa indisponível'); const list=await res.json(); const Globe=module.default;
  mapFeatures=[];mapPoints=[];
  for(const item of list){if(item.s){const f=mapItemToFeature(item);if(f)mapFeatures.push(f);}else if(item.p)mapPoints.push({id:item.id,lng:item.p[0],lat:item.p[1],radius:0.22});}
  globe=Globe()($('globe')).width($('globe').clientWidth).height($('globe').clientHeight)
    .backgroundColor('rgba(0,0,0,0)').globeImageUrl('https://unpkg.com/three-globe/example/img/earth-dark.jpg')
    .showAtmosphere(true).atmosphereColor('#42d9ee').atmosphereAltitude(0.19)
    .polygonsData(mapFeatures).polygonCapColor(f=>colorForCountry(f.properties.id)).polygonSideColor(()=>'#536b65')
    .polygonStrokeColor(()=>'#4bd7ed').polygonAltitude(0.008).polygonCapCurvatureResolution(0.7)
    .pointsData(mapPoints).pointLat(p=>p.lat).pointLng(p=>p.lng).pointRadius(p=>p.radius)
    .pointColor(()=>'#8fa69b').pointAltitude(0.012).pointsMerge(true);
  const controls=globe.controls(); controls.autoRotate=false;controls.enableDamping=true;controls.dampingFactor=0.08;controls.rotateSpeed=0.65;controls.minDistance=115;controls.maxDistance=430;
  window.addEventListener('resize',()=>{if(globe){globe.width($('globe').clientWidth);globe.height($('globe').clientHeight);}}); showWorld();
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
      if (globe) { globe.width($('globe').clientWidth); globe.height($('globe').clientHeight); }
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
