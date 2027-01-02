// HUD, menu, picture settings, key presses, gamepad and touch.
import { clamp, mod } from './util.js';
import { at, LENGTH } from './track.js';
import { MAP_LIST } from './maps.js';
import { SETTINGS } from './post.js';

const $ = (id) => document.getElementById(id);
export const clock = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

export function createUI(on) {
  const ui = { keys: new Set(), touch: {}, sens: 1, gain: '' };
  const TYPING = (e) => e.target.matches?.('input, select') && !/^Key[TGBP]$/.test(e.code);
  addEventListener('keydown', (e) => { if (e.ctrlKey || e.metaKey || e.altKey || TYPING(e)) return; if (/^(Arrow|Space)/.test(e.code)) e.preventDefault(); if (e.code === 'Space' && $('menu').hidden && document.activeElement?.tagName === 'BUTTON') document.activeElement.blur(); if (!e.repeat) on.key?.(e.code); ui.keys.add(e.code); });
  addEventListener('keyup', (e) => ui.keys.delete(e.code)); addEventListener('blur', () => ui.keys.clear());
  $('race').onclick = () => on.race(); $('free').onclick = () => on.free(); $('resume').onclick = () => on.resume(); $('quit').onclick = () => on.quit(); $('optNight').onclick = () => on.key('KeyN'); $('optRain').onclick = () => on.key('KeyV'); $('optMusic').onclick = () => on.key('KeyK'); $('carPrev').onclick = () => on.car(-1); $('carNext').onclick = () => on.car(1);
  if (matchMedia('(pointer: coarse)').matches) { document.body.classList.add('touch'); for (const b of document.querySelectorAll('#touch button')) { const k = b.dataset.k, set = (v) => (e) => { e.preventDefault(); ui.touch[k] = v; }; b.onpointerdown = set(1); b.onpointerup = b.onpointercancel = b.onpointerleave = set(0); } }

  // The garage: name, a line about the car, how it compares with the others, and its paints.
  const STATS = [['Top speed', (m) => m.tune.top], ['Power', (m) => m.tune.power], ['Grip', (m) => m.tune.grip], ['Wet grip', (m) => m.tune.grip * m.tune.wet]];
  ui.garage = (m, all, paint) => {
    $('carName').textContent = m.name; $('carText').textContent = m.blurb; $('carNo').textContent = `${all.indexOf(m) + 1} of ${all.length}`;
    $('carStats').replaceChildren(...STATS.flatMap(([label, of]) => { const v = all.map(of), lo = Math.min(...v), hi = Math.max(...v), dt = document.createElement('dt'), dd = document.createElement('dd'), bar = document.createElement('i'); dt.textContent = label; bar.style.width = `${40 + 60 * (of(m) - lo) / (hi - lo)}%`; dd.append(bar); return [dt, dd]; }));
    const row = $('carPaints'), held = [...row.children].indexOf(document.activeElement); row.replaceChildren(...m.paints.map((c, i) => { const b = document.createElement('button'); b.style.background = `#${c.toString(16).padStart(6, '0')}`; b.setAttribute('aria-label', `Paint ${i + 1} of ${m.paints.length}`); b.setAttribute('aria-pressed', i === paint); b.onclick = () => on.paint(i); return b; })); if (held >= 0) row.children[Math.min(held, row.children.length - 1)].focus();
  };
  ui.progress = (k) => { $('load').style.setProperty('--k', k); }; ui.waiting = (v) => document.body.classList.toggle('waiting', v);
  ui.building = (v) => $('garage').classList.toggle('building', v);

  // Gamepads. A DualSense reports the standard layout in current browsers; if one does not, only the controls that
  // sit in the same place in every layout are used. Reading pads can be refused inside some frames.
  const pads = () => { try { return [...(navigator.getGamepads?.() ?? [])].filter((g) => g?.connected); } catch { return []; } };
  let side = 0; const was = new Map(), padMode = (on) => document.body.classList.toggle('pad', on); let stick = 0, buzzAt = 0;
  addEventListener('gamepadconnected', (e) => { padMode(true); ui.toast(/054c|dualsense|dualshock|wireless controller/i.test(e.gamepad.id) ? 'PlayStation controller connected' : 'Controller connected'); });
  addEventListener('gamepaddisconnected', () => { padMode(false); ui.toast('Controller disconnected'); on.padLost?.(); }); addEventListener('keydown', () => padMode(false));
  const ACT = { 1: 'KeyR', 4: 'KeyC', 8: 'KeyH', 9: 'Escape', 11: 'KeyC', 12: 'KeyN', 13: 'KeyV', 14: 'KeyK', 17: 'KeyP' };
  const move = (d) => { const all = [...$('menu').querySelectorAll('button')].filter((b) => b.offsetParent), i = all.indexOf(document.activeElement); all[mod(i < 0 ? 0 : i + d, all.length)]?.focus({ focusVisible: true }); };
  ui.pad = () => {
    for (const g of pads()) {
      const old = was.get(g.index) ?? [], now = g.buttons.map((b) => b.pressed), hit = (k) => now[k] && !old[k], menu = !$('menu').hidden, std = g.mapping === 'standard', y = g.axes[1] ?? 0; was.set(g.index, now); if (now.some(Boolean)) padMode(true);
      if (menu) {
        const s = Math.abs(y) > .55 ? Math.sign(y) : 0; if (s && s !== stick) move(s); stick = s; if (std && hit(12)) move(-1); if (std && hit(13)) move(1);
        const x = g.axes[0] ?? 0, q = Math.abs(x) > .6 ? Math.sign(x) : 0, lr = std && hit(14) ? -1 : std && hit(15) ? 1 : q !== side ? q : 0; side = q; if (lr) { if ($('menu').classList.contains('paused')) move(lr); else on.car(lr); } if (!$('menu').classList.contains('paused') && hit(4)) on.key('KeyC'); if (!$('menu').classList.contains('paused') && hit(5)) { const l = [...$('maps').children], n = l.findIndex((b) => b.getAttribute('aria-pressed') === 'true'); on.map(l[(n + 1) % l.length].dataset.id); }
        if (hit(std ? 0 : 1)) { const b = document.activeElement; if (b?.tagName === 'BUTTON' && $('menu').contains(b)) b.click(); } else if (hit(9)) { if ($('menu').classList.contains('paused')) on.key('Escape'); else $('race').click(); } else if (std && hit(1) && $('menu').classList.contains('paused')) on.key('Escape');
      } else if (!$('photo').hidden && std && hit(1)) on.key('KeyP'); else for (const [k, c] of Object.entries(ACT)) if (hit(+k) && (std || +k === 4 || +k === 9)) { on.key(c); break; }
    }
  };
  // Rumble: big and small motor, 0..1. Called every frame; sent at most every 70 ms unless it is a knock.
  ui.rumble = (big, small, knock = false) => {
    const t = performance.now(); if (!knock && t < buzzAt) return; if (big < .02 && small < .02) return; buzzAt = t + (knock ? 220 : 70);
    for (const g of pads()) { try { g.vibrationActuator?.playEffect?.('dual-rumble', { startDelay: 0, duration: knock ? 240 : 110, strongMagnitude: clamp(big), weakMagnitude: clamp(small) })?.catch?.(() => {}); } catch { /* no motors */ } }
  };

  ui.input = () => {
    const h = (...c) => (c.some((k) => ui.keys.has(k)) ? 1 : 0), t = ui.touch, i = { steer: h('KeyA', 'ArrowLeft') - h('KeyD', 'ArrowRight') + (t.left | 0) - (t.right | 0), throttle: h('KeyW', 'ArrowUp') || (t.gas | 0), brake: h('KeyS', 'ArrowDown') || (t.brake | 0), handbrake: !!h('Space'), nitro: !!(h('ShiftLeft', 'ShiftRight', 'KeyE') || t.nitro), back: !!h('KeyQ') };
    for (const g of pads()) {
      const b = (k) => g.buttons[k]?.pressed, v = (k) => g.buttons[k]?.value ?? 0, x = g.axes[0] ?? 0, std = g.mapping === 'standard';
      if (Math.abs(x) > .08) i.steer = -Math.sign(x) * ((Math.abs(x) - .08) / .92) ** 1.45; i.throttle = Math.max(i.throttle, v(7)); i.brake = Math.max(i.brake, v(6)); i.nitro ||= b(5);
      if (std) { i.handbrake ||= b(0); i.nitro ||= b(2); i.back ||= b(3) || b(10); i.lookX = g.axes[2]; i.lookY = g.axes[3]; } else i.handbrake ||= b(1);
    }
    return i;
  };

  // The map is drawn once per circuit; only the dots move.
  const map = $('map'), g = map.getContext('2d'); let X, Y, path; ui.track = () => { const pts = []; let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (let s = 0; s < LENGTH; s += 12) { const f = at(s); pts.push([f.x, f.z]); x0 = Math.min(x0, f.x); x1 = Math.max(x1, f.x); z0 = Math.min(z0, f.z); z1 = Math.max(z1, f.z); }
  const k = 212 / Math.max(x1 - x0, z1 - z0); X = (x) => 120 - (x - (x0 + x1) / 2) * k; Y = (z) => 120 - (z - (z0 + z1) / 2) * k; path = new Path2D(); pts.forEach((p, i) => path[i ? 'lineTo' : 'moveTo'](X(p[0]), Y(p[1]))); path.closePath(); }; ui.track();
  // The choice of circuit: each button shows the shape of its road.
  { const NS = 'http://www.w3.org/2000/svg'; $('maps').replaceChildren(...MAP_LIST.map((m, i) => { const b = document.createElement('button'), v = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path'), q = m.road, n = q.length, xs = q.map((c) => -c[0]), zs = q.map((c) => -c[2]), cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2, k = 88 / Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)), P = (j) => [(xs[j % n] - cx) * k, (zs[j % n] - cz) * k], mid = (j) => { const a = P(j), c = P(j + 1); return `${((a[0] + c[0]) / 2).toFixed(1)} ${((a[1] + c[1]) / 2).toFixed(1)}`; };
    p.setAttribute('d', `M${mid(0)}` + q.map((_, j) => `Q${P(j + 1).map((w) => w.toFixed(1)).join(' ')} ${mid(j + 1)}`).join('')); v.setAttribute('viewBox', '-50 -50 100 100'); v.setAttribute('aria-hidden', 'true'); v.append(p); const t = document.createElement('b'), d = document.createElement('small'); t.textContent = m.name; d.textContent = m.place; b.append(v, t, d); b.dataset.id = m.id; b.onclick = () => on.map(m.id); return b; })); }
  ui.map = (m) => { for (const b of $('maps').children) b.setAttribute('aria-pressed', b.dataset.id === m.id); $('optRain').textContent = m.id === 'alpine' ? 'Snow' : 'Rain'; };
  ui.loading = (text) => { $('load').classList.remove('done'); $('load').querySelector('span').textContent = text; ui.progress(0); };
  const dot = (x, z, r, c) => { g.beginPath(); g.arc(X(x), Y(z), r, 0, 7); g.fillStyle = c; g.fill(); g.lineWidth = 2; g.strokeStyle = 'rgba(0,0,0,.6)'; g.stroke(); };
  // The gauge: a chrome-rimmed rev counter with a sweeping needle, and the nitro level as an arc outside it.
  const gc = $('gauge'), c = gc.getContext('2d'), S = 560, mid = 280, A0 = Math.PI * .75, AR = Math.PI * 1.36, ang = (v) => A0 + AR * v, face = document.createElement('canvas'); gc.width = gc.height = face.width = face.height = S; let needle = 0, shown = 0;
  const ray = (q, a, r0, r1) => { q.beginPath(); q.moveTo(mid + Math.cos(a) * r0, mid + Math.sin(a) * r0); q.lineTo(mid + Math.cos(a) * r1, mid + Math.sin(a) * r1); q.stroke(); };
  const drawFace = () => { const q = face.getContext('2d'); q.clearRect(0, 0, S, S); let g0 = q.createRadialGradient(mid, mid - 40, 30, mid, mid, 236); g0.addColorStop(0, 'rgba(32,42,58,.90)'); g0.addColorStop(.75, 'rgba(12,17,26,.92)'); g0.addColorStop(1, 'rgba(6,9,14,.95)'); q.fillStyle = g0; q.beginPath(); q.arc(mid, mid, 232, 0, 7); q.fill();
    g0 = q.createLinearGradient(60, 40, 480, 520); for (const [k2, v] of [[0, '#f2f5f8'], [.28, '#7d8894'], [.5, '#e4e9ee'], [.72, '#4b545f'], [1, '#b7c0ca']]) g0.addColorStop(k2, v); q.strokeStyle = g0; q.lineWidth = 11; q.beginPath(); q.arc(mid, mid, 232, 0, 7); q.stroke(); q.strokeStyle = 'rgba(0,0,0,.6)'; q.lineWidth = 3; q.beginPath(); q.arc(mid, mid, 225, 0, 7); q.stroke();
    q.strokeStyle = '#d8232a'; q.lineWidth = 15; q.beginPath(); q.arc(mid, mid, 207, ang(.875), ang(1)); q.stroke();
    for (let i = 0; i <= 40; i++) { const v = i / 40, big = i % 5 === 0; q.strokeStyle = v > .874 ? '#ffb3ab' : big ? '#f4f6f5' : 'rgba(244,246,245,.5)'; q.lineWidth = big ? 6 : 2.5; ray(q, ang(v), big ? 186 : 199, 215); } q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = '600 38px "Saira Condensed", sans-serif'; for (let i = 0; i <= 8; i++) { q.fillStyle = i >= 7 ? '#ff6a60' : '#f4f6f5'; const a = ang(i / 8); q.fillText(i, mid + Math.cos(a) * 160, mid + Math.sin(a) * 160); } q.font = '600 19px "Saira Condensed", sans-serif'; q.fillStyle = 'rgba(244,246,245,.6)'; q.fillText('x1000 rpm', mid, mid - 92); q.fillText('km/h', mid, mid + 168); }; drawFace(); document.fonts?.load('600 38px "Saira Condensed"').then(() => document.fonts.load('800 38px "Saira Condensed"')).then(drawFace).catch(() => {});
  function gauge(p, dt) {
    needle += (clamp(p.rpm, 0, 1.03) - needle) * (1 - Math.exp(-22 * dt)); shown += (p.nitro - shown) * (1 - Math.exp(-14 * dt)); c.clearRect(0, 0, S, S); c.drawImage(face, 0, 0); c.lineCap = 'round';
    const N0 = Math.PI * .80, NR = Math.PI * 1.4, hot = p.boost > .1; c.strokeStyle = 'rgba(8,12,18,.72)'; c.lineWidth = 20; c.beginPath(); c.arc(mid, mid, 260, N0, N0 + NR); c.stroke(); if (shown > .01) { c.shadowColor = '#2f8dff'; c.shadowBlur = hot ? 26 : 10; c.strokeStyle = hot ? '#dff0ff' : '#2f8dff'; c.lineWidth = 12; c.beginPath(); c.arc(mid, mid, 260, N0, N0 + NR * shown); c.stroke(); c.shadowBlur = 0; }
    const a = ang(needle + (needle > .97 ? Math.random() * .008 : 0)), ca = Math.cos(a), sa = Math.sin(a), red = needle > .875; c.shadowColor = '#ff3a20'; c.shadowBlur = 16; c.fillStyle = '#ff4a30'; c.beginPath(); c.moveTo(mid + ca * 211, mid + sa * 211); c.lineTo(mid - sa * 7 + ca * 74, mid + ca * 7 + sa * 74); c.lineTo(mid + sa * 7 + ca * 74, mid - ca * 7 + sa * 74); c.fill(); c.shadowBlur = 0;
    c.fillStyle = '#0a0f17'; c.beginPath(); c.arc(mid, mid - 8, 72, 0, 7); c.fill(); c.strokeStyle = red ? '#ff4a30' : 'rgba(244,246,245,.28)'; c.lineWidth = 4; c.stroke(); c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = red ? '#ff6a50' : '#fff'; c.font = '800 112px "Saira Condensed", sans-serif'; c.fillText(p.u < -.5 ? 'R' : p.gear, mid, mid - 2); c.fillStyle = '#fff'; c.font = '800 96px "Saira Condensed", sans-serif'; c.fillText(Math.round(Math.abs(p.u) * 3.6), mid, mid + 116);
  }
  ui.hud = (p, rivals, race, dt = .016) => {
    gauge(p, dt); const e = $('gain'); if (e.dataset.v !== ui.gain) { e.dataset.v = ui.gain; if (ui.gain) e.textContent = `${ui.gain}, nitro filling`; e.classList.toggle('on', !!ui.gain); } $('edge').style.opacity = p.boost * .8;
    g.clearRect(0, 0, 240, 240); g.lineJoin = 'round'; g.strokeStyle = 'rgba(0,0,0,.5)'; g.lineWidth = 12; g.stroke(path); g.strokeStyle = '#fbf4ea'; g.lineWidth = 5; g.stroke(path); for (const r of rivals) if (r.root.visible) dot(r.x, r.z, 6, r.colour); dot(p.x, p.z, 9, '#f7c21a');
    $('place').hidden = !race.on; $('laps').hidden = !race.on; if (race.on) { $('pos').textContent = race.pos; $('posOf').textContent = `of ${rivals.length + 1}`; $('lap').textContent = `Lap ${clamp(race.lap, 1, race.laps)} of ${race.laps}`; $('time').textContent = clock(race.time); $('best').textContent = race.best ? `Best ${clock(race.best)}` : ''; }
  };
  let toastT = 0; ui.toast = (t) => { const e = $('toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove('on'), 1600); };
  ui.count = (t) => { $('count').textContent = t; };
  ui.state = (s, text) => { const menu = s === 'menu' || s === 'pause'; $('menu').hidden = !menu; $('menu').classList.toggle('paused', s === 'pause'); $('title').textContent = s === 'pause' ? 'Paused' : 'Coast Run'; if (menu) document.exitPointerLock?.(); document.body.classList.toggle('driving', s === 'drive'); $('hud').hidden = s !== 'drive'; $('photo').hidden = s !== 'photo'; $('touch').hidden = s !== 'drive' || !document.body.classList.contains('touch'); if (text) $('menuText').textContent = text; if (menu) $(s === 'menu' ? 'race' : 'resume').focus({ preventScroll: true }); else document.activeElement?.blur(); };
  ui.mode = (n, r) => { $('optNight').textContent = { day: 'Day', sunset: 'Sunset', night: 'Night' }[n]; $('optRain').setAttribute('aria-pressed', r); };
  ui.music = (v) => $('optMusic').setAttribute('aria-pressed', v);
  ui.loaded = () => $('load').classList.add('done'); ui.toggleHint = () => { $('photo').hidden = !$('photo').hidden; };

  // Picture settings.
  const names = { exposure: 'Exposure', contrast: 'Contrast', teal: 'Teal in shadows', orange: 'Orange in highlights', saturation: 'Saturation', vignette: 'Vignette', grain: 'Film grain', bloom: 'Bloom', blur: 'Motion blur', shafts: 'Light shafts', occlusion: 'Ambient occlusion' };
  ui.buildPanel = (post, apply) => {
    const el = $('panel'), sync = []; el.innerHTML = '<h2>Picture settings</h2>';
    { const l = document.createElement('label'), o = document.createElement('output'), m = document.createElement('input'); m.type = 'range'; m.min = .2; m.max = 2.5; m.step = .05; m.value = 1; o.textContent = '1.0'; l.append('Mouse look speed', o, m); el.append(l); m.oninput = () => { ui.sens = +m.value; o.textContent = ui.sens.toFixed(1); }; }
    const row = document.createElement('div'); row.className = 'row'; el.append(row); for (const [k, label] of [['grade', 'Grade'], ['blur', 'Blur'], ['bloom', 'Bloom'], ['rays', 'Shafts'], ['ao', 'AO']]) { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { post.flags[k] = !post.flags[k]; ui.syncPanel(); }; row.append(b); sync.push(() => b.setAttribute('aria-pressed', post.flags[k])); }
    const pick = (label, opts, get, put) => { const l = document.createElement('label'), s = document.createElement('select'); l.append(label, s); for (const [v, t] of opts) s.add(new Option(t, v)); s.onchange = () => { put(+s.value); s.blur(); }; sync.push(() => { s.value = get(); }); el.append(l); };
    pick('Tone curve', [[0, 'ACES'], [1, 'AgX']], () => post.set.tonemap, (v) => { post.set.tonemap = v; });
    pick('Resolution', [[0, 'Auto'], [.5, '50%'], [.75, '75%'], [1, '100%'], [1.5, '150%'], [2, '200%']], () => (apply.auto ? 0 : post.Q.pixelRatio), (v) => apply.resolution(v));
    for (const [k, [, a, b]] of Object.entries(SETTINGS)) { const l = document.createElement('label'), o = document.createElement('output'), r = document.createElement('input'); r.type = 'range'; r.min = a; r.max = b; r.step = (b - a) / 200; l.append(names[k], o, r); el.append(l); r.oninput = () => { post.set[k] = +r.value; o.textContent = (+r.value).toFixed(2); }; sync.push(() => { r.value = post.set[k]; o.textContent = post.set[k].toFixed(2); }); }
    const d = document.createElement('div'); d.className = 'row'; const rb = document.createElement('button'); rb.textContent = 'Reset'; rb.onclick = () => { for (const k in SETTINGS) post.set[k] = SETTINGS[k][0]; post.set.tonemap = 0; ui.syncPanel(); }; d.append(rb); el.append(d);
    ui.syncPanel = () => sync.forEach((f) => f()); ui.syncPanel();
  };
  ui.togglePanel = () => { $('panel').hidden = !$('panel').hidden; };
  ui.perf = (text) => { $('perf').hidden = text === null; if (text !== null) $('perf').textContent = text; };
  return ui;
}
export const wrapGap = (a, b) => mod(a - b + LENGTH / 2, LENGTH) - LENGTH / 2;
