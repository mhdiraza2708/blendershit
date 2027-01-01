// The soundtrack, played by code note by note: a calm menu theme, two driving tracks that take turns, and a victory theme.
const hz = (m) => 440 * 2 ** ((m - 69) / 12);
// Chords are [bass note, notes]. Leads are bar -> [step, note, length], sixteen steps to a bar.
const Am = [45, [57, 60, 64, 71]], F = [41, [57, 60, 65, 67]], C = [48, [55, 60, 64, 67]], G = [43, [55, 59, 62, 69]], Dm = [50, [57, 62, 65, 69]], E7 = [40, [56, 59, 64, 68]];
const Em = [40, [55, 59, 64, 66]], C2 = [48, [55, 60, 64, 71]], D = [50, [57, 62, 66, 69]], B7 = [47, [57, 59, 63, 66]], A = [45, [57, 61, 64, 69]], Bm = [47, [54, 59, 62, 66]], Gj = [43, [54, 59, 62, 66]], Dj = [38, [57, 61, 66, 69]], Bm7 = [47, [57, 62, 66, 69]], Em9 = [40, [55, 62, 66, 71]], A7s = [45, [55, 62, 64, 69]];
export const SONGS = {
  menu: { kit: 'menu', bpm: 82, level: 1.5, bars: [Dj, Bm7, Gj, A7s, Dj, Bm7, Em9, A7s, Gj, A7s, Bm7, Dj, Gj, Em9, A7s, A7s], arp: [0, -1, 2, -1, 3, -1, 1, -1, 2, -1, 3, -1, 1, -1, 2, 3],
    lead: { 0: [[4, 78, 4], [8, 81, 6]], 1: [[2, 78, 4], [8, 74, 8]], 2: [[4, 74, 4], [8, 78, 4], [12, 76, 4]], 3: [[0, 76, 10]], 4: [[4, 81, 4], [8, 85, 6]], 5: [[2, 81, 4], [8, 78, 8]], 6: [[4, 79, 4], [8, 78, 4], [12, 74, 4]], 7: [[0, 76, 12]], 10: [[4, 74, 4], [8, 78, 8]], 11: [[4, 81, 12]], 13: [[4, 79, 4], [8, 78, 8]], 14: [[0, 76, 12]] } },
  drive1: { kit: 'drive', bpm: 106, level: 1, next: 'drive2', bars: [Am, Am, F, F, C, C, G, G, Dm, Dm, F, F, Am, G, F, E7], arp: [0, 2, 1, 3, 2, 0, 3, 1, 0, 2, 3, 1, 2, 3, 1, 2],
    lead: { 8: [[0, 77, 6], [6, 76, 4], [10, 74, 6]], 9: [[0, 69, 8], [10, 72, 3], [13, 74, 3]], 10: [[0, 72, 6], [6, 69, 10]], 11: [[4, 72, 4], [8, 74, 4], [12, 76, 4]], 12: [[0, 76, 10], [10, 72, 6]], 13: [[0, 74, 10], [10, 71, 6]], 14: [[0, 72, 6], [6, 69, 6], [12, 65, 4]], 15: [[0, 68, 8], [8, 71, 8]] } },
  drive2: { kit: 'drive', bpm: 118, level: 1, next: 'drive1', bars: [Em, C2, G, D, Em, C2, Am, B7, Em, C2, G, D, C2, D, Em, B7], arp: [3, 0, 2, 0, 3, 1, 2, 1, 3, 0, 2, 0, 1, 2, 3, 2],
    lead: { 4: [[0, 71, 3], [3, 74, 3], [6, 76, 10]], 5: [[0, 79, 6], [6, 76, 10]], 6: [[0, 72, 6], [6, 76, 6], [12, 74, 4]], 7: [[0, 75, 8], [8, 71, 8]], 8: [[0, 76, 6], [6, 79, 6], [12, 78, 4]], 9: [[0, 76, 12], [12, 74, 4]], 10: [[0, 74, 6], [6, 71, 6], [12, 74, 4]], 11: [[0, 78, 12]], 12: [[0, 79, 6], [6, 76, 6], [12, 79, 4]], 13: [[0, 81, 6], [6, 78, 10]], 14: [[0, 83, 12], [12, 81, 4]], 15: [[0, 78, 8], [8, 75, 8]] } },
  // Four bars of fanfare once, then the party part repeats.
  win: { kit: 'win', bpm: 126, level: 1, loopFrom: 4, bars: [D, G, A, D, D, A, Bm, G, D, A, G, A], arp: [0, 1, 2, 3, 1, 2, 3, 2, 0, 1, 2, 3, 3, 2, 1, 2],
    lead: { 0: [[0, 69, 2], [2, 74, 2], [4, 78, 2], [6, 81, 9]], 1: [[0, 79, 3], [3, 78, 3], [6, 79, 2], [8, 83, 8]], 2: [[0, 81, 3], [3, 79, 3], [6, 76, 2], [8, 73, 4], [12, 76, 4]], 3: [[0, 74, 4], [4, 78, 4], [8, 81, 8]], 4: [[0, 78, 4], [4, 81, 4], [8, 86, 6], [14, 85, 2]], 5: [[0, 81, 6], [6, 76, 4], [10, 81, 6]], 6: [[0, 83, 4], [4, 78, 4], [8, 74, 8]], 7: [[0, 79, 6], [6, 78, 4], [10, 74, 6]], 8: [[0, 78, 4], [4, 81, 4], [8, 86, 8]], 9: [[0, 88, 6], [6, 85, 4], [10, 81, 6]], 10: [[0, 83, 6], [6, 86, 6], [12, 83, 4]], 11: [[0, 85, 8], [8, 81, 8]] } },
};

export function createMusic(ctx, dest, noise) {
  const bus = ctx.createGain(); bus.gain.value = 0; bus.connect(dest);
  const m = { heat: .4, bus, scene: '', song: '', step: 0 }; let deck = null, lastT = 0, drive = 'drive2';
  // Each song gets its own output, so a change of scene can fade the old one while the new one starts.
  function load(name, at = ctx.currentTime + .08) {
    const S = SONGS[name], now = ctx.currentTime, st = 60 / S.bpm / 4; if (deck) { const o = deck.out; o.gain.setTargetAtTime(0, now, .14); setTimeout(() => o.disconnect(), 2500); }
    const out = ctx.createGain(), duck = ctx.createGain(), tone = ctx.createBiquadFilter(), echo = ctx.createDelay(1), fb = ctx.createGain(), wet = ctx.createGain(), dull = ctx.createBiquadFilter();
    out.gain.value = S.level; tone.type = 'lowpass'; tone.frequency.value = 9000; tone.Q.value = .5; echo.delayTime.value = st * 3; fb.gain.value = .36; wet.gain.value = .34; dull.type = 'lowpass'; dull.frequency.value = 2600;
    duck.connect(tone).connect(out).connect(bus); echo.connect(dull).connect(fb).connect(echo); dull.connect(wet).connect(duck); deck = { S, st, out, duck, tone, echo, next: at }; m.song = name; m.step = 0;
  }
  function note(t, type, f, len, vol, { cut = 0, sweep = 0, q = 1, attack = .005, release = .06, detune = 0, send = 0, drum = false } = {}) {
    const o = ctx.createOscillator(), g = ctx.createGain(), end = t + Math.max(attack, len); o.type = type; o.frequency.value = f; o.detune.value = detune;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + attack); g.gain.setValueAtTime(vol, end); g.gain.linearRampToValueAtTime(0, end + release);
    if (cut) { const b = ctx.createBiquadFilter(); b.type = 'lowpass'; b.Q.value = q; b.frequency.setValueAtTime(cut + sweep, t); b.frequency.exponentialRampToValueAtTime(cut, t + Math.max(.06, len)); o.connect(b).connect(g); } else o.connect(g);
    g.connect(drum ? deck.out : deck.duck); if (send) { const s = ctx.createGain(); s.gain.value = send; g.connect(s).connect(deck.echo); } o.start(t); o.stop(end + release + .02); return o;
  }
  // A struck, ringing tone for the menu: soft attack, long natural fade.
  function bell(t, f, len, vol, send = .5) { for (const [k, v] of [[1, 1], [2, .28], [3.01, .08]]) { const o = ctx.createOscillator(), g = ctx.createGain(), s = ctx.createGain(); o.frequency.value = f * k; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol * v, t + .008); g.gain.exponentialRampToValueAtTime(.0004, t + len / k ** .4); s.gain.value = send; o.connect(g).connect(deck.duck); g.connect(s).connect(deck.echo); o.start(t); o.stop(t + len + .05); } }
  function hit(t, type, f, len, vol) { const s = ctx.createBufferSource(), b = ctx.createBiquadFilter(), g = ctx.createGain(); s.buffer = noise; b.type = type; b.frequency.value = f; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.001, t + len); s.connect(b).connect(g).connect(deck.out); s.start(t, (t * 7.3) % 1.5); s.stop(t + len + .02); }
  function kick(t, vol) { const o = note(t, 'sine', 48, .16, vol, { drum: true, attack: .002, release: .12 }), d = deck.duck.gain; o.frequency.setValueAtTime(155, t); o.frequency.exponentialRampToValueAtTime(46, t + .09); d.setValueAtTime(.45, t); d.linearRampToValueAtTime(1, t + deck.st * 3); }
  const snare = (t, v) => { hit(t, 'bandpass', 1900, .20, v); note(t, 'triangle', 190, .05, v * .5, { drum: true }); };
  const KITS = {
    menu(t, bar, s, [root, chord], lead, st, arp) {
      if (s === 0) { for (const k of chord) for (const d of [-6, 6]) note(t, 'triangle', hz(k), st * 15, .034, { cut: 1100, attack: .5, release: .6, detune: d }); note(t, 'sine', hz(root > 44 ? root - 12 : root), st * 10, .14, { attack: .03, release: .5 }); }
      if (arp >= 0) bell(t, hz(chord[arp] + 12), 1.1, .040); for (const [k, len] of lead) bell(t, hz(k), st * len + .9, .105, .7);
      if (bar >= 4) { if (s === 0 || s === 10) kick(t, .26); if (s === 8) hit(t, 'bandpass', 2400, .12, .075); if (s % 4 === 2) hit(t, 'highpass', 9000, .05, .028); }
    },
    drive(t, bar, s, [root, chord], lead, st, arp) {
      const h = m.heat; if (s === 0) for (const k of chord) for (const d of [-9, 8]) note(t, 'sawtooth', hz(k), st * 15, .026, { cut: 700 + h * 900, sweep: 300, attack: .25, release: .35, detune: d });
      note(t, 'square', hz(chord[arp] + 12), st * .55, .030 + .018 * h, { cut: 1100 + h * 2400, sweep: 900, q: 3, send: .5 });
      if (s % 2 === 0) { const f = hz(root - (root > 44 ? 12 : 0) + (s === 14 ? 12 : 0)); note(t, 'sawtooth', f, st * 1.3, .20, { cut: 240 + h * 420, sweep: 700, q: 4 }); note(t, 'sine', f, st * 1.5, .16); }
      if (s % 4 === 0) kick(t, .62); if (s === 4 || s === 12) snare(t, .42); if (s % 4 === 2) hit(t, 'highpass', 8200, .09, .15); if (h > .65 && s % 2 === 1) hit(t, 'highpass', 9500, .035, .07);
      if (bar % 8 === 7 && s > 11) hit(t, 'bandpass', 900 + s * 90, .10, .30);
      for (const [k, len] of lead) for (const d of [-7, 7]) note(t, 'sawtooth', hz(k), st * len * .9, .050, { cut: 1500 + h * 1500, sweep: 800, attack: .02, release: .18, detune: d, send: .6 });
    },
    win(t, bar, s, [root, chord], lead, st, arp) {
      const fan = bar < 4, f = hz(root > 44 ? root - 12 : root); for (const [k, len] of lead) for (const [o, v] of [[0, .062], [-12, .040], [chord.includes(k - 5) ? -5 : 0, .030]]) for (const d of [-8, 8]) note(t, 'sawtooth', hz(k + o), st * len * .88, v, { cut: 2100, sweep: 2600, attack: .018, release: .12, detune: d, send: .35 });
      if (fan) { if (s === 0) { for (const k of chord) note(t, 'sawtooth', hz(k), st * 14, .050, { cut: 1500, sweep: 1200, attack: .03, release: .3 }); note(t, 'sine', f, st * 14, .26); hit(t, 'highpass', 5200, 1.1, .22); kick(t, .6); } if (s === 8) kick(t, .5); if (bar === 3 && s > 7) snare(t, .14 + (s - 8) * .035); return; }
      if (s % 4 === 2) for (const k of chord) note(t, 'sawtooth', hz(k + 12), st * 1.1, .034, { cut: 2400, sweep: 1500 }); note(t, 'square', hz(chord[arp] + 24), st * .45, .017, { cut: 4200, send: .5 });
      if (s % 2 === 0) { note(t, 'sawtooth', f * (s % 4 ? 2 : 1), st * 1.2, .16, { cut: 520, sweep: 900, q: 3 }); note(t, 'sine', f, st * 1.4, .16); } if (s % 4 === 0) kick(t, .62); if (s === 4 || s === 12) { snare(t, .36); hit(t + .012, 'bandpass', 1300, .16, .26); } if (s % 4 === 2) hit(t, 'highpass', 8200, .10, .17); if (s === 0 && (bar === 4 || bar === 8)) hit(t, 'highpass', 5200, 1.3, .22);
    },
  };
  m.cue = (scene) => { if (scene === m.scene) return; m.scene = scene; if (scene === 'drive') { m.heat = .45; drive = SONGS[drive].next; load(drive); } else load(scene); };
  // Called often; books notes a little ahead so timing does not depend on the frame rate. After a long pause it picks up from now.
  m.run = (ahead = .5) => {
    if (!deck) return; const now = ctx.currentTime; if (deck.next < now) deck.next = now + .05;
    while (deck.next < now + ahead) {
      const { S, st } = deck, B = S.bars.length, from = S.loopFrom ?? 0; let bar = Math.floor(m.step / 16); const s = m.step % 16, turn = Math.floor(bar / B);
      if (S.next && turn >= 2) { drive = S.next; load(drive, deck.next); continue; } if (bar >= B) bar = from + (bar - from) % (B - from);
      KITS[S.kit](deck.next, bar, s, S.bars[bar], (S.lead[bar] ?? []).filter((n) => n[0] === s).map((n) => [n[1], n[2]]), st, S.arp[s]); m.step++; deck.next += st;
    }
  };
  // heat: 0..1 with speed. Paused, the song carries on quietly behind a dull filter.
  m.set = (on, heat, paused = false) => { const t = ctx.currentTime, k = 1 - Math.exp(-Math.min(.5, t - lastT) / .9); lastT = t; m.heat += (heat - m.heat) * k; bus.gain.setTargetAtTime(on ? (paused ? .45 : 1) : 0, t, .15); deck?.tone.frequency.setTargetAtTime(paused ? 700 : deck.S.kit === 'drive' ? 3500 + 11000 * m.heat : 12000, t, .2); };
  return m;
}
