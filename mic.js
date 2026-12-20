/* MJN KaraOK: microphone. Level, echo, hearing yourself on the speakers,
   reading the pitch you sing, and recording a song together with your voice. */
(function (global) {
  'use strict';
  const E = global.Engine;

  /* Pitch of a short slice of sound, by comparing the wave with shifted copies of itself.
     Returns null for silence, or { hz, clarity, rms } where clarity near 1 means a clear sung note. */
  function detectPitch(buf, rate) {
    const n = buf.length;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / n);
    if (rms < 0.012) return null;
    const minLag = Math.floor(rate / 1000), maxLag = Math.min(n - 64, Math.floor(rate / 75));     // 75 Hz to 1000 Hz
    const curve = new Float32Array(maxLag + 2);
    let top = 0;
    for (let lag = minLag; lag <= maxLag + 1; lag++) {
      let acf = 0, energy = 0;
      for (let i = 0; i < n - lag; i++) { const a = buf[i], b = buf[i + lag]; acf += a * b; energy += a * a + b * b; }
      const v = energy > 0 ? (2 * acf) / energy : 0;
      curve[lag] = v;
      if (v > top) top = v;
    }
    if (top < 0.5) return { hz: 0, clarity: top, rms };
    const need = top * 0.9;
    for (let lag = minLag + 1; lag <= maxLag; lag++) {
      const v = curve[lag];
      if (v >= need && v >= curve[lag - 1] && v >= curve[lag + 1]) {
        const a = curve[lag - 1], c = curve[lag + 1], d = a - 2 * v + c;
        const shift = d ? (0.5 * (a - c)) / d : 0;
        return { hz: rate / (lag + shift), clarity: v, rms };
      }
    }
    return { hz: 0, clarity: top, rms };
  }

  /* voice effects: an echo (delay with feedback) and a room (reverb), mixed into the voice */
  const FX = {
    off: { d: 0.19, fb: 0, wet: 0, room: 0, roomWet: 0 },
    light: { d: 0.19, fb: 0.25, wet: 0.35, room: 0, roomWet: 0 },
    strong: { d: 0.19, fb: 0.45, wet: 0.6, room: 0, roomWet: 0 },
    studio: { d: 0.12, fb: 0, wet: 0, room: 0.8, roomWet: 0.28 },
    hall: { d: 0.22, fb: 0.15, wet: 0.14, room: 2.4, roomWet: 0.42 },
    stadium: { d: 0.34, fb: 0.32, wet: 0.3, room: 4.0, roomWet: 0.5 },
  };
  const rooms = new Map();
  function roomOf(ctx, sec) {                                       // a made-up room: noise that dies away over sec seconds
    if (rooms.has(sec)) return rooms.get(sec);
    const n = Math.floor(ctx.sampleRate * sec), buf = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 2.6) * (i < 90 ? i / 90 : 1); }
    rooms.set(sec, buf); return buf;
  }
  function friendly(e) {
    const name = e && e.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') return new Error('The browser blocked the microphone. Allow it from the icon beside the address bar, then try again.');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return new Error('No microphone was found. Plug one in, then try again.');
    if (name === 'NotReadableError') return new Error('Another program is using the microphone. Close it, then try again.');
    return new Error((e && e.message) || 'The microphone could not start.');
  }

  /* One microphone input. Mic is the first one (it also scores and records); Mic2 is a second one.
     Both go to the same speakers and the same recording. */
  const shared = { recDest: null };
  function makeMic() { return {
    on: false, stream: null, nodes: null, buf: null,
    monitor: false, echo: 'light', level: 1, deviceId: '', side: 'both', muted: false,
    rec: null, chunks: [], recStarted: 0,
    get recDest() { return shared.recDest; },
    detectPitch,
    supported() { return !!(global.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia); },
    async start() {
      if (this.on) return;
      if (!this.supported()) throw new Error('This browser cannot use a microphone on this page.');
      await E.unlock();
      const snd = E._sound, ctx = snd.ctx;
      // echo cancelling keeps the speakers' music out of the mic; it has to be off when you want to hear yourself
      const audio = { echoCancellation: !this.monitor, noiseSuppression: false, autoGainControl: false };
      if (this.side !== 'both') audio.channelCount = { ideal: 2 };    // to take only the left or right input of a two-channel mixer or interface
      if (this.deviceId) audio.deviceId = { exact: this.deviceId };
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio }); }
      catch (e) {
        if (!this.deviceId) throw friendly(e);
        delete audio.deviceId; this.deviceId = '';
        try { stream = await navigator.mediaDevices.getUserMedia({ audio }); } catch (e2) { throw friendly(e2); }
      }
      const src = ctx.createMediaStreamSource(stream);
      const pre = ctx.createGain(), gain = ctx.createGain(), analyser = ctx.createAnalyser();
      let split = null;
      if (this.side === 'left' || this.side === 'right') { split = ctx.createChannelSplitter(2); src.connect(split); split.connect(pre, this.side === 'left' ? 0 : 1); }
      else src.connect(pre);
      pre.connect(analyser);                                            // the level bar and the pitch reading still work when muted
      const delay = ctx.createDelay(1), fb = ctx.createGain(), wet = ctx.createGain(), bus = ctx.createGain(), mon = ctx.createGain(), recMic = ctx.createGain();
      const conv = ctx.createConvolver(), roomWet = ctx.createGain(), toVoice = ctx.createGain();
      analyser.fftSize = 2048; delay.delayTime.value = 0.19;
      pre.connect(gain); gain.connect(bus);
      gain.connect(delay); delay.connect(fb); fb.connect(delay); delay.connect(wet); wet.connect(bus);
      gain.connect(conv); conv.connect(roomWet); roomWet.connect(bus);
      if (!shared.voiceDest) shared.voiceDest = ctx.createMediaStreamDestination();   // the voice alone, for singing a duet with later
      bus.connect(toVoice); toVoice.connect(shared.voiceDest);
      bus.connect(mon); mon.connect(snd.limiter);                         // to the speakers, when asked
      if (!shared.recDest) { shared.recDest = ctx.createMediaStreamDestination(); snd.limiter.connect(shared.recDest); }
      bus.connect(recMic); recMic.connect(shared.recDest);                  // to the recording, when it is not already in the speakers' mix
      this.stream = stream; this.nodes = { src, split, pre, gain, analyser, delay, fb, wet, bus, mon, recMic, conv, roomWet, toVoice }; this.roomSec = -1;
      this.buf = new Float32Array(analyser.fftSize);
      this.on = true;
      this.apply();
    },
    apply() {
      const n = this.nodes;
      if (!n) return;
      const f = FX[this.echo] || FX.light;
      n.gain.gain.value = this.muted ? 0 : this.level; n.fb.gain.value = f.fb; n.wet.gain.value = f.wet; n.delay.delayTime.value = f.d;
      if (f.room && this.roomSec !== f.room) { n.conv.buffer = roomOf(n.conv.context, f.room); this.roomSec = f.room; }
      n.roomWet.gain.value = f.room ? f.roomWet : 0;
      n.mon.gain.value = this.monitor ? 1 : 0; n.recMic.gain.value = this.monitor ? 0 : 1;
    },
    stop() {
      if (!this.on) return;
      try { this.stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
      for (const k in this.nodes) { try { if (this.nodes[k]) this.nodes[k].disconnect(); } catch (e) {} }
      this.stream = null; this.nodes = null; this.on = false;
    },
    async restart() { if (this.on) { this.stop(); await this.start(); } },
    async devices() {
      try { return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId); } catch (e) { return []; }
    },
    volume() {                                // how loud the mic is right now, 0 to about 1
      if (!this.on) return 0;
      this.nodes.analyser.getFloatTimeDomainData(this.buf);
      let s = 0;
      for (let i = 0; i < this.buf.length; i += 4) s += this.buf[i] * this.buf[i];
      return Math.sqrt(s / (this.buf.length / 4));
    },
    read() {
      if (!this.on) return null;
      this.nodes.analyser.getFloatTimeDomainData(this.buf);
      return detectPitch(this.buf, E._sound.ctx.sampleRate);
    },
    recStart() {
      if (!this.on || !global.MediaRecorder || this.rec || !this.recDest) return false;
      const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => global.MediaRecorder.isTypeSupported(m)) || '';
      try { this.rec = new global.MediaRecorder(shared.recDest.stream, mime ? { mimeType: mime } : undefined); } catch (e) { this.rec = null; return false; }
      this.chunks = [];
      this.rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) this.chunks.push(ev.data); };
      this.rec.start(1000);
      this.vchunks = []; this.vrec = null;
      try {
        this.vrec = new global.MediaRecorder(shared.voiceDest.stream, mime ? { mimeType: mime } : undefined);
        this.vrec.ondataavailable = (ev) => { if (ev.data && ev.data.size) this.vchunks.push(ev.data); };
        this.vrec.start(1000);
      } catch (e) { this.vrec = null; }
      this.recStarted = Date.now();
      return true;
    },
    recStop() {
      return new Promise((res) => {
        const r = this.rec;
        if (!r) { res(null); return; }
        this.rec = null;
        const seconds = (Date.now() - this.recStarted) / 1000, chunks = this.chunks, vr = this.vrec, vchunks = this.vchunks;
        this.vrec = null;
        const voiceDone = new Promise((ok) => { if (!vr) { ok(null); return; } vr.onstop = () => ok(vchunks.length ? new Blob(vchunks, { type: vr.mimeType || 'audio/webm' }) : null); try { vr.stop(); } catch (e) { ok(null); } });
        r.onstop = () => voiceDone.then((voice) => res({ blob: new Blob(chunks, { type: r.mimeType || 'audio/webm' }), seconds, voice }));
        try { r.stop(); } catch (e) { res(null); }
      });
    },
  }; }
  global.Mic = makeMic();
  global.Mic2 = makeMic();
})(typeof window !== 'undefined' ? window : globalThis);
