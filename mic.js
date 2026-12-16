/* Encore Karaoke: microphone. Level, echo, hearing yourself on the speakers,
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

  const ECHO = { off: [0, 0], light: [0.25, 0.35], strong: [0.45, 0.6] };
  function friendly(e) {
    const name = e && e.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') return new Error('The browser blocked the microphone. Allow it from the icon beside the address bar, then try again.');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return new Error('No microphone was found. Plug one in, then try again.');
    if (name === 'NotReadableError') return new Error('Another program is using the microphone. Close it, then try again.');
    return new Error((e && e.message) || 'The microphone could not start.');
  }

  const Mic = {
    on: false, stream: null, nodes: null, buf: null,
    monitor: false, echo: 'light', level: 1, deviceId: '',
    recDest: null, rec: null, chunks: [], recStarted: 0,
    detectPitch,
    supported() { return !!(global.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia); },
    async start() {
      if (this.on) return;
      if (!this.supported()) throw new Error('This browser cannot use a microphone on this page.');
      await E.unlock();
      const snd = E._sound, ctx = snd.ctx;
      // echo cancelling keeps the speakers' music out of the mic; it has to be off when you want to hear yourself
      const audio = { echoCancellation: !this.monitor, noiseSuppression: false, autoGainControl: false };
      if (this.deviceId) audio.deviceId = { exact: this.deviceId };
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio }); }
      catch (e) {
        if (!this.deviceId) throw friendly(e);
        delete audio.deviceId; this.deviceId = '';
        try { stream = await navigator.mediaDevices.getUserMedia({ audio }); } catch (e2) { throw friendly(e2); }
      }
      const src = ctx.createMediaStreamSource(stream);
      const gain = ctx.createGain(), analyser = ctx.createAnalyser();
      const delay = ctx.createDelay(1), fb = ctx.createGain(), wet = ctx.createGain(), bus = ctx.createGain(), mon = ctx.createGain(), recMic = ctx.createGain();
      analyser.fftSize = 2048; delay.delayTime.value = 0.19;
      src.connect(gain); gain.connect(analyser); gain.connect(bus);
      gain.connect(delay); delay.connect(fb); fb.connect(delay); delay.connect(wet); wet.connect(bus);
      bus.connect(mon); mon.connect(snd.limiter);                         // to the speakers, when asked
      if (!this.recDest) { this.recDest = ctx.createMediaStreamDestination(); snd.limiter.connect(this.recDest); }
      bus.connect(recMic); recMic.connect(this.recDest);                  // to the recording, when it is not already in the speakers' mix
      this.stream = stream; this.nodes = { src, gain, analyser, delay, fb, wet, bus, mon, recMic };
      this.buf = new Float32Array(analyser.fftSize);
      this.on = true;
      this.apply();
    },
    apply() {
      const n = this.nodes;
      if (!n) return;
      const e = ECHO[this.echo] || ECHO.light;
      n.gain.gain.value = this.level; n.fb.gain.value = e[0]; n.wet.gain.value = e[1];
      n.mon.gain.value = this.monitor ? 1 : 0; n.recMic.gain.value = this.monitor ? 0 : 1;
    },
    stop() {
      if (!this.on) return;
      try { this.stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
      for (const k in this.nodes) { try { this.nodes[k].disconnect(); } catch (e) {} }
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
      try { this.rec = new global.MediaRecorder(this.recDest.stream, mime ? { mimeType: mime } : undefined); } catch (e) { this.rec = null; return false; }
      this.chunks = [];
      this.rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) this.chunks.push(ev.data); };
      this.rec.start(1000);
      this.recStarted = Date.now();
      return true;
    },
    recStop() {
      return new Promise((res) => {
        const r = this.rec;
        if (!r) { res(null); return; }
        this.rec = null;
        const seconds = (Date.now() - this.recStarted) / 1000, chunks = this.chunks;
        r.onstop = () => res({ blob: new Blob(chunks, { type: r.mimeType || 'audio/webm' }), seconds });
        try { r.stop(); } catch (e) { res(null); }
      });
    },
  };
  global.Mic = Mic;
})(typeof window !== 'undefined' ? window : globalThis);
