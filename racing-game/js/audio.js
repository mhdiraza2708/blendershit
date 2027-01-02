// Engine, wind, tyres and rain, all synthesised. Starts on the first key press.
import { clamp, lerp } from './util.js';
import { createMusic } from './music.js';

export function createAudio() {
  let ctx = null, n = null, music = null; const a = { muted: false, music: true, scene: 'menu' }; try { a.music = localStorage.getItem('coast-music') !== 'off'; } catch { /* storage blocked */ }
  a.start = () => {
    if (ctx) { ctx.resume(); return; } const AC = globalThis.AudioContext; if (!AC) return; ctx = new AC();
    const out = ctx.createGain(), comp = ctx.createDynamicsCompressor(); out.gain.value = 0; const top = ctx.createDynamicsCompressor(), tune = ctx.createGain(); top.threshold.value = -5; top.knee.value = 3; top.ratio.value = 18; top.attack.value = .002; top.release.value = .12; top.connect(ctx.destination); tune.gain.value = .62; tune.connect(top); out.connect(comp).connect(top); a.taps = [ctx, tune, comp]; // the music has its own path, so a loud engine cannot push it down
    out.gain.linearRampToValueAtTime(.5, ctx.currentTime + .6);
    const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const noise = (type, f, q) => { const s = ctx.createBufferSource(), b = ctx.createBiquadFilter(), g = ctx.createGain(); s.buffer = buf; s.loop = true; b.type = type; b.frequency.value = f; b.Q.value = q; g.gain.value = 0; s.connect(b).connect(g).connect(out); s.start(Math.random()); s.loopStart = 0; return { b, g }; };
    const lp = ctx.createBiquadFilter(), eg = ctx.createGain(), shape = ctx.createWaveShaper(), curve = new Float32Array(512); for (let i = 0; i < 512; i++) curve[i] = Math.tanh((i / 256 - 1) * 2.4); shape.curve = curve; lp.type = 'lowpass'; lp.Q.value = 1.2; eg.gain.value = 0; lp.connect(shape).connect(eg).connect(out);
    const osc = [[.5, 'sawtooth', .5], [1, 'sawtooth', .34], [1.503, 'square', .10], [2.01, 'sawtooth', .12]].map(([m, t, g]) => { const o = ctx.createOscillator(), v = ctx.createGain(); o.type = t; v.gain.value = g; o.connect(v).connect(lp); o.start(); return { o, m }; });
    n = { out, osc, lp, eg, wind: noise('bandpass', 500, .5), skid: noise('bandpass', 1150, 2.6), road: noise('lowpass', 180, .6), rain: noise('highpass', 2600, .3), jet: noise('bandpass', 720, .7), hiss: noise('highpass', 4200, .5), buf }; music = a.score = createMusic(ctx, tune, buf); setInterval(() => { if (ctx.state === 'running' && a.music && !a.muted) music.run(); }, 50); a.pop = (v, f, len) => { const s = ctx.createBufferSource(), b = ctx.createBiquadFilter(), g = ctx.createGain(), q = ctx.currentTime; s.buffer = buf; b.type = 'lowpass'; b.frequency.setValueAtTime(f, q); b.frequency.exponentialRampToValueAtTime(70, q + len); g.gain.setValueAtTime(v, q); g.gain.exponentialRampToValueAtTime(.001, q + len); s.connect(b).connect(g).connect(out); s.start(q, Math.random()); s.stop(q + len); };
  };
  a.update = (p, o) => {
    if (!n) return; const t = ctx.currentTime, set = (x, v, k = .05) => x.setTargetAtTime(v, t, k), sp = Math.abs(p.u), on = o.active && !a.muted ? 1 : 0; music.cue(a.scene); music.set(a.music && !a.muted, clamp(.45 + sp / 90 + p.boost * .25), a.scene === 'drive' && !o.active); const f = lerp(46, 238, clamp(p.rpm)) * (o.pitch ?? 1);
    for (const { o: os, m } of n.osc) set(os.frequency, f * m, .03); set(n.lp.frequency, 260 + p.rpm * 1700 * (.45 + .55 * p.throttle)); set(n.eg.gain, on * (a.music ? .72 : 1) * (.07 + .17 * p.throttle + .05 * p.rpm) * (p.shift > 0 ? .45 : 1));
    set(n.wind.g.gain, on * (sp / 78) ** 2 * .34); set(n.wind.b.frequency, 350 + sp * 12); set(n.road.g.gain, on * clamp(sp / 40) * .32); set(n.skid.g.gain, on * p.slip * (o.wet ? .05 : .15)); set(n.jet.g.gain, on * p.boost * .50, .04); set(n.jet.b.frequency, 420 + p.boost * 900, .12); set(n.hiss.g.gain, on * p.boost * .12, .05); if (on && p.ignite > .8 && !a.lit) { a.pop(.9, 1500, .35); a.lit = true; } if (p.boost < .05) { if (a.lit && on) a.pop(.35, 3200, .22); a.lit = false; } set(n.rain.g.gain, !a.muted && o.wet ? .045 : 0);
  };
  a.hit = (v) => { if (n && !a.muted) a.pop(.25 + v * .8, 500 + v * 900, .28); };
  a.toggleMusic = () => { a.music = !a.music; try { localStorage.setItem('coast-music', a.music ? 'on' : 'off'); } catch { /* storage blocked */ } return a.music; };
  a.toggle = () => { a.muted = !a.muted; return a.muted; };
  return a;
}
