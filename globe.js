'use strict';
// Globo 3D interativo em canvas 2D (projeção ortográfica). Sem dependências.
// Entrada: o payload de /api/map ([{id, s:[polígonos[anéis[[lon,lat]]]], d?:1} | {id, p:[lon,lat]}]); d=1 marca país-ilha pequeno (ganha bolinha).
(function (root) {
  const D2R = Math.PI / 180;
  const TAU = Math.PI * 2;
  const MAXZ = 80;
  const TAP_PX = 14; // enquanto o país mede menos que isso na tela, o toque na bolinha é tolerante
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const wrap = l => ((((l + 180) % 360) + 360) % 360) - 180;
  const vec = (lon, lat) => { const a = lon * D2R, b = lat * D2R, c = Math.cos(b); return [c * Math.cos(a), c * Math.sin(a), Math.sin(b)]; };

  function inRing(ll, x, y) {
    let inside = false;
    for (let i = 0, j = ll.length / 2 - 1; i < ll.length / 2; j = i++) {
      const xi = ll[2 * i], yi = ll[2 * i + 1], xj = ll[2 * j], yj = ll[2 * j + 1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function create(canvas, opts = {}) {
    const ctx = canvas.getContext('2d');
    const view = { lon: 10, lat: 20, zoom: 1 };
    const marks = new Map(); // id -> { color, pulse }
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let countries = [];
    const byId = new Map();
    let W = 0, H = 0, dpr = 1;
    let slot = { x: 0, y: 0, w: 1, h: 1 };
    let slotEl = null, anim = null, spinning = false, dragging = false;
    let vlon = 0, vlat = 0, lastT = 0, raf = 0;
    const stars = (() => { let s = 7; const r = () => (s = (s * 16807) % 2147483647) / 2147483647; return Array.from({ length: 90 }, () => [r(), r(), 0.3 + r() * 0.7]); })();

    const tiny = (c, R) => !!c.point || (c.small && c.span * D2R * R < TAP_PX);
    const baseR = () => 0.47 * Math.min(slot.w, slot.h);
    function mat() {
      const lo = view.lon * D2R, la = view.lat * D2R;
      return { rx: -Math.sin(lo), ry: Math.cos(lo), rz: 0,
        ux: -Math.sin(la) * Math.cos(lo), uy: -Math.sin(la) * Math.sin(lo), uz: Math.cos(la),
        fx: Math.cos(la) * Math.cos(lo), fy: Math.cos(la) * Math.sin(lo), fz: Math.sin(la) };
    }
    const proj = (m, v, R, cx, cy) => [v[0] * m.fx + v[1] * m.fy + v[2] * m.fz,
      cx + R * (v[0] * m.rx + v[1] * m.ry), cy - R * (v[0] * m.ux + v[1] * m.uy + v[2] * m.uz)];

    function load(list) {
      countries = [];
      byId.clear();
      for (const it of list) {
        const c = { id: it.id, polys: [], point: it.p || null, pv: null, big: null, cv: [1, 0, 0], r: 0, small: false };
        const sum = [0, 0, 0];
        let bestA = -1;
        if (it.s) {
          for (const poly of it.s) {
            const rings = poly.map(ring => {
              const ll = new Float32Array(ring.length * 2), v = new Float32Array(ring.length * 3);
              ring.forEach(([lo, la], i) => {
                ll[2 * i] = lo; ll[2 * i + 1] = la;
                const p = vec(lo, la);
                v[3 * i] = p[0]; v[3 * i + 1] = p[1]; v[3 * i + 2] = p[2];
                sum[0] += p[0]; sum[1] += p[1]; sum[2] += p[2];
              });
              return { ll, v };
            });
            let minX = 181, maxX = -181, minY = 91, maxY = -91;
            const o = rings[0].ll;
            for (let i = 0; i < o.length; i += 2) {
              if (o[i] < minX) minX = o[i]; if (o[i] > maxX) maxX = o[i];
              if (o[i + 1] < minY) minY = o[i + 1]; if (o[i + 1] > maxY) maxY = o[i + 1];
            }
            const bb = { minX, maxX, minY, maxY };
            c.polys.push({ rings, bb });
            const a = (maxX - minX) * (maxY - minY);
            if (a > bestA) { bestA = a; c.big = bb; }
          }
        } else if (it.p) {
          c.pv = vec(it.p[0], it.p[1]);
          sum[0] = c.pv[0]; sum[1] = c.pv[1]; sum[2] = c.pv[2];
          c.big = { minX: it.p[0], maxX: it.p[0], minY: it.p[1], maxY: it.p[1] };
        }
        if (!c.big) continue;
        c.span = Math.max((c.big.maxX - c.big.minX) * Math.cos(((c.big.minY + c.big.maxY) / 2) * D2R), c.big.maxY - c.big.minY);
        const l = Math.hypot(sum[0], sum[1], sum[2]) || 1;
        c.cv = [sum[0] / l, sum[1] / l, sum[2] / l];
        let minDot = 1;
        for (const p of c.polys) for (const rg of p.rings) for (let i = 0; i < rg.v.length; i += 3) {
          const d = c.cv[0] * rg.v[i] + c.cv[1] * rg.v[i + 1] + c.cv[2] * rg.v[i + 2];
          if (d < minDot) minDot = d;
        }
        c.r = Math.acos(clamp(minDot, -1, 1));
        c.micro = !!c.point || !!it.d; // bolinha só nos países-ilha pequenos (flag d do servidor) e nos que só existem como ponto
        c.small = !!c.point || Math.max(c.big.maxX - c.big.minX, c.big.maxY - c.big.minY) < 8;
        countries.push(c);
        byId.set(c.id, c);
      }
      kick();
    }

    function measure() {
      const cr = canvas.getBoundingClientRect();
      W = cr.width; H = cr.height;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(W * dpr));
      canvas.height = Math.max(1, Math.round(H * dpr));
      const r = slotEl ? slotEl.getBoundingClientRect() : cr;
      slot = { x: r.left - cr.left, y: r.top - cr.top, w: Math.max(1, r.width), h: Math.max(1, r.height) };
      kick();
    }
    const ro = new ResizeObserver(measure);
    ro.observe(canvas);
    window.addEventListener('resize', measure);
    function useSlot(el) { if (slotEl) ro.unobserve(slotEl); slotEl = el; if (el) ro.observe(el); measure(); }

    function render(t) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const R = baseR() * view.zoom, cx = slot.x + slot.w / 2, cy = slot.y + slot.h / 2;
      const m = mat();
      ctx.fillStyle = '#fff';
      for (const [sx, sy, a] of stars) {
        ctx.globalAlpha = 0.35 * a;
        ctx.fillRect((((sx * W - view.lon * 1.5) % W) + W) % W, (((sy * H + view.lat * 1.5) % H) + H) % H, 1.5, 1.5);
      }
      ctx.globalAlpha = 1;
      const small = R < Math.max(W, H);
      if (small) {
        const g = ctx.createRadialGradient(cx, cy, R * 0.97, cx, cy, R * 1.22);
        g.addColorStop(0, 'rgba(70,190,230,.38)'); g.addColorStop(1, 'rgba(70,190,230,0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R * 1.22, 0, TAU); ctx.fill();
      }
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.clip();
      const og = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.1, cx, cy, R * 1.1);
      og.addColorStop(0, '#18486f'); og.addColorStop(1, '#071a2e');
      ctx.fillStyle = og; ctx.fillRect(0, 0, W, H);

      // graticule
      const step = view.zoom > 8 ? 10 : view.zoom > 3 ? 15 : 30;
      ctx.strokeStyle = 'rgba(160,210,255,.10)'; ctx.lineWidth = 1; ctx.beginPath();
      for (let lon = -180; lon < 180; lon += step) {
        let pen = false;
        for (let lat = -90; lat <= 90; lat += 5) {
          const [d, x, y] = proj(m, vec(lon, lat), R, cx, cy);
          if (d > 0) { if (pen) ctx.lineTo(x, y); else ctx.moveTo(x, y); pen = true; } else pen = false;
        }
      }
      for (let lat = -90 + step; lat < 90; lat += step) {
        let pen = false;
        for (let lon = -180; lon <= 180; lon += 5) {
          const [d, x, y] = proj(m, vec(lon, lat), R, cx, cy);
          if (d > 0) { if (pen) ctx.lineTo(x, y); else ctx.moveTo(x, y); pen = true; } else pen = false;
        }
      }
      ctx.stroke();

      // 0 = escondido, 1 = parcialmente visível, 2 = todo visível
      const capVis = c => {
        const a = Math.acos(clamp(c.cv[0] * m.fx + c.cv[1] * m.fy + c.cv[2] * m.fz, -1, 1));
        return a - c.r >= Math.PI / 2 ? 0 : a + c.r <= Math.PI / 2 ? 2 : 1;
      };
      const MIN_D2 = 0.36;
      // Traça os anéis. Pontos do lado oculto são colados à borda (limbo) para o preenchimento fechar pela borda.
      function trace(rings, full) {
        for (const rg of rings) {
          const v = rg.v, n = v.length / 3;
          if (n < 3) continue;
          if (!full) {
            let any = false;
            for (let i = 0; i < n && !any; i++) any = v[3 * i] * m.fx + v[3 * i + 1] * m.fy + v[3 * i + 2] * m.fz > 0;
            if (!any) continue;
          }
          let open = false, lx = 0, ly = 0, px = 0, py = 0, pz = 0, pd = 0;
          const emit = (x, y, force) => {
            if (!open) { ctx.moveTo(x, y); open = true; lx = x; ly = y; return; }
            const dx = x - lx, dy = y - ly;
            if (force || dx * dx + dy * dy >= MIN_D2) { ctx.lineTo(x, y); lx = x; ly = y; }
          };
          for (let i = 0; i <= n; i++) {
            const k = (i % n) * 3;
            const x = v[k], y = v[k + 1], z = v[k + 2];
            const ax = x * m.rx + y * m.ry, ay = x * m.ux + y * m.uy + z * m.uz;
            if (full) { emit(cx + R * ax, cy - R * ay, false); continue; }
            const d = x * m.fx + y * m.fy + z * m.fz;
            if (i > 0 && (d > 0) !== (pd > 0)) {
              const tt = pd / (pd - d);
              let ix = px + tt * (x - px), iy = py + tt * (y - py), iz = pz + tt * (z - pz);
              const l = Math.hypot(ix, iy, iz) || 1; ix /= l; iy /= l; iz /= l;
              emit(cx + R * (ix * m.rx + iy * m.ry), cy - R * (ix * m.ux + iy * m.uy + iz * m.uz), true);
            }
            if (d > 0) emit(cx + R * ax, cy - R * ay, false);
            else { const l = Math.hypot(ax, ay); if (l > 1e-6) emit(cx + R * ax / l, cy - R * ay / l, false); }
            px = x; py = y; pz = z; pd = d;
          }
          ctx.closePath();
        }
      }

      ctx.beginPath();
      for (const c of countries) {
        if (!c.polys.length) continue;
        const vis = capVis(c);
        if (vis) for (const p of c.polys) trace(p.rings, vis === 2);
      }
      ctx.fillStyle = '#2b4b60'; ctx.fill();
      ctx.strokeStyle = 'rgba(8,20,34,.85)'; ctx.lineWidth = 0.7; ctx.stroke();

      // destaques (alvo, acerto, erro)
      for (const [id, mk] of marks) {
        const c = byId.get(id);
        if (!c) continue;
        const pulse = mk.pulse ? 0.7 + 0.3 * Math.sin(t / 200) : 1;
        if (c.polys.length) {
          const vis = capVis(c);
          if (vis) {
            ctx.beginPath(); for (const p of c.polys) trace(p.rings, vis === 2);
            ctx.globalAlpha = pulse; ctx.fillStyle = mk.color; ctx.fill();
            ctx.globalAlpha = 1; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1.2; ctx.stroke();
          }
        }
        if (c.small) {
          const [d, x, y] = proj(m, c.cv, R, cx, cy);
          if (d > 0) {
            ctx.beginPath(); ctx.arc(x, y, 14 + (mk.pulse ? 5 * Math.sin(t / 200) : 0), 0, TAU);
            ctx.strokeStyle = mk.color; ctx.lineWidth = 2.5; ctx.stroke();
          }
        }
      }

      // bolinhas: só nos países pequenos, em qualquer zoom
      ctx.lineWidth = 1.2;
      for (const c of countries) {
        if (!c.micro) continue;
        const [d, x, y] = proj(m, c.point ? c.pv : c.cv, R, cx, cy);
        if (d <= 0) continue;
        const mk = marks.get(c.id);
        ctx.beginPath(); ctx.arc(x, y, 3.8, 0, TAU);
        ctx.fillStyle = mk ? mk.color : '#eaf2fa'; ctx.fill();
        ctx.strokeStyle = 'rgba(6,13,24,.95)'; ctx.stroke();
      }

      // luz e sombra de esfera
      const lg = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.2, cx, cy, R * 1.05);
      lg.addColorStop(0, 'rgba(255,255,255,.10)'); lg.addColorStop(0.6, 'rgba(0,0,0,0)'); lg.addColorStop(1, 'rgba(0,0,0,.55)');
      ctx.fillStyle = lg; ctx.fillRect(0, 0, W, H);
      ctx.restore();
      if (small) { ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.strokeStyle = 'rgba(120,205,240,.4)'; ctx.lineWidth = 1.5; ctx.stroke(); }
    }

    function tick(t) {
      raf = 0;
      const dt = Math.min(50, lastT ? t - lastT : 16);
      lastT = t;
      let busy = false;
      if (anim) {
        const e = Math.min(1, (t - anim.t0) / anim.ms);
        const k = e < 0.5 ? 4 * e * e * e : 1 - Math.pow(-2 * e + 2, 3) / 2;
        view.lon = wrap(anim.lon0 + anim.dl * k);
        view.lat = anim.lat0 + (anim.lat1 - anim.lat0) * k;
        view.zoom = clamp(Math.exp(Math.log(anim.z0) + (Math.log(anim.z1) - Math.log(anim.z0)) * k) / (1 + 0.5 * Math.sin(Math.PI * k)), 1, MAXZ);
        if (e >= 1) { anim = null; view.zoom = clamp(view.zoom, 1, MAXZ); } else busy = true;
      } else if (!dragging && (Math.abs(vlon) > 0.005 || Math.abs(vlat) > 0.005)) {
        view.lon = wrap(view.lon + vlon * dt); view.lat = clamp(view.lat + vlat * dt, -85, 85);
        const f = Math.pow(0.92, dt / 16); vlon *= f; vlat *= f; busy = true;
      } else if (spinning && !dragging) {
        view.lon = wrap(view.lon + dt * 0.006); busy = true;
      }
      for (const mk of marks.values()) if (mk.pulse && !reduce) busy = true;
      render(t);
      if (busy || dragging) raf = requestAnimationFrame(tick); else lastT = 0;
    }
    function kick() { if (!raf) raf = requestAnimationFrame(tick); }

    function flyTo(lon, lat, zoom, ms) {
      zoom = clamp(zoom, 1, MAXZ); lat = clamp(lat, -85, 85);
      vlon = vlat = 0;
      if (reduce || !ms) { anim = null; view.lon = wrap(lon); view.lat = lat; view.zoom = zoom; kick(); return; }
      anim = { t0: performance.now(), ms, lon0: view.lon, dl: wrap(lon - view.lon), lat0: view.lat, lat1: lat, z0: view.zoom, z1: zoom };
      kick();
    }
    function fit(id, ctxMul, ms) {
      const c = byId.get(id);
      if (!c) return;
      const b = c.big, lat = (b.minY + b.maxY) / 2, lon = (b.minX + b.maxX) / 2;
      const theta = Math.min(170, Math.max((b.maxX - b.minX) * Math.cos(lat * D2R), b.maxY - b.minY, 12) * (ctxMul || 2.5));
      flyTo(lon, lat, 1.064 / Math.sin((theta * D2R) / 2), ms === undefined ? 1100 : ms);
    }

    function unproject(px, py) {
      const R = baseR() * view.zoom;
      const x = (px - (slot.x + slot.w / 2)) / R, y = (slot.y + slot.h / 2 - py) / R;
      const rho = Math.hypot(x, y);
      if (rho > 1) return null;
      const la0 = view.lat * D2R, c = Math.asin(rho), sc = Math.sin(c), cc = Math.cos(c);
      const lat = rho === 0 ? la0 : Math.asin(cc * Math.sin(la0) + (y * sc * Math.cos(la0)) / rho);
      const lon = view.lon * D2R + (rho === 0 ? 0 : Math.atan2(x * sc, rho * Math.cos(la0) * cc - y * Math.sin(la0) * sc));
      return [wrap(lon / D2R), lat / D2R];
    }
    // id do país sob o ponto (coordenadas relativas ao canvas) ou null. Bolinhas têm área de toque maior que o país.
    function pick(px, py) {
      const ll = unproject(px, py);
      if (!ll) return null;
      const R = baseR() * view.zoom, cx = slot.x + slot.w / 2, cy = slot.y + slot.h / 2, m = mat();
      let poly = null;
      for (const c of countries) {
        for (const p of c.polys) {
          const b = p.bb;
          if (ll[0] < b.minX || ll[0] > b.maxX || ll[1] < b.minY || ll[1] > b.maxY) continue;
          if (inRing(p.rings[0].ll, ll[0], ll[1]) && !p.rings.slice(1).some(r => inRing(r.ll, ll[0], ll[1]))) poly = c.id;
        }
      }
      // país minúsculo na tela: a bolinha mais próxima (até 16 px) tem prioridade sobre o vizinho grande
      let best = null, bd = 16;
      for (const c of countries) {
        if (!tiny(c, R)) continue;
        const [d, x, y] = proj(m, c.point ? c.pv : c.cv, R, cx, cy);
        if (d <= 0) continue;
        const dist = Math.hypot(x - px, y - py);
        if (dist < bd) { bd = dist; best = c.id; }
      }
      return best !== null ? best : poly;
    }

    const ptrs = new Map();
    let moved = 0, downT = 0, lastMove = 0, pinch = 0;
    const rel = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    canvas.addEventListener('pointerdown', e => {
      canvas.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 1) { moved = 0; downT = performance.now(); lastMove = downT; }
      anim = null; vlon = vlat = 0; dragging = true; pinch = 0; kick();
    });
    canvas.addEventListener('pointermove', e => {
      const p = ptrs.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (ptrs.size === 1) {
        moved += Math.abs(dx) + Math.abs(dy);
        const R = baseR() * view.zoom, dl = -dx / R / D2R, dp = dy / R / D2R;
        view.lon = wrap(view.lon + dl); view.lat = clamp(view.lat + dp, -85, 85);
        const now = performance.now(), dtm = Math.max(1, now - lastMove);
        lastMove = now; vlon = 0.7 * vlon + (0.3 * dl) / dtm; vlat = 0.7 * vlat + (0.3 * dp) / dtm;
      } else if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch) view.zoom = clamp((view.zoom * d) / pinch, 1, MAXZ);
        pinch = d; moved = 99;
      }
      kick();
    });
    function up(e) {
      if (!ptrs.delete(e.pointerId)) return;
      pinch = 0;
      if (ptrs.size) return;
      dragging = false;
      if (performance.now() - lastMove > 80) vlon = vlat = 0;
      if (e.type === 'pointerup' && moved < 8 && performance.now() - downT < 500) {
        vlon = vlat = 0;
        if (opts.onTap) { const [x, y] = rel(e); opts.onTap(pick(x, y)); }
      }
      kick();
    }
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      view.zoom = clamp(view.zoom * Math.exp(-e.deltaY * 0.0015), 1, MAXZ); kick();
    }, { passive: false });

    return {
      load, useSlot, fit, kick, pick,
      marked: () => [...marks.keys()],
      world: ms => flyTo(view.lon, 15, 1, ms === undefined ? 700 : ms),
      zoomBy: f => { view.zoom = clamp(view.zoom * f, 1, MAXZ); kick(); },
      mark: (id, color, pulse) => { marks.set(id, { color, pulse: !!pulse }); kick(); },
      unmark: id => { marks.delete(id); kick(); },
      clearMarks: () => { marks.clear(); kick(); },
      spin: on => { spinning = on && !reduce; kick(); },
    };
  }
  root.Globe = { create };
})(window);
