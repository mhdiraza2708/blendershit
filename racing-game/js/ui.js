// HUD, menu, picture settings, key presses, gamepad and touch.
import { clamp, mod } from './util.js';
import { at, LENGTH } from './track.js';
import { SETTINGS } from './post.js';

const $ = (id) => document.getElementById(id);
export const clock = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

export function createUI(on) {
  const ui = { keys: new Set(), touch: {} };
  const TYPING = (e) => e.target.matches?.('input, select') && !/^Key[TGBP]$/.test(e.code);
  addEventListener('keydown', (e) => { if (e.ctrlKey || e.metaKey || e.altKey || TYPING(e)) return; if (/^(Arrow|Space)/.test(e.code)) e.preventDefault(); if (e.code === 'Space' && document.activeElement?.tagName === 'BUTTON') document.activeElement.blur(); if (!e.repeat) on.key?.(e.code); ui.keys.add(e.code); });
  addEventListener('keyup', (e) => ui.keys.delete(e.code)); addEventListener('blur', () => ui.keys.clear());
  $('race').onclick = () => on.race(); $('free').onclick = () => on.free(); $('optNight').onclick = () => on.key('KeyN'); $('optRain').onclick = () => on.key('KeyV');
  if (matchMedia('(pointer: coarse)').matches) { document.body.classList.add('touch'); for (const b of document.querySelectorAll('#touch button')) { const k = b.dataset.k, set = (v) => (e) => { e.preventDefault(); ui.touch[k] = v; }; b.onpointerdown = set(1); b.onpointerup = b.onpointercancel = b.onpointerleave = set(0); } }

  ui.input = () => {
    const h = (...c) => (c.some((k) => ui.keys.has(k)) ? 1 : 0), t = ui.touch, i = { steer: h('KeyA', 'ArrowLeft') - h('KeyD', 'ArrowRight') + (t.left | 0) - (t.right | 0), throttle: h('KeyW', 'ArrowUp') || (t.gas | 0), brake: h('KeyS', 'ArrowDown') || (t.brake | 0), handbrake: !!h('Space') };
    for (const g of navigator.getGamepads?.() ?? []) { if (!g || g.mapping !== 'standard') continue; const x = g.axes[0]; if (Math.abs(x) > .09) i.steer = -Math.sign(x) * ((Math.abs(x) - .09) / .91) ** 1.5; i.throttle = Math.max(i.throttle, g.buttons[7].value); i.brake = Math.max(i.brake, g.buttons[6].value); i.handbrake ||= g.buttons[0].pressed; }
    return i;
  };

  // The map is drawn once; only the dots move.
  const map = $('map'), g = map.getContext('2d'), pts = []; let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (let s = 0; s < LENGTH; s += 12) { const f = at(s); pts.push([f.x, f.z]); x0 = Math.min(x0, f.x); x1 = Math.max(x1, f.x); z0 = Math.min(z0, f.z); z1 = Math.max(z1, f.z); }
  const k = 212 / Math.max(x1 - x0, z1 - z0), X = (x) => 120 - (x - (x0 + x1) / 2) * k, Y = (z) => 120 - (z - (z0 + z1) / 2) * k, path = new Path2D(); pts.forEach((p, i) => path[i ? 'lineTo' : 'moveTo'](X(p[0]), Y(p[1]))); path.closePath();
  const dot = (x, z, r, c) => { g.beginPath(); g.arc(X(x), Y(z), r, 0, 7); g.fillStyle = c; g.fill(); g.lineWidth = 2; g.strokeStyle = 'rgba(0,0,0,.6)'; g.stroke(); };
  ui.hud = (p, rivals, race) => {
    $('speed').textContent = Math.round(Math.abs(p.u) * 3.6); $('gear').textContent = p.u < -.5 ? 'R' : p.gear; const b = $('revBar'); b.style.transform = `scaleX(${clamp(p.rpm)})`; b.classList.toggle('red', p.rpm > .93);
    g.clearRect(0, 0, 240, 240); g.lineJoin = 'round'; g.strokeStyle = 'rgba(0,0,0,.5)'; g.lineWidth = 12; g.stroke(path); g.strokeStyle = '#fbf4ea'; g.lineWidth = 5; g.stroke(path); for (const r of rivals) if (r.root.visible) dot(r.x, r.z, 6, r.colour); dot(p.x, p.z, 9, '#ffb15c');
    $('place').hidden = !race.on; $('laps').hidden = !race.on; if (race.on) { $('pos').textContent = race.pos; $('posOf').textContent = `of ${rivals.length + 1}`; $('lap').textContent = `Lap ${clamp(race.lap, 1, race.laps)} of ${race.laps}`; $('time').textContent = clock(race.time); $('best').textContent = race.best ? `Best ${clock(race.best)}` : ''; }
  };
  let toastT = 0; ui.toast = (t) => { const e = $('toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove('on'), 1600); };
  ui.count = (t) => { $('count').textContent = t; };
  ui.state = (s, text) => { $('menu').hidden = s !== 'menu'; $('hud').hidden = s !== 'drive'; $('photo').hidden = s !== 'photo'; $('touch').hidden = s !== 'drive' || !document.body.classList.contains('touch'); if (text) $('menuText').textContent = text; if (s === 'menu') $('race').focus({ preventScroll: true }); else document.activeElement?.blur(); };
  ui.mode = (n, r) => { $('optNight').setAttribute('aria-pressed', n); $('optRain').setAttribute('aria-pressed', r); };
  ui.loaded = () => $('load').classList.add('done'); ui.toggleHint = () => { $('photo').hidden = !$('photo').hidden; };

  // Picture settings.
  const names = { exposure: 'Exposure', contrast: 'Contrast', teal: 'Teal in shadows', orange: 'Orange in highlights', saturation: 'Saturation', vignette: 'Vignette', grain: 'Film grain', bloom: 'Bloom', blur: 'Motion blur', shafts: 'Light shafts', occlusion: 'Ambient occlusion' };
  ui.buildPanel = (post, apply) => {
    const el = $('panel'), sync = []; el.innerHTML = '<h2>Picture settings</h2>';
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
