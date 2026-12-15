// Generative ambient sound: a slow cosmic drone, chimes on selection and whooshes on flight. No audio files.
const PENTA = [0, 3, 5, 7, 10, 12, 15, 17, 19, 22, 24, 27];

export class SpaceAudio {
  constructor() { this.ctx = null; this.on = false; }

  init() {
    if (this.ctx) return;
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(ctx.destination);

    // Reverb from generated impulse
    this.reverb = ctx.createConvolver();
    const len = ctx.sampleRate * 5;
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
    }
    this.reverb.buffer = ir;
    const wet = ctx.createGain(); wet.gain.value = 0.9;
    this.reverb.connect(wet).connect(this.master);
    this.dry = ctx.createGain(); this.dry.gain.value = 0.5; this.dry.connect(this.master);

    // Drone
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 380; lp.Q.value = 3;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.05;
    const lfoGain = ctx.createGain(); lfoGain.gain.value = 220;
    lfo.connect(lfoGain).connect(lp.frequency); lfo.start();
    const droneGain = ctx.createGain(); droneGain.gain.value = 0.11;
    lp.connect(droneGain); droneGain.connect(this.dry); droneGain.connect(this.reverb);
    [[55, 'sine', 1], [82.41, 'triangle', 0.5], [110.2, 'sine', 0.55], [164.8, 'sine', 0.18], [54.7, 'sawtooth', 0.05]].forEach(([f, type, g]) => {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
      const gg = ctx.createGain(); gg.gain.value = g;
      o.connect(gg).connect(lp); o.start();
    });
  }

  toggle() {
    this.init();
    if (this.ctx.state === 'suspended') this.ctx.resume();
    this.on = !this.on;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(this.on ? 0.55 : 0, t, 0.8);
    return this.on;
  }

  chime(domainIndex = 0, strong = false) {
    if (!this.on) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const base = 392 * Math.pow(2, PENTA[domainIndex % PENTA.length] / 12) / 2;
    [1, 2, 3.01].forEach((m, i) => {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = base * m;
      const g = ctx.createGain();
      const peak = (strong ? 0.11 : 0.07) / (i + 1);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 2.4 - i * 0.5);
      o.connect(g); g.connect(this.dry); g.connect(this.reverb);
      o.start(t); o.stop(t + 2.5);
    });
  }

  whoosh(duration = 1.6) {
    if (!this.on) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const buf = ctx.createBuffer(1, ctx.sampleRate * duration, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource(); src.buffer = buf;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(180, t);
    bp.frequency.exponentialRampToValueAtTime(1600, t + duration * 0.55);
    bp.frequency.exponentialRampToValueAtTime(220, t + duration);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.09, t + duration * 0.5);
    g.gain.linearRampToValueAtTime(0, t + duration);
    src.connect(bp).connect(g); g.connect(this.dry); g.connect(this.reverb);
    src.start(t);
  }
}
