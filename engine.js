/* MJN KaraOK: song engine.
   Reads MIDI/KAR and LRC files, plays MIDI through a small built-in synth,
   and plays audio/video files through one shared media element. */
(function (global) {
  'use strict';

  /* ---------- Standard MIDI file reader ---------- */
  function parseMidi(buffer) {
    const d = new Uint8Array(buffer);
    let p = 0;
    const tag = (at) => String.fromCharCode(d[at], d[at + 1], d[at + 2], d[at + 3]);
    const u32 = () => { const v = ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0; p += 4; return v; };
    const u16 = () => { const v = (d[p] << 8) | d[p + 1]; p += 2; return v; };
    const vlq = () => { let v = 0, b, n = 0; do { b = d[p++]; v = (v << 7) | (b & 0x7f); } while ((b & 0x80) && p < d.length && ++n < 4); return v >>> 0; };

    if (d.length < 14) throw new Error('This file is too short to be a MIDI song.');
    if (tag(0) !== 'MThd') {               // RIFF-wrapped (.rmi) or junk before the header
      let found = -1;
      for (let i = 0; i < Math.min(d.length - 4, 4096); i++) if (d[i] === 0x4d && tag(i) === 'MThd') { found = i; break; }
      if (found < 0) throw new Error('This is not a MIDI or KAR file.');
      p = found;
    }
    p += 4;
    const headerLen = u32();
    const headerEnd = p + headerLen;
    u16();                                  // format
    u16();                                  // declared track count (not trusted)
    const division = u16();
    p = headerEnd;
    if (division & 0x8000) throw new Error('This MIDI file uses SMPTE timing, which is not supported.');
    if (!division) throw new Error('This MIDI file has no timing information.');

    const tracks = [];
    while (p + 8 <= d.length) {
      const id = tag(p); p += 4;
      const len = u32();
      const end = Math.min(p + len, d.length);
      if (id !== 'MTrk') { p = end; continue; }
      const tr = { name: '', events: [], texts: [], tempos: [] };
      let tick = 0, run = 0;
      while (p < end) {
        tick += vlq();
        let st = d[p];
        if (st < 0x80) { if (!run) break; st = run; } else { p++; if (st < 0xf0) run = st; }
        if (st === 0xff) {
          const type = d[p++];
          const l = vlq();
          const data = d.subarray(p, Math.min(p + l, end));
          p += l;
          if (type === 0x51 && data.length >= 3) tr.tempos.push({ tick, us: (data[0] << 16) | (data[1] << 8) | data[2] });
          else if (type === 0x01 || type === 0x05) tr.texts.push({ tick, type, bytes: data.slice() });
          else if (type === 0x03 && !tr.name) tr.name = latin(data);
          else if (type === 0x2f) break;
        } else if (st === 0xf0 || st === 0xf7) {
          p += vlq();
        } else {
          const hi = st & 0xf0;
          if (hi === 0xc0 || hi === 0xd0) tr.events.push({ tick, st, a: d[p++] & 0x7f, b: 0 });
          else if (hi >= 0x80 && hi <= 0xe0) { const a = d[p++] & 0x7f, b = d[p++] & 0x7f; tr.events.push({ tick, st, a, b }); }
          else break;                       // system common: not valid inside a file
        }
      }
      tr.endTick = tick;
      tracks.push(tr);
      p = end;
    }
    if (!tracks.length) throw new Error('This MIDI file has no tracks.');

    /* tempo map */
    const tempos = [];
    tracks.forEach((t) => t.tempos.forEach((x) => tempos.push(x)));
    tempos.sort((a, b) => a.tick - b.tick);
    const segs = [{ tick: 0, sec: 0, us: 500000 }];
    for (const t of tempos) {
      const last = segs[segs.length - 1];
      if (t.tick === last.tick) { last.us = t.us; continue; }
      segs.push({ tick: t.tick, sec: last.sec + ((t.tick - last.tick) * last.us) / division / 1e6, us: t.us });
    }
    let si = 0;
    const toSec = (tick) => {               // callers ask in mostly ascending order
      if (tick < segs[si].tick) si = 0;
      while (si + 1 < segs.length && segs[si + 1].tick <= tick) si++;
      const s = segs[si];
      return s.sec + ((tick - s.tick) * s.us) / division / 1e6;
    };

    /* one merged, time-ordered event list */
    const all = [];
    let seq = 0;
    tracks.forEach((tr, ti) => {
      for (const e of tr.events) {
        let st = e.st;
        if ((st & 0xf0) === 0x90 && e.b === 0) st = 0x80 | (st & 0x0f);
        all.push({ tick: e.tick, st, a: e.a, b: e.b, tr: ti, seq: seq++ });
      }
    });
    all.sort((x, y) => x.tick - y.tick || x.seq - y.seq);
    si = 0;
    let lastNote = 0;
    for (const e of all) { e.t = toSec(e.tick); if ((e.st & 0xe0) === 0x80) lastNote = e.t; }
    const texts = [];
    tracks.forEach((tr, ti) => { si = 0; tr.texts.forEach((x) => texts.push({ tick: x.tick, t: toSec(x.tick), type: x.type, bytes: x.bytes, tr: ti })); });

    return {
      division, events: all, texts,
      trackNames: tracks.map((t) => t.name),
      duration: lastNote + 1.5,
      bpm: Math.round(60e6 / segs[Math.min(1, segs.length - 1)].us) || 120,
    };
  }

  function latin(bytes) { let s = ''; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return s; }

  function makeDecoder(samples) {
    let total = 0;
    for (const b of samples) total += b.length;
    const joined = new Uint8Array(total);
    let o = 0;
    for (const b of samples) { joined.set(b, o); o += b.length; }
    let utf8 = true;
    try { new TextDecoder('utf-8', { fatal: true }).decode(joined); } catch (e) { utf8 = false; }
    let dec;
    try { dec = new TextDecoder(utf8 ? 'utf-8' : 'windows-1252'); } catch (e) { dec = null; }
    return (bytes) => (dec ? dec.decode(bytes) : latin(bytes));
  }

  /* ---------- Lyrics out of a MIDI/KAR file ---------- */
  function extractMidiLyrics(midi) {
    const decode = makeDecoder(midi.texts.map((x) => x.bytes));
    const tags = { titles: [], info: [] };
    const groups = new Map();
    for (const x of midi.texts) {
      const s = decode(x.bytes);
      if (s.charAt(0) === '@') {
        const k = s.charAt(1).toUpperCase(), v = s.slice(2).trim();
        if (k === 'T' && v) tags.titles.push(v); else if (k === 'I' && v) tags.info.push(v);
        continue;
      }
      if (x.tick === 0 && x.type === 0x01 && s.length > 40) continue;   // a comment, not a lyric
      const key = x.tr + ':' + x.type;
      if (!groups.has(key)) groups.set(key, { tr: x.tr, type: x.type, items: [] });
      groups.get(key).items.push({ t: x.t, s });
    }
    let best = null;
    for (const g of groups.values()) {
      const name = midi.trackNames[g.tr] || '';
      let score = g.items.filter((i) => i.t > 0 && i.s.length <= 60).length;
      if (/word|lyric/i.test(name)) score += 1000;
      if (g.type === 0x05) score += 5;
      g.score = score;
      if (score >= 4 && (!best || score > best.score)) best = g;
    }
    const lines = best ? linesFromSyllables(best.items) : [];
    return { lines, title: tags.titles[0] || '', artist: tags.titles[1] || '' };
  }

  function linesFromSyllables(items) {
    const raw = [];                         // {t, text, br} where br marks "new line starts here"
    let pendingBreak = true;
    for (const it of items) {
      let s = it.s;
      while (s.charAt(0) === '/' || s.charAt(0) === '\\') { pendingBreak = true; s = s.slice(1); }
      const parts = s.split(/\r\n|\r|\n/);
      parts.forEach((part, i) => {
        if (i > 0) pendingBreak = true;
        if (!part) return;
        raw.push({ t: it.t, text: part, br: pendingBreak });
        pendingBreak = false;
      });
    }
    if (!raw.length) return [];
    let hasBreaks = raw.filter((r) => r.br).length > Math.max(1, raw.length / 40);
    if (!hasBreaks) {                       // no line marks in the file: break on pauses and length
      let len = 0;
      raw.forEach((r, i) => {
        const prev = raw[i - 1];
        const gap = prev ? r.t - prev.t : 0;
        const wordStart = !prev || /\s$/.test(prev.text) || /^\s/.test(r.text);
        r.br = i === 0 || gap > 1.6 || (len >= 26 && wordStart);
        if (r.br) len = 0;
        len += r.text.length;
      });
    }
    const lines = [];
    let cur = null;
    for (const r of raw) {
      if (r.br || !cur) { cur = { syl: [] }; lines.push(cur); }
      if (!r.text.trim() && cur.syl.length) { cur.syl[cur.syl.length - 1].text += r.text; continue; }
      cur.syl.push({ t: r.t, text: r.text });
    }
    return finishLines(lines);
  }

  function finishLines(lines) {
    const out = [];
    for (const l of lines) {
      if (!l.syl.length) continue;
      l.syl[0].text = l.syl[0].text.replace(/^\s+/, '');
      const last = l.syl[l.syl.length - 1];
      last.text = last.text.replace(/\s+$/, '');
      l.syl = l.syl.filter((s) => s.text.length);
      if (l.syl.length) out.push(l);
    }
    out.sort((a, b) => a.syl[0].t - b.syl[0].t);
    out.forEach((l, i) => {
      const next = out[i + 1];
      l.t0 = l.syl[0].t;
      l.syl.forEach((s, k) => {
        const n = l.syl[k + 1];
        if (n) s.e = Math.max(n.t, s.t + 0.02);
        else if (s.e == null) {
          const want = s.t + 1.2;
          s.e = next ? Math.max(s.t + 0.15, Math.min(want, next.syl[0].t - 0.02)) : want;
        }
      });
      l.t1 = l.syl[l.syl.length - 1].e;
      l.text = l.syl.map((s) => s.text).join('');
    });
    return out;
  }

  /* ---------- LRC lyrics (plain and word-timed) ---------- */
  function parseLrc(text) {
    const meta = {};
    const rows = [];
    let offset = 0;
    const stamp = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    const toSec = (m, s, f) => (+m) * 60 + (+s) + (f ? +('0.' + f) : 0);
    for (const rawLine of String(text).split(/\r\n|\r|\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const tagm = /^\[([a-zA-Z#]+):(.*)\]$/.exec(line);
      if (tagm) {
        const k = tagm[1].toLowerCase();
        if (k === 'offset') offset = (parseFloat(tagm[2]) || 0) / 1000; else meta[k] = tagm[2].trim();
        continue;
      }
      const times = [];
      let m, lastEnd = 0;
      stamp.lastIndex = 0;
      while ((m = stamp.exec(line)) && m.index === lastEnd) { times.push(toSec(m[1], m[2], m[3])); lastEnd = stamp.lastIndex; }
      if (!times.length) continue;
      const body = line.slice(lastEnd);
      for (const t of times) rows.push({ t: t - offset, body });
    }
    rows.sort((a, b) => a.t - b.t);
    const lines = [];
    const word = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
    rows.forEach((r, i) => {
      const next = rows[i + 1];
      if (!r.body.replace(/<[^>]*>/g, '').trim()) return;       // an empty stamp only ends the line before it
      const syl = [];
      if (word.test(r.body)) {
        word.lastIndex = 0;
        let m, at = 0, t = r.t;
        const push = (chunk, time) => { if (chunk) syl.push({ t: time, text: chunk }); };
        while ((m = word.exec(r.body))) {
          push(r.body.slice(at, m.index), t);
          t = toSec(m[1], m[2], m[3]) - offset;
          at = word.lastIndex;
        }
        const tail = r.body.slice(at);
        if (tail.trim()) push(tail, t);
        else if (syl.length) syl[syl.length - 1].e = Math.max(t, syl[syl.length - 1].t + 0.05);   // closing stamp
      } else {
        const gap = next ? next.t - r.t : 6;
        const want = Math.min(7, Math.max(1.5, r.body.length * 0.14));
        syl.push({ t: r.t, text: r.body, e: r.t + Math.max(0.3, Math.min(gap - 0.05, want)) });
      }
      if (syl.length) lines.push({ syl });
    });
    return { lines: finishLines(lines), title: meta.ti || '', artist: meta.ar || '' };
  }

  const two = (n) => (n < 10 ? '0' : '') + n;
  function lrcStamp(sec) {
    sec = Math.max(0, sec);
    const m = Math.floor(sec / 60), s = Math.floor(sec % 60), c = Math.floor((sec * 100) % 100);
    return two(m) + ':' + two(s) + '.' + two(c);
  }
  /* lines: [{t, words:[{t,text}] | null, text}] -> LRC text */
  function buildLrc(lines, meta) {
    const out = [];
    if (meta && meta.title) out.push('[ti:' + meta.title + ']');
    if (meta && meta.artist) out.push('[ar:' + meta.artist + ']');
    for (const l of lines) {
      if (l.words && l.words.length) out.push('[' + lrcStamp(l.words[0].t) + ']' + l.words.map((w) => '<' + lrcStamp(w.t) + '>' + w.text).join(' '));
      else out.push('[' + lrcStamp(l.t) + ']' + l.text);
    }
    return out.join('\n') + '\n';
  }

  /* ---------- Sound ----------
     Everything goes through one chain: bass shelf, treble shelf, a gentle limiter, then the speakers.
     MIDI songs play through sampled instruments (SpessaSynth with the GeneralUser GS bank).
     If those cannot load, a small built-in synth takes over. */
  const Sound = { ctx: null, input: null, bass: null, treble: null, midiGain: null, voice: null, loading: null, mediaNode: null, bassDb: 0, trebleDb: 0, error: '' };
  function soundInit() {
    if (Sound.ctx) return Sound;
    const AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) throw new Error('This browser cannot play sound in a web page.');
    const ctx = new AC({ latencyHint: 'interactive' });
    const input = ctx.createGain();
    const bass = ctx.createBiquadFilter(); bass.type = 'lowshelf'; bass.frequency.value = 170; bass.gain.value = Sound.bassDb;
    const treble = ctx.createBiquadFilter(); treble.type = 'highshelf'; treble.frequency.value = 3800; treble.gain.value = Sound.trebleDb;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -4; limiter.knee.value = 4; limiter.ratio.value = 12; limiter.attack.value = 0.003; limiter.release.value = 0.2;
    input.connect(bass); bass.connect(treble); treble.connect(limiter); limiter.connect(ctx.destination);
    const midiGain = ctx.createGain(); midiGain.connect(input);
    Object.assign(Sound, { ctx, input, bass, treble, limiter, midiGain });
    return Sound;
  }
  function setTone(bassDb, trebleDb) {
    Sound.bassDb = bassDb; Sound.trebleDb = trebleDb;
    if (Sound.ctx) { Sound.bass.gain.value = bassDb; Sound.treble.gain.value = trebleDb; }
  }
  /* true once sound is allowed to play (browsers need a click or key press first) */
  async function unlock() {
    const { ctx } = soundInit();
    if (ctx.state !== 'running') await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 500))]);
    return ctx.state === 'running';
  }
  function fromBase64(text) {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text);
    const bin = atob(text), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  /* The instrument banks: Standard is small and loads fast everywhere; Rich is bigger and fuller, downloaded the first
     time it is chosen and kept on the device after that. */
  const BANKS = { standard: { file: 'GeneralUserGS.sf3', mb: 8, level: 2.0 }, rich: { file: 'MSBasic.sf3', mb: 51.3, level: 2.15 } };   // level: so both banks play at about the same loudness
  async function fetchBank(name, onPct) {
    const plain = !!(global.ENCORE && global.ENCORE.standalone);    // the hosted page can only serve the small bank, as base64 text
    if (!plain) { const r = await fetch('GeneralUserGS.sf3.txt'); if (!r.ok) throw new Error('instrument bank answered ' + r.status); return fromBase64(await r.text()).buffer; }
    const res = await fetch((BANKS[name] || BANKS.standard).file);
    if (!res.ok) throw new Error('instrument bank answered ' + res.status);
    // The server may compress the file on the way, so Content-Length can be smaller than what arrives: read every
    // piece whatever the header says, and use it only for the progress figure.
    const total = +res.headers.get('Content-Length') || 0;
    if (!onPct || !res.body) return res.arrayBuffer();
    const reader = res.body.getReader(), parts = [], expect = Math.max(total, (BANKS[name] || BANKS.standard).mb * 1e6);
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); got += value.length; onPct(Math.min(99, Math.floor(got * 100 / expect)));
    }
    const out = new Uint8Array(got);
    let at = 0;
    for (const v of parts) { out.set(v, at); at += v.length; }
    return out.buffer;
  }
  async function sampledVoice() {
    const { ctx, midiGain } = Sound;
    if (!global.SpessaSynth || !ctx.audioWorklet) throw new Error('not supported here');
    let name = Sound.bank in BANKS ? Sound.bank : 'standard', bank;
    const [, got] = await Promise.all([ctx.audioWorklet.addModule('spessasynth_processor.min.js'),
      fetchBank(name).catch((e) => { if (name === 'standard') throw e; name = 'standard'; return fetchBank(name); })]);
    bank = got;
    const s = new global.SpessaSynth.WorkletSynthesizer(ctx);
    await s.soundBankManager.addSoundBank(bank, 'main');
    await s.isReady;
    s.connect(midiGain);
    return {
      kind: 'sampled', level: BANKS[name].level, bank: name,
      swap: async (buf) => { s.stopAll(true); await s.soundBankManager.addSoundBank(buf, 'main'); },
      send: (m, t) => { if (t) s.sendMessage(m, 0, { time: t }); else s.sendMessage(m); },
      allOff: () => s.stopAll(true),
      reset: () => { s.stopAll(true); s.reset(); },
    };
  }
  function basicVoice() {
    const { ctx, midiGain } = Sound;
    if (!global.WebAudioTinySynth) throw new Error('The instrument sounds did not load. Check your internet connection and reload.');
    const log = console.log; console.log = function () {};        // the library logs on start
    let t;
    try {
      t = new global.WebAudioTinySynth({ quality: 1, useReverb: 1, voices: 64 });
      const own = t.getAudioContext();
      t.setAudioContext(ctx, midiGain);
      if (own && own !== ctx && own.close) own.close().catch(() => {});
    } finally { console.log = log; }
    t.setMasterVol(0.5);
    return {
      kind: 'basic', level: 0.7,
      send: (m, at) => t.send(m, at || 0),
      allOff: () => { for (let c = 0; c < 16; c++) t.allSoundOff(c); },
      reset: () => t.reset(),
    };
  }
  function loadVoice() {
    if (Sound.loading) return Sound.loading;
    Sound.loading = (async () => {
      soundInit();
      try {
        Sound.voice = await Promise.race([sampledVoice(), new Promise((_, no) => setTimeout(() => no(new Error('took too long')), 30000))]);
      } catch (e) {
        Sound.error = String((e && e.message) || e);
        Sound.voice = basicVoice();
      }
      return Sound.voice;
    })();
    Sound.loading.catch(() => { Sound.loading = null; });
    return Sound.loading;
  }
  function attachMedia(el) {                                      // music files share the bass and treble controls
    soundInit();
    if (Sound.mediaNode) return;
    try { Sound.mediaNode = Sound.ctx.createMediaElementSource(el); Sound.mediaNode.connect(Sound.input); } catch (e) {}
  }
  const soundInfo = () => ({ kind: Sound.voice ? Sound.voice.kind : '', bank: Sound.voice && Sound.voice.bank, loading: !!Sound.loading && !Sound.voice, error: Sound.error, switching: Sound.switching || '' });
  async function setBank(name, onPct) {                           // switch the instruments; a song that is playing carries on with the new ones
    if (!(name in BANKS)) return false;
    Sound.bank = name;
    const v = Sound.voice;
    if (!v || v.kind !== 'sampled' || v.bank === name) return true;
    Sound.switching = name;
    try { const buf = await fetchBank(name, onPct); if (Sound.bank !== name) return false; await v.swap(buf); v.bank = name; v.level = BANKS[name].level; return true; }
    finally { Sound.switching = ''; }
  }

  function findGuideChannel(midi) {
    const byName = midi.trackNames.findIndex((n) => /melod|vocal|lead|guide/i.test(n || ''));
    const counts = new Array(16).fill(0), tracksOf = new Array(16).fill(-1);
    for (const e of midi.events) if ((e.st & 0xf0) === 0x90) { const ch = e.st & 15; counts[ch]++; if (tracksOf[ch] < 0) tracksOf[ch] = e.tr; }
    if (byName >= 0) { const ch = tracksOf.indexOf(byName); if (ch >= 0 && ch !== 9) return ch; }
    return counts[3] > 8 ? 3 : -1;          // KAR files keep the melody on channel 4 by convention
  }

  const GM = ('Grand Piano,Bright Piano,Electric Grand,Honky-tonk Piano,Electric Piano 1,Electric Piano 2,Harpsichord,Clavinet,Celesta,Glockenspiel,Music Box,Vibraphone,Marimba,Xylophone,Tubular Bells,Dulcimer,'
    + 'Drawbar Organ,Percussive Organ,Rock Organ,Church Organ,Reed Organ,Accordion,Harmonica,Bandoneon,Nylon Guitar,Steel Guitar,Jazz Guitar,Clean Guitar,Muted Guitar,Overdrive Guitar,Distortion Guitar,Guitar Harmonics,'
    + 'Acoustic Bass,Finger Bass,Pick Bass,Fretless Bass,Slap Bass 1,Slap Bass 2,Synth Bass 1,Synth Bass 2,Violin,Viola,Cello,Contrabass,Tremolo Strings,Pizzicato Strings,Harp,Timpani,'
    + 'Strings 1,Strings 2,Synth Strings 1,Synth Strings 2,Choir Aahs,Voice Oohs,Synth Voice,Orchestra Hit,Trumpet,Trombone,Tuba,Muted Trumpet,French Horn,Brass Section,Synth Brass 1,Synth Brass 2,'
    + 'Soprano Sax,Alto Sax,Tenor Sax,Baritone Sax,Oboe,English Horn,Bassoon,Clarinet,Piccolo,Flute,Recorder,Pan Flute,Blown Bottle,Shakuhachi,Whistle,Ocarina,'
    + 'Square Lead,Saw Lead,Calliope Lead,Chiff Lead,Charang Lead,Voice Lead,Fifths Lead,Bass and Lead,New Age Pad,Warm Pad,Polysynth Pad,Choir Pad,Bowed Pad,Metallic Pad,Halo Pad,Sweep Pad,'
    + 'Rain,Soundtrack,Crystal,Atmosphere,Brightness,Goblins,Echoes,Sci-fi,Sitar,Banjo,Shamisen,Koto,Kalimba,Bagpipe,Fiddle,Shanai,'
    + 'Tinkle Bell,Agogo,Steel Drums,Woodblock,Taiko,Melodic Tom,Synth Drum,Reverse Cymbal,Fret Noise,Breath Noise,Seashore,Bird Tweet,Telephone,Helicopter,Applause,Gunshot').split(',');

  /* which instrument each channel of a song plays, and which part of the band it belongs to */
  function describeChannels(midi, guideCh) {
    const notes = new Array(16).fill(0), prog = new Array(16).fill(-1);
    for (const e of midi.events) {
      const hi = e.st & 0xf0, ch = e.st & 15;
      if (hi === 0x90) notes[ch]++;
      else if (hi === 0xc0 && (prog[ch] < 0 || !notes[ch])) prog[ch] = e.a;
    }
    const out = [];
    for (let ch = 0; ch < 16; ch++) {
      if (!notes[ch]) continue;
      const p = prog[ch] < 0 ? 0 : prog[ch];
      const group = ch === 9 ? 'drums' : ch === guideCh ? 'melody' : (p >= 32 && p <= 39) ? 'bass' : 'others';
      out.push({ ch, name: ch === 9 ? 'Drums' : GM[p] || 'Instrument', group });
    }
    return out;
  }

  class MidiPlayer {
    constructor() {
      this.mix = { bass: 1, drums: 1, melody: 1, others: 1 }; this.echo = 'normal';
      this.chLevel = new Array(16).fill(1); this.chMute = new Array(16).fill(false); this.chSolo = new Array(16).fill(false);
      this.cc7 = new Array(16).fill(100); this.cc91 = new Array(16).fill(40); this.groupOf = new Array(16).fill('others'); this.channels = [];
      this.kind = 'midi'; this.midi = null; this.state = 'idle';
      this.rate = 1; this.key = 0; this.guide = 1; this.guideCh = -1; this.vol = 0.8;
      this.pos = 0; this.idx = 0; this.aCtx = 0; this.aSong = 0;
      this.timer = null; this.onend = null; this.duration = 0; this.starting = false;
      this.held = new Map(); this.sentUntil = 0; this.quietUntil = 0;
      this.guideProg = -1; this.prog = new Array(16).fill(0);     // guideProg: a voice to sing the melody with, or -1 for the song's own instrument
    }
    get canKey() { return true; }
    get hasGuide() { return this.guideCh >= 0; }
    load(bytes, parsed) {
      this.stop();
      this.midi = parsed || parseMidi(bytes);
      this.duration = this.midi.duration;
      this.guideCh = findGuideChannel(this.midi);
      this.channels = describeChannels(this.midi, this.guideCh);
      this.groupOf.fill('others');
      for (const c of this.channels) this.groupOf[c.ch] = c.group;
      this.chLevel.fill(1); this.chMute.fill(false); this.chSolo.fill(false);
      this.pos = 0; this.idx = 0; this.state = 'ready';
      return Promise.resolve();
    }
    /* Mixer: each channel's own volume is scaled by its band part, its own fader, and mute or solo. */
    _vol(ch) {
      const solo = this.chSolo.includes(true);
      const heard = solo ? this.chSolo[ch] : !this.chMute[ch];
      return heard ? Math.max(0, Math.min(127, Math.round(this.cc7[ch] * this.mix[this.groupOf[ch]] * this.chLevel[ch]))) : 0;
    }
    _echo(ch) {
      const v = this.cc91[ch];
      return this.echo === 'off' ? 0 : this.echo === 'light' ? Math.round(v * 0.45) : this.echo === 'strong' ? Math.min(127, Math.round(Math.max(v, 40) * 2)) : v;
    }
    _applyMix(at) {
      const v = Sound.voice;
      if (!v || !this.midi) return;
      for (let c = 0; c < 16; c++) { v.send([0xb0 | c, 7, this._vol(c)], at); v.send([0xb0 | c, 91, this._echo(c)], at); }
    }
    _control(e, at) {                         // volume and echo messages from the file pass through the mixer
      const ch = e.st & 15;
      if (e.a === 7) { this.cc7[ch] = e.b; Sound.voice.send([e.st, 7, this._vol(ch)], at); return true; }
      if (e.a === 91) { this.cc91[ch] = e.b; Sound.voice.send([e.st, 91, this._echo(ch)], at); return true; }
      return false;
    }
    guideNotes() {                            // the melody as [{t0, t1, n}], for scoring a singer against it
      const out = [], open = new Map();
      if (!this.midi || this.guideCh < 0) return out;
      for (const e of this.midi.events) {
        if ((e.st & 15) !== this.guideCh) continue;
        const hi = e.st & 0xf0;
        if (hi === 0x90) { if (!open.has(e.a)) open.set(e.a, e.t); }
        else if (hi === 0x80 && open.has(e.a)) { const t0 = open.get(e.a); open.delete(e.a); if (e.t - t0 > 0.08) out.push({ t0, t1: e.t, n: e.a }); }
      }
      return out.sort((x, y) => x.t0 - y.t0);
    }
    _mixNow() { if (this.state === 'playing') this._applyMix(Math.max(Sound.ctx.currentTime, this.aCtx)); }
    setMix(m) { Object.assign(this.mix, m); this._mixNow(); }
    setEcho(mode) { this.echo = mode; this._mixNow(); }
    setChannel(ch, o) {
      if (o.level != null) this.chLevel[ch] = o.level;
      if (o.mute != null) this.chMute[ch] = o.mute;
      if (o.solo != null) this.chSolo[ch] = o.solo;
      this._mixNow();
    }
    get time() {
      if (this.state !== 'playing') return this.pos;
      return Math.max(0, Math.min(this.duration, this.aSong + (Sound.ctx.currentTime - this.aCtx) * this.rate));
    }
    /* Notes are handed to the synth a moment ahead of time. To stop cleanly, mute at once,
       then cut every channel just after the last note that was already handed over. */
    _silence() {
      const v = Sound.voice;
      if (!v) return;
      const now = Sound.ctx.currentTime, g = Sound.midiGain.gain;
      g.cancelScheduledValues(now); g.setValueAtTime(0, now);
      v.allOff();
      const at = Math.max(now, this.sentUntil) + 0.01;
      for (let c = 0; c < 16; c++) { v.send([0xb0 | c, 64, 0], at); v.send([0xb0 | c, 123, 0], at); v.send([0xb0 | c, 120, 0], at); }
      this.quietUntil = at + 0.02;
      this.held.clear();
    }
    _chase(to) {                              // restore programs and controllers up to a position
      const v = Sound.voice;
      v.reset();
      const ev = this.midi.events;
      let i = 0;
      this.cc7.fill(100); this.cc91.fill(40);
      this.prog.fill(0);
      for (; i < ev.length && ev[i].t < to; i++) {
        const e = ev[i];
        if ((e.st & 0xe0) === 0x80) continue;
        if ((e.st & 0xf0) === 0xb0 && this._control(e)) continue;
        if ((e.st & 0xf0) === 0xc0) { this.prog[e.st & 15] = e.a; if ((e.st & 15) === this.guideCh && this.guideProg >= 0) continue; }
        v.send([e.st, e.a, e.b]);
      }
      if (this.guideCh >= 0 && this.guideProg >= 0) v.send([0xc0 | this.guideCh, this.guideProg, 0]);
      this._applyMix();
      this.idx = i;
    }
    async play() {
      if (!this.midi || this.state === 'playing' || this.starting) return;
      const midi = this.midi;
      this.starting = true;
      try { await loadVoice(); } finally { this.starting = false; }
      if (this.midi !== midi || this.state === 'playing') return;
      const ctx = Sound.ctx;
      if (this.state === 'ended' || this.pos >= this.duration) this.pos = 0;
      this._chase(this.pos);
      this.aCtx = Math.max(ctx.currentTime + 0.12, this.quietUntil + 0.03); this.aSong = this.pos;
      this.sentUntil = this.aCtx;
      this.state = 'playing';
      this.setVolume(this.vol);
      this.timer = setInterval(() => this._pump(), 40);
      this._pump();
    }
    _pump() {
      if (this.state !== 'playing') return;
      const now = Sound.ctx.currentTime, v = Sound.voice;
      const look = document.hidden ? 1.6 : 0.5;
      const ev = this.midi.events;
      // If the device was too busy to hand notes over in time, the late ones would all sound at once and the music
      // would seem to rush. Hold the song for that moment instead, so it carries on in tempo from where it was.
      if (this.idx < ev.length) {
        const late = now - (this.aCtx + (ev[this.idx].t - this.aSong) / this.rate);
        if (late > 0.08) { this.aCtx += late + 0.04; this.stalls = (this.stalls || 0) + 1; }
      }
      const horizon = this.aSong + (now + look - this.aCtx) * this.rate;
      while (this.idx < ev.length && ev[this.idx].t <= horizon) {
        const e = ev[this.idx++];
        const at = Math.max(now + 0.005, this.aCtx + (e.t - this.aSong) / this.rate);
        const hi = e.st & 0xf0, ch = e.st & 15;
        if (at > this.sentUntil) this.sentUntil = at;
        if (hi === 0x90) {
          let n = e.a, vel = e.b;
          if (ch !== 9) { n += this.key; if (n < 0 || n > 127) continue; }
          this.held.set((ch << 7) | e.a, n);                       // remember the pitch that was really played
          v.send([e.st, n, vel], at);
        } else if (hi === 0x80) {
          const id = (ch << 7) | e.a, n = this.held.get(id);
          if (n === undefined) continue;
          this.held.delete(id);
          v.send([e.st, n, e.b], at);
        } else if (hi === 0xc0 && (this.prog[ch] = e.a, ch === this.guideCh && this.guideProg >= 0)) {
          continue;                                               // the melody keeps the singing voice chosen for it
        } else if (hi === 0xb0 && this._control(e, at)) {
          continue;
        } else v.send([e.st, e.a, e.b], at);
      }
      if (this.time >= this.duration) { this._halt('ended'); this.pos = this.duration; if (this.onend) this.onend(); }
    }
    _halt(state) { clearInterval(this.timer); this.timer = null; this.pos = this.time; this.state = state; this._silence(); }
    pause() { if (this.state === 'playing') this._halt('paused'); }
    stop() { if (this.state === 'playing') this._halt('ready'); this.pos = 0; this.idx = 0; if (this.midi) this.state = 'ready'; }
    seek(sec) {
      sec = Math.max(0, Math.min(this.duration, sec));
      const was = this.state === 'playing';
      if (was) this._halt('paused');
      this.pos = sec;
      if (this.state === 'ended') this.state = 'paused';
      if (was) this.play();
    }
    _reanchor() { if (this.state === 'playing') { const t = this.time; this.aCtx = Sound.ctx.currentTime; this.aSong = t; } }
    setTempo(r) { this._reanchor(); this.rate = r; }
    setKey(k) { this.key = k; }                                   // sounding notes finish at their old pitch
    setGuide(g) { this.guide = g; this.setMix({ melody: g }); }
    setGuideVoice(prog) {                                         // 52 choir "aah", 53 voice "ooh", -1 the song's own instrument
      prog = prog >= 0 && prog < 128 ? prog : -1;
      if (prog === this.guideProg) return;
      this.guideProg = prog;
      const v = Sound.voice;
      if (v && this.midi && this.guideCh >= 0 && this.state !== 'idle') v.send([0xc0 | this.guideCh, prog >= 0 ? prog : this.prog[this.guideCh], 0]);
    }
    setVolume(v) {
      this.vol = v;
      if (!Sound.midiGain || this.state !== 'playing') return;      // while stopped the output stays muted
      const now = Sound.ctx.currentTime;
      Sound.midiGain.gain.setValueAtTime(v * (Sound.voice ? Sound.voice.level : 1), Math.max(now, this.aCtx - 0.02));
    }
    unload() { this.stop(); this.midi = null; this.state = 'idle'; }
  }

  /* One <audio>/<video> element is reused for every file, so that once the
     person has started playback by hand, later songs can start by themselves. */
  class MediaPlayer {
    constructor(el) {
      this.kind = 'media'; this.el = el; this.state = 'idle'; this.url = null; this.onend = null; this.rate = 1;
      el.addEventListener('ended', () => { if (this.state === 'playing') { this.state = 'ended'; if (this.onend) this.onend(); } });
      el.addEventListener('pause', () => { if (this.state === 'playing' && !el.ended) this.state = 'paused'; });
      el.addEventListener('play', () => { if (this.url) this.state = 'playing'; });
    }
    get canKey() { return false; }
    get hasGuide() { return false; }
    get time() { return this.el.currentTime || 0; }
    get duration() { return isFinite(this.el.duration) ? this.el.duration : 0; }
    load(blob) {
      this.unload();
      this.url = URL.createObjectURL(blob);
      const el = this.el;
      return new Promise((resolve, reject) => {
        const ok = () => { clean(); this.state = 'ready'; el.playbackRate = this.rate; resolve(); };
        const bad = () => { clean(); reject(new Error('This file could not be played. The browser does not support its format.')); };
        const clean = () => { el.removeEventListener('loadedmetadata', ok); el.removeEventListener('error', bad); };
        el.addEventListener('loadedmetadata', ok); el.addEventListener('error', bad);
        el.src = this.url; el.load();
      });
    }
    play() { attachMedia(this.el); if (this.el.ended) this.el.currentTime = 0; return this.el.play(); }
    pause() { this.el.pause(); if (this.state === 'playing') this.state = 'paused'; }
    stop() { this.el.pause(); try { this.el.currentTime = 0; } catch (e) {} if (this.url) this.state = 'ready'; }
    seek(sec) { try { this.el.currentTime = Math.max(0, Math.min(this.duration || sec, sec)); } catch (e) {} if (this.state === 'ended') this.state = 'paused'; }
    setTempo(r) { this.rate = r; this.el.playbackRate = r; }
    setKey() {}
    setGuide() {}
    setVolume(v) { this.el.volume = Math.max(0, Math.min(1, v)); }
    unload() {
      this.el.pause();
      if (this.url) { this.el.removeAttribute('src'); this.el.load(); URL.revokeObjectURL(this.url); this.url = null; }
      this.state = 'idle';
    }
  }

  /* ---------- Writing a small KAR file (used for the two built-in practice songs) ---------- */
  function writeKar(spec) {
    const PPQ = 480, U = spec.unit;                   // ticks per melody unit
    const tr = () => [];
    const meta = (type, str) => [0xff, type].concat(vlqBytes(str.length), Array.from(str, (c) => c.charCodeAt(0) & 0xff));
    const conductor = tr(), words = tr(), mel = tr(), keys = tr(), bass = tr(), drums = tr();
    const us = Math.round(60e6 / spec.bpm);
    conductor.push({ k: 0, b: meta(0x03, 'Soft Karaoke') }, { k: 0, b: meta(0x01, '@KMIDI KARAOKE FILE') },
      { k: 0, b: [0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255] },
      { k: 0, b: [0xff, 0x58, 4, spec.sig[0], Math.log2(spec.sig[1]), 24, 8] });
    words.push({ k: 0, b: meta(0x03, 'Words') }, { k: 0, b: meta(0x01, '@LENGL') }, { k: 0, b: meta(0x01, '@T' + spec.title) }, { k: 0, b: meta(0x01, '@T' + spec.artist) });
    mel.push({ k: 0, b: meta(0x03, 'Melody') }, { k: 0, b: [0xc3, 73] }, { k: 0, b: [0xb3, 7, 105] });
    keys.push({ k: 0, b: meta(0x03, 'Piano') }, { k: 0, b: [0xc0, 4] }, { k: 0, b: [0xb0, 7, 84] });
    bass.push({ k: 0, b: meta(0x03, 'Bass') }, { k: 0, b: [0xc1, 32] }, { k: 0, b: [0xb1, 7, 100] });
    drums.push({ k: 0, b: meta(0x03, 'Drums') }, { k: 0, b: [0xb9, 7, 92] });
    const note = (t, ch, at, n, len, vel) => { t.push({ k: at, b: [0x90 | ch, n, vel] }, { k: at + len - 10, b: [0x80 | ch, n, 0] }); };
    const bar = spec.barUnits * U, beat = spec.beatUnits * U;
    const chordAt = (at, len, root, minor) => {
      for (let b = 0; b < len; b += beat) {
        const first = b === 0;
        for (const iv of [0, minor ? 3 : 4, 7]) note(keys, 0, at + b, root + iv, beat, first ? 62 : 48);
      }
      note(bass, 1, at, root - 12, Math.min(len, beat * 2), 88);
      if (len > beat * 2) note(bass, 1, at + beat * 2, root - 5, beat, 76);
    };
    const drumBar = (at) => {
      const steps = spec.barUnits * (spec.hatPerUnit || 1);
      for (let s = 0; s < steps; s++) note(drums, 9, at + (s * bar) / steps, 42, 60, s % 2 ? 34 : 50);
      spec.kick.forEach((u) => note(drums, 9, at + u * U, 36, 60, 96));
      spec.snare.forEach((u) => note(drums, 9, at + u * U, 38, 60, 80));
    };
    let at = 0;
    for (let i = 0; i < spec.introBars; i++) { chordAt(at, bar, spec.introChord, false); drumBar(at); at += bar; }
    spec.lines.forEach((line, li) => {
      let t = at, len = 0;
      line.notes.forEach((nt, i) => {
        const d = nt[1] * U;
        note(mel, 3, t, nt[0], d, 100);
        const syl = line.syl[i];
        words.push({ k: t, b: meta(0x01, (i === 0 ? (li % spec.paragraph === 0 ? '\\' : '/') : '') + syl) });
        t += d; len += d;
      });
      let c = at;
      line.chords.forEach((ch) => { chordAt(c, ch[1] * U, ch[0], !!ch[2]); c += ch[1] * U; });
      for (let b = 0; b < len; b += bar) drumBar(at + b);
      at += len;
    });
    for (const iv of [0, 4, 7, 12]) note(keys, 0, at, spec.introChord + iv, bar, 64);
    note(bass, 1, at, spec.introChord - 12, bar, 90);
    note(drums, 9, at, 49, 200, 84); note(drums, 9, at, 36, 60, 100);
    at += bar;

    const chunk = (events) => {
      events.sort((a, b) => a.k - b.k);
      const out = []; let last = 0;
      for (const e of events) { out.push(...vlqBytes(e.k - last), ...e.b); last = e.k; }
      out.push(0, 0xff, 0x2f, 0);
      return [0x4d, 0x54, 0x72, 0x6b, (out.length >>> 24) & 255, (out.length >>> 16) & 255, (out.length >>> 8) & 255, out.length & 255].concat(out);
    };
    const all = [conductor, words, mel, keys, bass, drums];
    let bytes = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, all.length, PPQ >> 8, PPQ & 255];
    for (const t of all) bytes = bytes.concat(chunk(t));
    return new Uint8Array(bytes);
  }
  function vlqBytes(v) {
    const out = [v & 0x7f];
    while ((v >>= 7)) out.unshift((v & 0x7f) | 0x80);
    return out;
  }

  /* Two traditional songs, long out of copyright, arranged here for practice. */
  function practiceSongs() {
    const C = 60, D = 62, E = 64, F = 65, G = 67, A = 69, C5 = 72;
    const q = (n) => [n, 1], h = (n) => [n, 2];
    const tw = (syl, notes, chords) => ({ syl, notes, chords });
    const A1 = [q(C), q(C), q(G), q(G), q(A), q(A), h(G)], A2 = [q(F), q(F), q(E), q(E), q(D), q(D), h(C)];
    const B1 = [q(G), q(G), q(F), q(F), q(E), q(E), h(D)];
    const cA1 = [[48, 4], [53, 2], [48, 2]], cA2 = [[53, 2], [48, 2], [55, 2], [48, 2]];
    const cB = [[48, 2], [53, 2], [48, 2], [55, 2]];
    const twinkle = writeKar({
      title: 'Twinkle, Twinkle, Little Star', artist: 'Traditional', bpm: 104, sig: [4, 4], unit: 480, barUnits: 4, beatUnits: 1, hatPerUnit: 2,
      kick: [0, 2], snare: [1, 3], introBars: 2, introChord: 48, paragraph: 2,
      lines: [
        tw(['Twin', 'kle, ', 'twin', 'kle, ', 'lit', 'tle ', 'star,'], A1, cA1),
        tw(['How ', 'I ', 'won', 'der ', 'what ', 'you ', 'are!'], A2, cA2),
        tw(['Up ', 'a', 'bove ', 'the ', 'world ', 'so ', 'high,'], B1, cB),
        tw(['Like ', 'a ', 'dia', 'mond ', 'in ', 'the ', 'sky.'], B1, cB),
        tw(['Twin', 'kle, ', 'twin', 'kle, ', 'lit', 'tle ', 'star,'], A1, cA1),
        tw(['How ', 'I ', 'won', 'der ', 'what ', 'you ', 'are!'], A2, cA2),
      ],
    });
    const e3 = (n) => [n, 3], e2 = (n) => [n, 2], e1 = (n) => [n, 1], e6 = (n) => [n, 6];
    const row = () => [
      tw(['Row, ', 'row, ', 'row ', 'your ', 'boat,'], [e3(C), e3(C), e2(C), e1(D), e3(E)], [[48, 6], [48, 6]]),
      tw(['Gent', 'ly ', 'down ', 'the ', 'stream.'], [e2(E), e1(D), e2(E), e1(F), e6(G)], [[48, 6], [48, 6]]),
      tw(['Mer', 'ri', 'ly, ', 'mer', 'ri', 'ly, ', 'mer', 'ri', 'ly, ', 'mer', 'ri', 'ly,'],
        [C5, C5, C5, G, G, G, E, E, E, C, C, C].map(e1), [[48, 6], [48, 6]]),
      tw(['Life ', 'is ', 'but ', 'a ', 'dream.'], [e2(G), e1(F), e2(E), e1(D), e6(C)], [[43, 6], [48, 6]]),
    ];
    const boat = writeKar({
      title: 'Row, Row, Row Your Boat', artist: 'Traditional', bpm: 112, sig: [6, 8], unit: 240, barUnits: 6, beatUnits: 3, hatPerUnit: 1,
      kick: [0], snare: [3], introBars: 2, introChord: 48, paragraph: 2,
      lines: row().concat(row()),
    });
    return [
      { name: 'Twinkle, Twinkle, Little Star.kar', bytes: twinkle },
      { name: 'Row, Row, Row Your Boat.kar', bytes: boat },
    ];
  }

  global.Engine = { setBank, BANKS, parseMidi, extractMidiLyrics, parseLrc, buildLrc, lrcStamp, MidiPlayer, MediaPlayer, practiceSongs, writeKar, unlock, loadVoice, setTone, soundInfo, _sound: Sound };
})(typeof window !== 'undefined' ? window : globalThis);
