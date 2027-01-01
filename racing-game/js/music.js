// The soundtrack: a synthwave loop played by code, note by note. Layers join as the car speeds up.
const BPM = 106, STEP = 60 / BPM / 4, hz = (m) => 440 * 2 ** ((m - 69) / 12);
// Sixteen bars: [bass note, chord notes]. A minor, with a lift to E at the end that leads back round.
const Am = [45, [57, 60, 64, 71]], F = [41, [57, 60, 65, 67]], C = [48, [55, 60, 64, 67]], G = [43, [55, 59, 62, 69]], Dm = [50, [57, 62, 65, 69]], E7 = [40, [56, 59, 64, 68]];
const SONG = [Am, Am, F, F, C, C, G, G, Dm, Dm, F, F, Am, G, F, E7];
const ARP = [0, 2, 1, 3, 2, 0, 3, 1, 0, 2, 3, 1, 2, 3, 1, 2];
// Lead line over the second half: bar -> [step, note, length in steps].
const LEAD = { 8: [[0, 77, 6], [6, 76, 4], [10, 74, 6]], 9: [[0, 69, 8], [10, 72, 3], [13, 74, 3]], 10: [[0, 72, 6], [6, 69, 10]], 11: [[4, 72, 4], [8, 74, 4], [12, 76, 4]], 12: [[0, 76, 10], [10, 72, 6]], 13: [[0, 74, 10], [10, 71, 6]], 14: [[0, 72, 6], [6, 69, 6], [12, 65, 4]], 15: [[0, 68, 8], [8, 71, 8]] };

export function createMusic(ctx, dest, noise) {
  const bus = ctx.createGain(), duck = ctx.createGain(), tone = ctx.createBiquadFilter(), echo = ctx.createDelay(1), fb = ctx.createGain(), wet = ctx.createGain(), damp = ctx.createBiquadFilter();
  bus.gain.value = 0; tone.type = 'lowpass'; tone.frequency.value = 900; tone.Q.value = .5; echo.delayTime.value = STEP * 3; fb.gain.value = .36; wet.gain.value = .34; damp.type = 'lowpass'; damp.frequency.value = 2600;
  duck.connect(tone).connect(bus).connect(dest); echo.connect(damp).connect(fb).connect(echo); damp.connect(wet).connect(duck);
  const m = { level: .44, heat: 0, bus, step: 0, next: 0 };
  function note(t, type, f, len, vol, { cut = 0, sweep = 0, q = 1, attack = .005, release = .06, detune = 0, send = 0, to = duck } = {}) {
    const o = ctx.createOscillator(), g = ctx.createGain(); o.type = type; o.frequency.value = f; o.detune.value = detune;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + attack); g.gain.setValueAtTime(vol, t + Math.max(attack, len)); g.gain.linearRampToValueAtTime(0, t + Math.max(attack, len) + release);
    if (cut) { const b = ctx.createBiquadFilter(); b.type = 'lowpass'; b.Q.value = q; b.frequency.setValueAtTime(cut + sweep, t); b.frequency.exponentialRampToValueAtTime(cut, t + Math.max(.06, len)); o.connect(b).connect(g); } else o.connect(g);
    g.connect(to); if (send) { const s = ctx.createGain(); s.gain.value = send; g.connect(s).connect(echo); } o.start(t); o.stop(t + Math.max(attack, len) + release + .02); return o;
  }
  function hit(t, type, f, len, vol) { const s = ctx.createBufferSource(), b = ctx.createBiquadFilter(), g = ctx.createGain(); s.buffer = noise; b.type = type; b.frequency.value = f; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.001, t + len); s.connect(b).connect(g).connect(bus); s.start(t, (t * 7.3) % 1.5); s.stop(t + len + .02); }
  function play(n, t) {
    const bar = Math.floor(n / 16) % 16, s = n % 16, [root, chord] = SONG[bar], h = m.heat;
    if (s === 0) for (const k of chord) for (const d of [-9, 8]) note(t, 'sawtooth', hz(k), STEP * 15, .026, { cut: 700 + h * 900, sweep: 300, attack: .25, release: .35, detune: d });
    note(t, 'square', hz(chord[ARP[s]] + 12), STEP * .55, .030 + .018 * h, { cut: 1100 + h * 2400, sweep: 900, q: 3, send: .5 });
    if (h > .18 && s % 2 === 0) { const f = hz(root - (root > 44 ? 12 : 0) + (s === 14 ? 12 : 0)); note(t, 'sawtooth', f, STEP * 1.3, .20, { cut: 240 + h * 420, sweep: 700, q: 4 }); note(t, 'sine', f, STEP * 1.5, .16); }
    if (h > .32 && s % 4 === 0) { const o = note(t, 'sine', 48, .16, .62, { to: bus, attack: .002, release: .12 }); o.frequency.setValueAtTime(155, t); o.frequency.exponentialRampToValueAtTime(46, t + .09); duck.gain.cancelScheduledValues(t); duck.gain.setValueAtTime(.42, t); duck.gain.linearRampToValueAtTime(1, t + STEP * 3); }
    if (h > .45 && (s === 4 || s === 12)) { hit(t, 'bandpass', 1900, .20, .42); note(t, 'triangle', 190, .05, .20, { to: bus }); }
    if (h > .38 && s % 4 === 2) hit(t, 'highpass', 8200, .09, .15); if (h > .65 && s % 2 === 1) hit(t, 'highpass', 9500, .035, .07);
    if (h > .45 && bar === 15 && s > 11) hit(t, 'bandpass', 900 + s * 90, .10, .30);
    if (h > .30) for (const [at, k, len] of LEAD[bar] ?? []) if (at === s) for (const d of [-7, 7]) note(t, 'sawtooth', hz(k), STEP * len * .9, .045, { cut: 1500 + h * 1500, sweep: 800, attack: .02, release: .18, detune: d, send: .6 });
  }
  // Called often; books notes a little ahead so timing does not depend on the frame rate. After a long pause it picks up from now.
  m.run = (ahead = .25) => { const now = ctx.currentTime; if (m.next < now) m.next = now + .05; while (m.next < now + ahead) { play(m.step++, m.next); m.next += STEP; } };
  // on: audible; drive: 0 in menus, otherwise 0..1 with speed.
  m.set = (on, drive) => { const t = ctx.currentTime; m.heat += (drive - m.heat) * .02; bus.gain.setTargetAtTime(on ? m.level * (drive > 0 ? 1 : 2.4) : 0, t, .25); tone.frequency.setTargetAtTime(drive > 0 ? 2200 + 12000 * m.heat : 1100, t, .3); };
  return m;
}
