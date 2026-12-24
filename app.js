/* MJN KaraOK: screens, songbook, queue and song maker. */
(function () {
  'use strict';
  const BUILD = 29.2;                                                  // shown in Settings, and told to remotes
  const $ = (id) => document.getElementById(id);
  const E = window.Engine;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('encore.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('encore.' + k, JSON.stringify(v)); } catch (e) {} },
  };

  /* ---------- songs kept in this browser ---------- */
  const forStore = (s) => {                                         // a song on the song drive keeps its file on the drive, not in here
    if (!s.usb || !(s.blob || (s.usb.vocal && s.vocal))) return s;
    const c = Object.assign({}, s); delete c.blob; if (s.usb.vocal) delete c.vocal; return c;
  };
  const store = {
    db: null, ok: false,
    open() {
      return new Promise((res) => {
        try {
          const r = indexedDB.open('encore-karaoke', 2);
          r.onupgradeneeded = () => {
            for (const name of ['songs', 'bgs']) if (!r.result.objectStoreNames.contains(name)) r.result.createObjectStore(name, { keyPath: 'id' });
          };
          r.onsuccess = () => { this.db = r.result; this.ok = true; res(true); };
          r.onerror = r.onblocked = () => res(false);
        } catch (e) { res(false); }
      });
    },
    all(name) {
      name = name || 'songs';
      if (!this.ok) return Promise.resolve([]);
      return new Promise((res) => {
        try { const q = this.db.transaction(name).objectStore(name).getAll(); q.onsuccess = () => res(q.result || []); q.onerror = () => res([]); } catch (e) { res([]); }
      });
    },
    put(song) {
      if (!this.ok || song.demo) return Promise.resolve(!!song.demo);
      return new Promise((res) => {
        try { const tx = this.db.transaction('songs', 'readwrite'); tx.objectStore('songs').put(forStore(song)); tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => res(false); } catch (e) { res(false); }
      });
    },
    putMany(list) {                                               // thousands of songs in a few steps, not one step each
      if (!this.ok) return Promise.resolve(false);
      const step = (from) => new Promise((res) => {
        try { const tx = this.db.transaction('songs', 'readwrite'), os = tx.objectStore('songs'); for (const s of list.slice(from, from + 4000)) os.put(forStore(s)); tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => res(false); } catch (e) { res(false); }
      });
      return (async () => { for (let i = 0; i < list.length; i += 4000) if (!(await step(i))) return false; return true; })();
    },
    delMany(ids) {
      if (!this.ok || !ids.length) return Promise.resolve(false);
      return new Promise((res) => {
        try { const tx = this.db.transaction('songs', 'readwrite'), os = tx.objectStore('songs'); for (const id of ids) os.delete(id); tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => res(false); } catch (e) { res(false); }
      });
    },
    putTo(name, rec) {
      if (!this.ok) return Promise.resolve(false);
      return new Promise((res) => {
        try { const tx = this.db.transaction(name, 'readwrite'); tx.objectStore(name).put(rec); tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => res(false); } catch (e) { res(false); }
      });
    },
    del(id, name) {
      name = name || 'songs';
      if (!this.ok) return Promise.resolve(false);
      return new Promise((res) => {
        try { const tx = this.db.transaction(name, 'readwrite'); tx.objectStore(name).delete(id); tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => res(false); } catch (e) { res(false); }
      });
    },
  };

  const S = {
    songs: [], queue: [], cur: null, player: null, lines: [], li: 0, slotLine: [-2, -2],
    key: 0, tempo: 100, digits: '', digitsTimer: null, endTimer: null, qid: 0, lastSec: -1,
    autoNext: LS.get('autoNext', true), volume: LS.get('volume', 80), guide: LS.get('guide', 100), warnedSave: false,
    bass: LS.get('bass', 0), treble: LS.get('treble', 0),
    filter: 'popular', sort: LS.get('sort', 'num'), playlists: LS.get('playlists', []), pl: null, scoring: false, skipTo: 0, nameFor: null,
  };
  /* choices made in Settings and the Mixer; old saved values keep working because missing ones fall back to these */
  const P = Object.assign({ vocalOn: true, lastGuideVoice: 'aah', vocalLevel: 100, duetLevel: 100, guideVoice: 'instrument', suggest: true, bank: 'standard', mic2Wanted: false, mic2Device: '', mic2Level: 100, mic2Echo: 'light', micSide: 'both', mic2Side: 'both', micMute: false, mic2Mute: false, sayNum: true, qrCorner: true, autoFull: !!(window.ENCORE && window.ENCORE.tv), font: 'rounded', size: 100, colour: 'gold', score: true, cheer: true, count: 'dots', skin: 'teal', bg: 'lights', bgEvery: 10,
    mixBass: 100, mixDrums: 100, mixOthers: 100, echo: 'normal', record: false, micWanted: false, micEcho: 'light', micLevel: 100, micMonitor: false, micDevice: '', lyPos: 'middle' }, LS.get('prefs', {}));
  if (P.score === true) P.score = 'fun'; else if (P.score === false) P.score = 'off';      // older saved choice was on or off
  if (!['fun', 'mic', 'off'].includes(P.score)) P.score = 'fun';
  const Mic = window.Mic;
  const MIC_OK = !!(Mic && Mic.supported());
  const setPref = (k, v) => { P[k] = v; LS.set('prefs', P); };
  const midiP = new E.MidiPlayer();
  const mediaP = new E.MediaPlayer($('media'));
  const WEB = !!(window.ENCORE && window.ENCORE.standalone);     // the installable site; the hosted page cannot reach other sites

  /* ---------- YouTube, played by YouTube's own embedded player ---------- */
  const ytP = {
    kind: 'yt', state: 'idle', onend: null, onerror: null, player: null, ready: null, vol: 0.8, onState: null, onErr: null,
    get canKey() { return false; },
    get hasGuide() { return false; },
    get time() { try { return (this.player && this.player.getCurrentTime && this.player.getCurrentTime()) || 0; } catch (e) { return 0; } },
    get duration() { try { return (this.player && this.player.getDuration && this.player.getDuration()) || 0; } catch (e) { return 0; } },
    api() {
      if (this.ready) return this.ready;
      this.ready = new Promise((res, rej) => {
        if (window.YT && window.YT.Player) { res(); return; }
        const prev = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => { if (prev) prev(); res(); };
        const tag = document.createElement('script');
        tag.src = 'https://www.youtube.com/iframe_api';
        tag.onerror = () => rej(new Error('YouTube could not be reached. Check the internet connection.'));
        document.head.appendChild(tag);
        setTimeout(() => rej(new Error('YouTube took too long to answer. Check the internet connection.')), 15000);
      });
      this.ready.catch(() => { this.ready = null; });
      return this.ready;
    },
    async load(videoId) {
      await this.api();
      this.state = 'loading';
      await new Promise((resolve, reject) => {
        let settled = false;
        const ok = () => { if (!settled) { settled = true; resolve(); } };
        this.onState = (e) => {
          const Y = window.YT.PlayerState;
          if (e.data === Y.PLAYING) { this.state = 'playing'; ok(); }
          else if (e.data === Y.PAUSED) { if (this.state !== 'idle') this.state = 'paused'; }
          else if (e.data === Y.ENDED) { if (this.state !== 'idle') { this.state = 'ended'; if (this.onend) this.onend(); } }
        };
        this.onErr = (e) => {
          const c = e.data;
          const err = new Error(c === 101 || c === 150 ? 'The owner of this video does not let it play inside other apps, so it opens on YouTube in your browser.'
            : c === 100 ? 'This video is no longer on YouTube.' : 'YouTube could not play this video here.');
          if (!settled) { settled = true; reject(err); } else if (this.onerror) this.onerror(err);
        };
        const fallback = () => setTimeout(() => { if (this.state === 'loading') this.state = 'paused'; ok(); }, 5000);   // autoplay refused: its own play button shows
        if (this.player && this.player.loadVideoById) { this.player.loadVideoById(videoId); fallback(); return; }
        this.player = new window.YT.Player('ytPlayer', {
          videoId, width: '100%', height: '100%',
          playerVars: { autoplay: 1, playsinline: 1, rel: 0, origin: location.origin },
          events: {
            onReady: (e) => { try { e.target.setVolume(Math.round(this.vol * 100)); e.target.playVideo(); } catch (x) {} fallback(); },
            onStateChange: (e) => { if (this.onState) this.onState(e); },
            onError: (e) => { if (this.onErr) this.onErr(e); },
          },
        });
      });
    },
    play() { try { this.player.playVideo(); } catch (e) {} return Promise.resolve(); },
    pause() { try { this.player.pauseVideo(); } catch (e) {} },
    stop() { try { this.player.stopVideo(); } catch (e) {} },
    seek(sec) { try { this.player.seekTo(sec, true); } catch (e) {} },
    setTempo(r) { try { this.player.setPlaybackRate(r); } catch (e) {} },
    setKey() {}, setGuide() {},
    setVolume(v) { this.vol = v; try { this.player.setVolume(Math.round(v * 100)); } catch (e) {} },
    title() { try { const d = this.player.getVideoData(); return (d && d.title) || ''; } catch (e) { return ''; } },
    unload() { this.state = 'idle'; this.onend = null; this.onerror = null; try { if (this.player && this.player.stopVideo) this.player.stopVideo(); } catch (e) {} },
  };
  const stage = $('stage');
  const slots = [$('slotA'), $('slotB')];

  /* ---------- small helpers ---------- */
  let toastTimer = null;
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3600);
  }
  const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const uid = () => 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const songByNum = (n) => S.songs.find((s) => s.num === n);
  function nextNum() {
    let max = 10000;
    for (const s of S.songs) max = Math.max(max, parseInt(s.num, 10) || 0);
    return String(Math.min(99999, max + 1)).padStart(5, '0');
  }
  const label = (s) => s.num + '  ' + s.title + (s.artist ? ' · ' + s.artist : '');
  const online = (s) => !s.blob && !!(s.cloud || s.usb);          // listed from Google Drive or the song drive, file not loaded yet
  const hasLyrics = (s) => !!s.lrc || !!s.builtIn || (online(s) && (s.kind === 'midi' || !!(s.cloud && s.cloud.lrcId) || !!(s.usb && s.usb.lrc)));
  const sortSongs = () => S.songs.sort((a, b) => (a.num < b.num ? -1 : a.num > b.num ? 1 : 0));
  const KEYS = new WeakMap();                  // each song's folded title and artist, for the songbook (see keyOf)
  async function save(song) {
    const was = KEYS.get(song);                // the songbook's sorted lists are rebuilt only when a title or artist changed
    if (!was || was.src !== song.title + '\u0001' + (song.artist || '')) S.rev = (S.rev || 0) + 1;
    if (song.demo) {                          // practice songs are not stored as files; keep only what you changed about them
      const m = LS.get('demoMeta', {});
      m[song.id] = { fav: !!song.fav, best: song.best || 0, lastSung: song.lastSung || 0, sung: song.sung || 0, lrc: song.lrc || null, offset: song.offset || 0, key: song.key || 0, tempo: song.tempo || 0 };
      LS.set('demoMeta', m);
      if (song.vocal || song.duet || song.hadVoices) {           // their sing-along voices are files, so they go in the song store under a side record
        song.hadVoices = !!(song.vocal || song.duet);
        await store.put({ id: 'voices-' + song.id, vocal: song.vocal || null, duet: song.duet || null, vocalAt: song.vocalAt || 0, duetAt: song.duetAt || 0 });
      }
      return;
    }
    const ok = await store.put(song);
    if (!ok && !S.warnedSave) { S.warnedSave = true; toast('This browser did not save the song. It stays until you close the page.'); }
  }
  const typing = (t) => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  const DIALOGS = ['dlgAdd', 'dlgEdit', 'dlgMake', 'dlgSet', 'dlgName', 'dlgTakes', 'dlgRemote', 'dlgDrive', 'dlgAsk', 'dlgMix'];
  const dialogOpen = () => DIALOGS.some((id) => !$(id).hidden);

  /* ---------- stage ---------- */
  function setMode(m) { if (stage.dataset.mode !== m) stage.dataset.mode = m; }

  function renderSlot(i, lineIdx) {
    if (S.slotLine[i] === lineIdx) return;
    S.slotLine[i] = lineIdx;
    const slot = slots[i];
    slot.textContent = '';
    slot._line = null;
    const line = lineIdx >= 0 ? S.lines[lineIdx] : null;
    if (!line) return;
    const wrap = el('div', 'line'), base = el('div', 'base'), fill = el('div', 'fill', line.text);
    fill.setAttribute('aria-hidden', 'true');
    for (const s of line.syl) base.appendChild(el('span', '', s.text));
    wrap.append(base, fill);
    slot.appendChild(wrap);
    const w = base.offsetWidth, room = slot.clientWidth;
    if (w > room && room > 0) wrap.style.transform = 'scale(' + (room / w).toFixed(4) + ')';
    slot._line = line; slot._fill = fill; slot._w = w;
    slot._spans = Array.from(base.children, (sp) => ({ l: sp.offsetLeft, w: sp.offsetWidth }));
    slot._x = -1;
  }
  function paintSlot(i, t) {
    const slot = slots[i], line = slot._line;
    if (!line) return;
    let x = 0;
    if (t >= line.t1) x = slot._w + 4;
    else if (t > line.t0) {
      let k = 0;
      while (k + 1 < line.syl.length && line.syl[k + 1].t <= t) k++;
      const s = line.syl[k], sp = slot._spans[k];
      const f = Math.max(0, Math.min(1, (t - s.t) / Math.max(0.01, s.e - s.t)));
      x = sp.l + sp.w * f;
    }
    x = Math.round(x * 2) / 2;
    if (x !== slot._x) { slot._x = x; slot._fill.style.clipPath = 'inset(-30% ' + Math.max(0, slot._w - x) + 'px -30% -5%)'; }
  }
  function clearSlots() { renderSlot(0, -1); renderSlot(1, -1); }
  function redrawSlots() { const keep = S.slotLine.slice(); S.slotLine = [-2, -2]; renderSlot(0, keep[0]); renderSlot(1, keep[1]); }

  function showCount(lead) {
    const c = $('count');
    if (lead == null || P.count === 'off') { c.hidden = true; return; }
    const on = Math.ceil(lead);
    if (c.hidden || c._on !== on || c._style !== P.count) {
      c._on = on; c._style = P.count; c.textContent = '';
      c.classList.toggle('digit', P.count === 'numbers');
      if (P.count === 'numbers') c.textContent = String(on);
      else for (let i = 3; i >= 1; i--) c.appendChild(el('i', i <= on ? '' : 'off'));
      c.hidden = false;
    }
  }

  function offerSkip(target) {              // a long stretch of music only: offer to jump to just before the next line
    const b = $('btnSkip');
    if (target == null || !S.player || S.player.kind === 'yt') { if (!b.hidden) b.hidden = true; return; }
    S.skipTo = Math.max(0, target + ((S.cur && S.cur.offset) || 0));
    if (b.hidden) b.hidden = false;
  }

  function frame() {
    requestAnimationFrame(frame);
    const p = S.player, song = S.cur;
    Voices.sync();
    if (!song || !p) return;
    const t = p.time, d = p.duration || 0;
    $('seekFill').style.width = (d ? Math.min(100, (t / d) * 100) : 0) + '%';
    const sec = Math.floor(t);
    if (sec !== S.lastSec) { S.lastSec = sec; $('nowTime').textContent = fmt(t) + ' / ' + fmt(d); $('seek').setAttribute('aria-valuenow', d ? Math.round((t / d) * 100) : 0); }
    const icon = p.state === 'playing' ? '#i-pause' : '#i-play';
    if ($('playIcon').getAttribute('href') !== icon) $('playIcon').setAttribute('href', icon);

    if (S.scoring) return;
    if (p.kind === 'yt') { setMode('yt'); offerSkip(null); return; }
    if (song.kind === 'video') { setMode('video'); offerSkip(null); return; }
    const n = S.lines.length;
    if (!n) { setMode('title'); offerSkip(null); return; }
    const lt = t - (song.offset || 0);
    const first = S.lines[0].t0;
    if (lt < Math.max(first - 5, Math.min(2.5, first - 2))) { setMode('title'); showCount(null); offerSkip(first - lt > 8 ? first - 4 : null); return; }
    setMode('lyrics');
    let i = S.li;
    if (i > n || (i > 0 && lt < S.lines[i - 1].t1)) i = 0;
    while (i < n && lt >= S.lines[i].t1) i++;
    S.li = i;
    const prev = i > 0 ? S.lines[i - 1] : null;
    if (i >= n) {
      showCount(null); offerSkip(null);
      if (lt > prev.t1 + 1.5) { clearSlots(); $('interlude').hidden = false; } else { paintSlot(0, lt); paintSlot(1, lt); }
      return;
    }
    const cur = S.lines[i];
    const lead = cur.t0 - lt;
    const gap = cur.t0 - (prev ? prev.t1 : 0);
    offerSkip(lead > 8 ? cur.t0 - 4 : null);
    if (prev && gap > 8 && lead > 5) {                          // a long break between verses
      showCount(null);
      if (lt > prev.t1 + 1.5) { clearSlots(); $('interlude').hidden = false; } else { paintSlot(0, lt); paintSlot(1, lt); }
      return;
    }
    $('interlude').hidden = true;
    const other = lead > 0 && prev && lt - prev.t1 < 0.6 ? i - 1 : (i + 1 < n ? i + 1 : -1);
    renderSlot(i % 2, i);
    renderSlot((i + 1) % 2, other);
    paintSlot(0, lt); paintSlot(1, lt);
    showCount((gap >= 4 || (!prev && cur.t0 >= 3)) && lead > 0 && lead <= 3 ? lead : null);
  }

  /* ---------- playing songs ---------- */
  function haltPlayers() {
    clearTimeout(S.endTimer); Fx.stop('roll', 0.05); Voices.stop();
    midiP.onend = null; mediaP.onend = null;
    midiP.unload(); mediaP.unload(); ytP.unload();
    S.player = null; S.lines = []; S.li = 0;
    clearSlots();
    $('tapstart').hidden = true; $('interlude').hidden = true; showCount(null);
    S.scoring = false; $('btnSkip').hidden = true;
    if (S.cur) finishTake(S.cur);
    Scorer.stop();
    $('seekFill').style.width = '0%';
    $('playIcon').setAttribute('href', '#i-play');
  }
  function toIdle() { haltPlayers(); S.cur = null; setMode('idle'); if (S.full && S.fullAuto) setFull(false); renderAll(); }

  function applyControls() {
    const p = S.player;
    $('keyOut').textContent = (S.key > 0 ? '+' : '') + S.key;
    $('tempoOut').textContent = S.tempo + '%';
    renderLyOffset();
    $('dialKey').classList.toggle('off', !!p && !p.canKey);
    $('dialKey').title = p && !p.canKey ? 'Key change works on MIDI and KAR songs' : '';
    renderVocal();
    if (!p) return;
    if (p.setGuideVoice) p.setGuideVoice(P.guideVoice === 'aah' ? 52 : P.guideVoice === 'ooh' ? 53 : -1);
    p.setVolume(S.volume / 100); p.setGuide(S.guide / 100); p.setTempo(S.tempo / 100); p.setKey(p.canKey ? S.key : 0);
    remember();
    if (p.kind === 'midi') { p.setMix({ bass: P.mixBass / 100, drums: P.mixDrums / 100, others: P.mixOthers / 100 }); p.setEcho(P.echo); }
  }

  async function tryPlay() {
    const p = S.player;
    if (!p) return;
    try {
      if (!(await E.unlock())) { $('tapstart').hidden = false; return; }
      Fx.warm();
      if (p.kind === 'midi' && !E.soundInfo().kind) $('nowTime').textContent = 'Loading instruments…';
      await p.play();
      Fx.stop('clap', 1.2);
      S.lastSec = -1; renderSound();
      p.setVolume(S.volume / 100);
      $('tapstart').hidden = true;
    } catch (e) {
      if (e && e.name === 'NotAllowedError') $('tapstart').hidden = false; else toast(e.message || 'The song could not start.');
    }
  }

  async function startSong(song) {
    haltPlayers();
    if (P.autoFull && !S.full) setFull(true, true);
    S.cur = song; S.lastSec = -1; S.curBy = S.nextBy || ''; S.nextBy = '';
    S.key = Math.max(-6, Math.min(6, song.key | 0));               // the key, tempo and lyric timing used last time for this song
    S.tempo = song.tempo >= 50 && song.tempo <= 150 ? song.tempo : 100;
    song.lastSung = Date.now();
    if (P.bgEvery === 0) BG.next();
    $('tcNum').textContent = song.num; $('tcTitle').textContent = song.title; $('tcBy').textContent = song.artist || '';
    $('tcNote').hidden = true;
    setMode('title');
    renderAll();
    if (song.kind === 'link') {
      const outside = (why) => {                                  // the video cannot play here: hand it to the browser
        S.player = null;
        $('lkNum').textContent = song.num; $('lkTitle').textContent = song.title + (song.artist ? ' · ' + song.artist : '');
        $('lkOpen').href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(song.yt);
        if (why && $('lkWhy')) $('lkWhy').textContent = why;
        $('nowTime').textContent = 'On YouTube';
        setMode('link');
      };
      song.sung = (song.sung || 0) + 1; save(song);
      if (!WEB) { outside(null); return; }
      S.player = ytP; setMode('yt'); $('nowTime').textContent = 'Loading the video…';
      try {
        await ytP.load(song.yt);
        if (S.cur !== song) return;
        ytP.onend = onSongEnd;
        ytP.onerror = (e) => { if (S.cur === song) outside(e.message); };
        applyControls(); S.lastSec = -1;
        if (song.autoTitle) {                                     // take the real title from YouTube once it is known
          const t = ytP.title();
          if (t) { song.title = t; song.autoTitle = false; save(song); renderAll(); }
        }
      } catch (e) { if (S.cur === song) outside(e.message); }
      return;
    }
    try {
      let lines = [];
      if (online(song)) {
        await fetchRemote(song, (pc) => { if (S.cur === song) $('nowTime').textContent = 'Getting the song from Google Drive… ' + pc + '%'; });
        if (S.cur !== song) return;
      }
      if (song.kind === 'midi') {
        const midi = E.parseMidi(await song.blob.arrayBuffer());
        await midiP.load(null, midi);
        lines = song.lrc ? E.parseLrc(song.lrc).lines : E.extractMidiLyrics(midi).lines;
        if (S.cur !== song) return;
        S.player = midiP;
      } else {
        await mediaP.load(song.blob);
        if (S.cur !== song) return;
        lines = song.lrc ? E.parseLrc(song.lrc).lines : [];
        S.player = mediaP;
      }
      S.lines = lines;
    } catch (e) {
      toast(song.title + ': ' + (e.message || 'could not be opened.'));
      S.cur = null; S.player = null;
      if (S.queue.length) playNext(); else toIdle();
      return;
    }
    $('tcNote').hidden = song.kind === 'video' || S.lines.length > 0;
    S.player.onend = onSongEnd;
    applyControls();
    if (song.vocal || song.duet) { try { await E.unlock(); } catch (e) {} Voices.load(song); }
    renderAll();
    if (!$('dlgMix').hidden) renderMixer();
    await tryPlay();
    if (S.cur !== song) return;
    if (MIC_OK && P.micWanted && !Mic.on) { try { await micOn(true); } catch (e) {} }
    if (MIC_OK && Mic2 && P.mic2Wanted && !Mic2.on) { try { await micStart(MICS[1], true); } catch (e) {} }
    Scorer.begin();
    if (P.record && Mic && Mic.on && Mic.recStart()) S.takeAt = S.player ? S.player.time : 0;
    song.sung = (song.sung || 0) + 1; save(song);
  }

  /* ---------- voices that sing along: a singer's vocal track, and your own voice kept for a duet ---------- */
  /* Each is an audio file played in step with the song: it follows the song's time and tempo, and pauses and skips
     with it. It does not follow a key change. */
  const Voices = {
    tracks: { vocal: null, duet: null },
    make(name) {
      const a = new Audio(); a.preload = 'auto'; a.preservesPitch = true;
      const s = E._sound; let g = null;
      try { if (s.ctx) { const src = s.ctx.createMediaElementSource(a); g = s.ctx.createGain(); src.connect(g); g.connect(s.input); } } catch (e) { g = null; }
      return { name, el: a, gain: g, url: null, song: null, at: 0 };
    },
    level(name) { return name === 'vocal' ? (P.vocalOn ? P.vocalLevel / 100 : 0) : P.duetLevel / 100; },
    load(song) {
      for (const name of ['vocal', 'duet']) {
        const blob = song && (name === 'vocal' ? song.vocal : song.duet);
        let tr = this.tracks[name];
        if (!blob) { if (tr) this.clear(tr); continue; }
        if (!tr) { if (!E._sound.ctx) continue; tr = this.tracks[name] = this.make(name); }
        if (tr.song === song && tr.blob === blob) continue;
        this.clear(tr);
        tr.song = song; tr.blob = blob; tr.at = (name === 'vocal' ? song.vocalAt : song.duetAt) || 0;
        tr.url = URL.createObjectURL(blob); tr.el.src = tr.url; tr.el.load();
      }
      this.apply();
    },
    clear(tr) { tr.el.pause(); if (tr.url) URL.revokeObjectURL(tr.url); tr.url = null; tr.song = null; tr.blob = null; tr.el.removeAttribute('src'); try { tr.el.load(); } catch (e) {} },
    stop() { for (const tr of Object.values(this.tracks)) if (tr) this.clear(tr); },
    apply() {
      for (const tr of Object.values(this.tracks)) {
        if (!tr) continue;
        const v = this.level(tr.name);
        if (tr.gain) tr.gain.gain.value = v; else tr.el.volume = Math.min(1, v);
      }
    },
    sync() {                                                       // called on every frame
      const p = S.player;
      for (const tr of Object.values(this.tracks)) {
        if (!tr || !tr.url) continue;
        const el = tr.el, want = p ? p.time - tr.at : -1, dur = isFinite(el.duration) ? el.duration : Infinity;
        const go = !!p && p.state === 'playing' && want >= 0 && want < dur && S.cur === tr.song && !S.scoring;
        if (!go) { if (!el.paused) el.pause(); continue; }
        const rate = p.kind === 'midi' ? p.rate : (S.tempo / 100);
        if (Math.abs(el.playbackRate - rate) > 0.001) el.playbackRate = rate;
        if (el.paused) { try { el.currentTime = want; } catch (e) {} el.play().catch(() => {}); }
        else if (Math.abs(el.currentTime - want) > 0.25) { try { el.currentTime = want; } catch (e) {} }
      }
    },
  };
  /* The Vocal button: the song's vocal track when it has one, otherwise a singing voice on the melody line. */
  function vocalKind() {
    const s = S.cur, p = S.player;
    if (!s || !p) return '';
    if (s.vocal) return 'track';
    if (p.kind === 'midi' && p.hasGuide) return 'voice';
    return '';
  }
  function vocalOn() { const k = vocalKind(); return k === 'track' ? !!P.vocalOn : k === 'voice' ? P.guideVoice !== 'instrument' : false; }
  function toggleVocal(want) {
    const k = vocalKind();
    if (!k) { toast(S.cur ? 'This song has no vocal track or melody part. Add a vocal track from the song\'s ⋯ menu.' : 'Start a song first.'); return; }
    const on = want == null ? !vocalOn() : !!want;
    if (k === 'track') { setPref('vocalOn', on); Voices.apply(); }
    else {
      if (on) setPref('guideVoice', P.lastGuideVoice === 'ooh' ? 'ooh' : 'aah');
      else { if (P.guideVoice !== 'instrument') setPref('lastGuideVoice', P.guideVoice); setPref('guideVoice', 'instrument'); }
      if (on && S.guide < 60) { S.guide = 100; LS.set('guide', 100); }
      applyControls();
    }
    renderVocal();
    if (!$('dlgMix').hidden) renderMixer();
    toast(on ? (k === 'track' ? 'Vocal track on.' : 'A voice sings the melody.') : 'Vocal off.');
  }
  function renderVocal() {
    const b = $('btnVocal'), k = vocalKind();
    b.classList.toggle('none', !k);
    b.setAttribute('aria-pressed', String(vocalOn()));
    b.title = k === 'track' ? 'The singer\'s vocal track on or off (V)' : k === 'voice' ? 'A voice singing the melody on or off (V)' : 'No vocal for this song';
  }
  $('btnVocal').addEventListener('click', () => toggleVocal());

  /* a vocal file goes with the song of the same name: "Song.mid" and "Song (vocal).mp3", or "Song - vocals.mp3" */
  const VOCAL_RE = /^(.*?)\s*(?:[\(\[]\s*(?:vocals?|voice|guide vocals?)\s*[\)\]]|[-_.]\s*(?:vocals?|voice))$/i;
  const vocalBase = (base) => { const m = String(base || '').match(VOCAL_RE); return m && m[1] ? m[1].trim() : ''; };

  /* ---------- a suggested song to sing next, in a corner of the stage ---------- */
  const Suggest = {
    song: null, until: 0,
    pick() {
      const pool = S.songs;
      if (pool.length < 3) return null;
      const skip = new Set([S.cur].concat(S.queue.map((q) => q.song))), recent = Date.now() - 4 * 3600e3;
      const ok = (s) => s && !skip.has(s) && !(s.lastSung > recent) && !(s.kind === 'link' && !navigator.onLine) && s !== this.song;
      if (S.cur && S.cur.artist && Math.random() < 0.35) {             // sometimes another song by the same singer
        const a = S.cur.artist, same = pool.filter((s) => s.artist === a && ok(s));
        if (same.length) return same[Math.floor(Math.random() * same.length)];
      }
      for (let i = 0; i < 40; i++) { const s = pool[Math.floor(Math.random() * pool.length)]; if (ok(s)) return s; }
      return pool.find(ok) || null;
    },
    tick() {
      const box = $('suggest'), mode = stage.dataset.mode, p = S.player;
      let want = false;
      if (P.suggest && S.songs.length >= 3 && !S.digits) {
        if (!S.cur) want = mode === 'idle';
        else if (mode === 'score') want = !S.queue.length;
        else if (!S.queue.length && p && p.duration > 0 && p.time > Math.max(p.duration * 0.6, p.duration - 35)) want = true;     // near the end, when nobody has reserved a song
      }
      if (!want) { if (!box.hidden) box.hidden = true; return; }
      if (!this.song || Date.now() > this.until || !S.songs.includes(this.song)) {
        const s = this.pick();
        if (!s) { box.hidden = true; return; }
        this.song = s; this.until = Date.now() + 12000;
        $('sgNum').textContent = s.num; $('sgTitle').textContent = s.title; $('sgArtist').textContent = s.artist || '';
        $('sgHint').textContent = TOUCH && !TV ? 'Tap the number boxes and type it to sing' : 'Type the number to sing it';
        box.hidden = true; void box.offsetWidth;                       // replay the slide-in
      }
      box.hidden = false;
    },
  };
  setInterval(() => Suggest.tick(), 1000);

  /* ---------- short sounds: spoken numbers, the clap, the drum roll ---------- */
  const Fx = {
    bufs: new Map(), loading: new Map(), cur: new Map(),
    ctx() { const s = E._sound; return s && s.ctx && s.ctx.state === 'running' ? s : null; },
    load(name) {
      if (this.bufs.has(name)) return Promise.resolve(this.bufs.get(name));
      if (this.loading.has(name)) return this.loading.get(name);
      const job = (async () => {
        const s = E._sound; if (!s || !s.ctx) return null;
        const r = await fetch('sounds/' + name + '.mp3'); if (!r.ok) return null;
        const buf = await s.ctx.decodeAudioData(await r.arrayBuffer());
        this.bufs.set(name, buf); return buf;
      })().catch(() => null).finally(() => this.loading.delete(name));
      this.loading.set(name, job); return job;
    },
    warm() { if (!this.ctx()) return; for (let i = 0; i < 10; i++) this.load('say-' + i); this.load('yehey-clap'); },
    play(name, level, slot) {                                     // slot: a second sound in the same slot cuts the first
      const s = this.ctx(), buf = this.bufs.get(name);
      if (!s || !buf) return null;
      if (slot) this.stop(slot, 0.03);
      const src = s.ctx.createBufferSource(), g = s.ctx.createGain();
      src.buffer = buf; g.gain.value = level; src.connect(g); g.connect(s.input); src.start();
      if (slot) { this.cur.set(slot, { src, g }); src.onended = () => { if (this.cur.get(slot) && this.cur.get(slot).src === src) this.cur.delete(slot); }; }
      return src;
    },
    stop(slot, fade) {
      const c = this.cur.get(slot), s = this.ctx();
      if (!c || !s) return;
      this.cur.delete(slot);
      const now = s.ctx.currentTime, f = fade || 0.05;
      try { c.g.gain.cancelScheduledValues(now); c.g.gain.setValueAtTime(c.g.gain.value, now); c.g.gain.linearRampToValueAtTime(0, now + f); c.src.stop(now + f + 0.02); } catch (e) {}
    },
    level() { return Math.max(0.25, S.volume / 100); },
    say(d) {                                                      // the number just pressed, out loud, in the order pressed
      if (!P.sayNum || !/^[0-9]$/.test(d)) return;
      this.sayQ = (this.sayQ || Promise.resolve()).then(async () => {
        if (!this.ctx()) { try { await E.unlock(); } catch (e) {} if (!this.ctx()) return; }
        if (!this.bufs.has('say-' + d)) await this.load('say-' + d);
        this.play('say-' + d, 0.9 * this.level(), 'say');
        if (!this.bufs.has('yehey-clap')) this.warm();
      }).catch(() => {});
    },
    async clap() {
      if (!P.cheer) return null;
      if (!this.ctx()) return null;
      if (!this.bufs.has('yehey-clap')) await this.load('yehey-clap');
      return this.play('yehey-clap', 0.62 * this.level(), 'clap');
    },
    clapLength() { const b = this.bufs.get('yehey-clap'); return b ? b.duration : 7.7; },
    roll(dur) {                                                   // a snare roll that speeds up and swells, made on the spot
      const s = this.ctx(); if (!s) return;
      const ctx = s.ctx, sr = ctx.sampleRate, n = Math.floor(sr * dur), buf = ctx.createBuffer(1, n, sr), d = buf.getChannelData(0);
      let t = 0;
      while (t < dur - 0.02) {
        const k = t / dur, at = Math.floor(t * sr), amp = 0.18 + 0.7 * k * k, len = Math.floor(sr * 0.045);
        for (let i = 0; i < len && at + i < n; i++) {
          const e = Math.exp(-i / (sr * 0.012));
          d[at + i] += ((Math.random() * 2 - 1) * 0.85 + Math.sin(i / sr * 2 * Math.PI * 190) * 0.5) * amp * e;
        }
        t += 1 / (13 + 20 * k) * (0.85 + Math.random() * 0.3);
      }
      const src = ctx.createBufferSource(); src.buffer = buf;
      const bp = ctx.createBiquadFilter(); bp.type = 'peaking'; bp.frequency.value = 2400; bp.gain.value = 6;
      const g = ctx.createGain(); g.gain.value = 0.55 * this.level();
      src.connect(bp); bp.connect(g); g.connect(s.input); src.start();
      this.stop('roll', 0.02); this.cur.set('roll', { src, g });
    },
    hit() {                                                       // the cymbal and boom on the reveal
      const s = this.ctx(); if (!s) return;
      const ctx = s.ctx, sr = ctx.sampleRate, n = Math.floor(sr * 1.6), buf = ctx.createBuffer(1, n, sr), d = buf.getChannelData(0);
      for (let i = 0; i < n; i++) { const x = i / sr; d[i] = (Math.random() * 2 - 1) * Math.exp(-x / 0.45) * 0.55 + Math.sin(2 * Math.PI * 62 * x) * Math.exp(-x / 0.18) * 0.9; }
      const src = ctx.createBufferSource(); src.buffer = buf;
      const g = ctx.createGain(); g.gain.value = 0.5 * this.level();
      src.connect(g); g.connect(s.input); src.start();
    },
  };

  /* ---------- score for fun ---------- */
  const verdict = (n) => (n >= 100 ? 'Perfect!' : n >= 95 ? 'Superstar!' : n >= 88 ? 'Great singing!' : n >= 80 ? 'Nice one!' : 'Good try. Sing it again!');
  function cheer(score) {                    // applause made from short bursts of noise, plus a little chime
    try {
      const snd = E._sound;
      if (!snd.ctx || snd.ctx.state !== 'running') return;
      const ctx = snd.ctx, dur = 2.2 + ((score - 70) / 30) * 1.6, n = Math.floor(ctx.sampleRate * dur);
      const buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
      const claps = Math.floor(dur * (45 + (score - 70) * 3));
      for (let c = 0; c < claps; c++) {
        const start = Math.floor(Math.random() * (n - 2000)), len = 500 + Math.floor(Math.random() * 900), amp = 0.15 + Math.random() * 0.35;
        for (let i = 0; i < len; i++) d[start + i] += (Math.random() * 2 - 1) * amp * Math.exp(-i / (len * 0.22));
      }
      for (let i = 0; i < n; i++) { const t = i / n; d[i] *= Math.min(1, t * 8) * Math.min(1, (1 - t) * 2.5); }
      const level = S.volume / 100, now = ctx.currentTime;
      const src = ctx.createBufferSource(); src.buffer = buf;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1700; bp.Q.value = 0.6;
      const g = ctx.createGain(); g.gain.value = 0.4 * level;
      src.connect(bp); bp.connect(g); g.connect(snd.input); src.start();
      [0, 4, 7, 12].forEach((semi, k) => {
        const o = ctx.createOscillator(), og = ctx.createGain(), at = now + k * 0.09;
        o.frequency.value = 523.25 * Math.pow(2, semi / 12);
        og.gain.setValueAtTime(0.0001, at); og.gain.exponentialRampToValueAtTime(0.14 * level + 0.0001, at + 0.02); og.gain.exponentialRampToValueAtTime(0.0001, at + 0.7);
        o.connect(og); og.connect(snd.input); o.start(at); o.stop(at + 0.75);
      });
    } catch (e) {}
  }
  function showScore(song, then) {
    S.scoring = true;
    offerSkip(null); showCount(null); $('interlude').hidden = true; clearSlots();
    const heard = Scorer.end();
    const real = P.score === 'mic' && heard && heard.heard;
    const silent = P.score === 'mic' && heard && !heard.heard;
    const score = real ? heard.score : Math.round(70 + 30 * Math.pow(Math.random(), 0.55));
    const pct = (x) => Math.round(x * 100) + '%';
    $('scNote').textContent = real ? (heard.pitch ? 'From your microphone: you sang ' + pct(Math.min(1, heard.cov)) + ' of the notes, and ' + pct(heard.acc) + ' of your singing was on pitch.'
        : 'From your microphone: you sang through ' + pct(Math.min(1, heard.cov)) + ' of the lines. This song has no melody track to check your pitch against.')
      : silent ? 'Check that the microphone is on and its level moves in the Mixer.'
      : P.score === 'mic' ? (Mic && Mic.on ? 'There was too little singing to measure in this song, so this score is for fun.' : 'The microphone is off, so this score is for fun.')
      : 'A score for fun';
    $('scSong').textContent = song.num + ' · ' + song.title; $('scWord').textContent = ''; $('scNum').textContent = silent ? '–' : '';
    const card = document.querySelector('.scorecard');
    card.classList.remove('reveal', 'spin');
    setMode('score');
    clearTimeout(S.endTimer);
    const hold = (sec) => { clearTimeout(S.endTimer); S.endTimer = setTimeout(then, Math.max(5200, sec * 1000)); };
    if (silent) {
      $('scWord').textContent = 'No singing heard';
      Fx.clap().then((src) => { if (S.scoring) hold(src ? Fx.clapLength() + 0.3 : 6.2); });
      hold(6.2);
      return;
    }
    if (score > (song.best || 0)) song.best = score;
    save(song);
    // the suspense: a drum roll while the numbers spin, slowing down, then the reveal with the clap
    const SUS = 2.8, t0 = performance.now();
    $('scWord').textContent = 'And your score is…';
    card.classList.add('spin');
    Fx.roll(SUS);
    let lastSwap = 0;
    hold(SUS + 9);                                                // a safety net; the real wait is set at the reveal
    (function tick() {
      if (!S.scoring) { Fx.stop('roll', 0.05); return; }
      const now = performance.now(), k = (now - t0) / (SUS * 1000);
      if (k < 1) {
        if (now - lastSwap > 45 + 260 * k * k) { lastSwap = now; $('scNum').textContent = String(40 + Math.floor(Math.random() * 60)); }
        requestAnimationFrame(tick); return;
      }
      Fx.stop('roll', 0.03); Fx.hit();
      $('scNum').textContent = String(score);
      card.classList.remove('spin'); void card.offsetWidth; card.classList.add('reveal');
      $('scWord').textContent = verdict(score);
      Fx.clap().then((src) => { if (S.scoring) hold(src ? Fx.clapLength() + 0.3 : 5.2); });
      if (!P.cheer || !Fx.ctx()) hold(5.2);
    })();
  }
  function onSongEnd() {
    const song = S.cur;
    const go = () => { if (S.queue.length && S.autoNext) playNext(); else toIdle(); };
    clearTimeout(S.endTimer);
    finishTake(song);
    if (P.score !== 'off' && song) S.endTimer = setTimeout(() => { if (S.cur === song) showScore(song, go); }, 600);
    else { Fx.clap(); S.endTimer = setTimeout(go, 2600); }
  }
  function nextPressed() {                   // Next after the last line still earns the score
    if (!S.queue.length && !S.cur) { toast('The queue is empty.'); return; }
    const p = S.player, song = S.cur;
    if (P.score !== 'off' && song && p && !S.scoring && S.lines.length && p.kind !== 'yt' && p.time - (song.offset || 0) > S.lines[S.lines.length - 1].t1) {
      p.onend = null; p.pause(); finishTake(song);
      showScore(song, () => playNext());
      return;
    }
    playNext();
  }
  function playNext() {
    if (!S.queue.length) { toIdle(); return; }
    const it = S.queue.shift(); S.nextBy = it.by || '';
    startSong(it.song);
  }
  const nick = (x) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, 20);
  function reserve(song, by) {
    by = nick(by);
    S.queue.push({ qid: ++S.qid, song, by });
    if (!S.cur) playNext(); else { toast('Reserved ' + song.num + ' · ' + song.title + (by ? ' · ' + by : '')); renderAll(); }
  }

  /* ---------- lists ---------- */
  function tagFor(s) {
    if (s.kind === 'link') return 'YOUTUBE';
    if (s.kind === 'video') return 'VIDEO';
    if (s.kind === 'audio') return 'MUSIC';
    return s.builtIn ? 'KAR' : 'MIDI';
  }
  function songRow(s, opts) {
    const li = el('li', 'song' + (S.cur === s && !opts.queue ? ' playing' : ''));
    li.appendChild(el('span', 'n', s.num));
    const t = el('div', 't'), b = el('b', '', s.title);
    b.appendChild(el('span', 'tag', tagFor(s)));
    if (online(s) && !s.usb) b.appendChild(el('span', 'tag', 'ONLINE'));
    if ((s.kind === 'midi' || s.kind === 'audio') && !hasLyrics(s)) b.appendChild(el('span', 'tag warn', 'NO LYRICS'));
    t.append(b, el('span', '', s.artist || (s.kind === 'link' ? (WEB ? 'Plays from YouTube' : 'Opens on YouTube') : 'Unknown artist')));
    if (!opts.queue && S.filter === 'history' && s.best) b.appendChild(el('span', 'tag', 'BEST ' + s.best));
    li.appendChild(t);
    return li;
  }
  function heartBtn(s) {
    const b = el('button', 'heart' + (s.fav ? ' on' : ''));
    b.type = 'button'; b.title = s.fav ? 'Take out of favorites' : 'Add to favorites'; b.setAttribute('aria-label', b.title); b.setAttribute('aria-pressed', String(!!s.fav));
    b.innerHTML = '<svg><use href="#' + (s.fav ? 'i-heart-on' : 'i-heart') + '"/></svg>';
    b.addEventListener('click', () => { s.fav = !s.fav; save(s); renderBook(); });
    return b;
  }
  const savePlaylists = () => LS.set('playlists', S.playlists);
  const curPlaylist = () => S.playlists.find((x) => x.id === S.pl) || S.playlists[0] || null;
  /* The songbook: sorted lists are built once and kept until a song is added, removed or renamed, and search
     ignores accents, capitals and punctuation, takes words in any order, and puts the best matches first. */
  const fold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const initial = (x) => (/^[a-z]/.test(x) ? x[0].toUpperCase() : x ? '#' : '');
  function keyOf(s) {
    const src = s.title + '\u0001' + (s.artist || '');
    let k = KEYS.get(s);
    if (!k || k.src !== src) { const ti = fold(s.title), ar = fold(s.artist); k = { src, t: ti, a: ar, all: ' ' + ti + ' ' + ar + ' ', tl: initial(ti), al: initial(ar) }; KEYS.set(s, k); }
    return k;
  }
  /* Categories: Pinoy, International, Others. Songs come with no labels, so each one is sorted by its artist (known
     Filipino artists, and artists whose titles are mostly Filipino) and by the words of its title (Tagalog, Bisaya,
     Ilocano). Others: songs with no artist, and labels such as Gospel, Christmas or Children's songs. */
  const CAT_STRONG = new Set(('ang ng mga ikaw ako akin kita mahal puso pusong pag-ibig pagibig ibig bakit kung kapag kahit hindi wala walang huwag wag paano saan kailan sino sana muli ngayon bukas kahapon pangarap tadhana salamat ligaya lungkot sakit '
    + 'langit ulan luha halik sayo sakin natin tayo kami sila siya lang lamang nang ating aking iyong iyo kanyang irog sinta giliw dalaga binata inay itay nanay tatay anak paalam alaala gabi araw dito diyan doon bawat tanging isang dalawa '
    + 'mahalin minamahal iniibig pala kasi totoo tunay lagi palagi kailanman pagmamahal mahalaga mahirap magandang maganda ganda kaibigan pinoy pilipino pilipinas bayan buhok kamay mata labi tibok ibon bituin buwan hangin dagat '
    + 'gugma akong imong imo dili kanimo ganahan nimo nako unsa ngano kaayo dagiti ayat diak ayan kenka kaniak pasko paskong awit kanta tao bata batang pasaway bahay kapatid pera talaga naman rin lahat sabihin ganyan ganito gihigugma kasingkasing dumteng mangga kasi').split(' '));
  const CAT_WEAK = new Set('na pa sa si ka ko mo ni ba di ug nga po pag kay ano ito iyan yan ha'.split(' '));
  const PINOY_LABEL = /\b(ilocano|ilokano|visayan|bisaya|cebuano|kapampangan|pampango|tagalog|pinoy|opm|filipino|pilipino|bicolano|bikolano|waray|hiligaynon|ilonggo|pangasinan|kundiman|harana)\b/;
  const OTHER_LABEL = /^(gospel|children s songs?|childrens songs?|children songs?|kids? songs?|nursery rhymes?|christmas songs?|christmas|traditional|various artists?|various|instrumental|unknown|unknown artist|folk songs?|religious|worship|praise and worship|hymns?|medley|birthday songs?|birthday|anonymous|public domain|national anthem|school songs?)$/;
  const PINOY_ARTISTS = new Set(('bamboo|nina|jose mari chan|south border|side a|freestyle|kyla|jay r|christian bautista|erik santos|moira dela torre|moira|ben ben|ben and ben|december avenue|sponge cola|spongecola|callalily|hale|silent sanctuary|mymp|sitti|lea salonga|charice|jake zyrus|morissette|morissette amon|kz tandingan|yeng constantino|juris|daryl ong|jed madela|zsa zsa padilla|lani misalucha|pops fernandez|kuh ledesma|joey albert|rico j puno|hajji alejandro|nonoy zuniga|basil valdez|rey valera|ric segreto|gino padilla|jamie rivera|dingdong avanzado|janno gibbs|randy santiago|jaya|vina morales|rachel alejandro|donna cruz|ella may saison|joey ayala|asin|up dharma down|iv of spades|juan karlos|juan karlos labajo|arthur nery|zack tabudlo|adie|maki|sb19|bini|lola amour|cup of joe|this band|the juans|imago|kamikazee|urbandub|franco|typecast|chicosci|itchyworms|orange and lemons|cueshe|6cyclemind|shamrock|rocksteddy|sandwich|pupil|wolfgang|introvoys|the teeth|teeth|razorback|true faith|neocolours|ariel rivera|regine velasquez|sarah geronimo|gary valenciano|martin nievera|ogie alcasid|sharon cuneta|eraserheads|rivermaya|parokya ni edgar|aegis|apo hiking society|apo|freddie aguilar|victor wood|max surban|april boy regino|jessa zaragoza|imelda papin|willie revillame|noel cabangon|jolina magdangal|angeline quinto|mabuhay singers|yoyoy villame|eddie peregrina|renz verano|siakol|michael v|four decade duo|grace saddam|bugoy drilon|piolo pascual|toni gonzaga|aiza seguerra|nora aunor|pilita corrales|didith reyes|claire dela fuente|eva eugenio|celeste legaspi|hotdog|vst and company|vst co|vst|sampaguita|hagibis|florante|cinderella|tito sotto|vic sotto|joey de leon|sharon|regine|mayonnaise|moonstar88|alamid|gloc 9|gloc9|afterimage|wency cornejo|sud|magnus haven|dionela|dilaw|sunkissed lola|bayani agbayani|sam concepcion|michael pangilinan|bituin escalante|dina bonnevie|lady pipay|marco sison|richard poon|jovit baldovino|jovit baldivino|kitchie nadal|barbie almalbis|barbie s cradle|paolo santos|nyoy volante|jason dy|katrina velarde|klarisse de guzman|jona|darren espanto|inigo pascual|james reid|nadine lustre|sam milby|kathryn bernardo|daniel padilla|vice ganda|anne curtis|sexbomb girls|viva hot babes|mike hanopol|joey generoso|hajji|rachelle ann go|lani|ice seguerra|kaye cal|bryan termulo|jessa|tj monterde|skusta clee|flow g|ex battalion|al james|o c dawgs|hev abi|shanti dope|abra|francis m|andrew e|death threat|blakdyak|mark bautista|kc concepcion|richard reynoso|chad borja|roselle nava|carol banawa|mitoy yonting|jovit|marcelito pomoy|angeline|jaya|frenchie dy|sheryn regis|nikki gil|ebe dancel|rico blanco|gab valenciano|vhong navarro|jeremiah|the dawn|the company|smokey mountain|music hero|letter day story|the itchyworms|sugarfree|calla lily|i belong to the zoo|unique salonga|clara benin|ben and ben|munimuni|zild|syd hartha|nobita|moira and jason|mrld|cean jr|amiel sol|arthur miguel|kenaniah|over october|jimmy bondoc|julie anne san jose|ely buendia|enchong dee|rob deniel|14k|missing filemon|chocolate factory|tanya markova|juan dela cruz band|sexbomb|m y m p|ella mae saison|rannie raymundo|psychedelic boyz|manang damo|jeff grecia|sarah g|zoe praise|eurika|boyfriends|retdem band|143|neneng plana villegas|irene flor rosal|agipo|indephums|isko macgui ing').split('|'));
  function filTitle(t) {
    const w = String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z'-]+/g, ' ').split(' ').filter(Boolean);
    let strong = 0, weak = 0;
    for (const x0 of w) { const x = x0.replace(/^'+|'+$/g, ''), y = x.replace(/'.*$/, ''); if (CAT_STRONG.has(x) || CAT_STRONG.has(y)) strong++; else if (CAT_WEAK.has(x) || CAT_WEAK.has(y)) weak++; }
    return strong >= 1 || weak >= 2;
  }
  const artistParts = (a) => {                                     // 'Gloc-9 feat. Flow G' is two artists; 'Ben&Ben' is one
    const whole = fold(String(a || '').replace(/&/g, ' and '));
    if (!whole) return [];
    const parts = whole.split(/ (?:and|ft|feat|featuring|x|vs|with) /).map((x) => x.trim()).filter(Boolean);
    return PINOY_ARTISTS.has(whole) || parts.length < 2 ? [whole] : [whole].concat(parts);
  };
  const POPULAR = "Ikaw|Yeng Constantino;Bakit Ngayon Ka Lang|Ogie Alcasid;Kahit Maputi Na Ang Buhok Ko|;Maging Sino Ka Man|Rey Valera;Anak|Freddie Aguilar;Pusong Bato|Jovit;Halik|Aegis;Basang-Basa Sa Ulan|Aegis;Luha|Aegis;Sinta|Aegis;Ikaw Ang Lahat Sa Akin|Regine;Forevermore|Side A;Narito Ako|Regine;Dadalhin|Regine;Pangako|Regine;Kastilyong Buhangin|Basil;Ang Huling El Bimbo|Eraserheads;Pare Ko|Eraserheads;Huwag Mo Nang Itanong|Eraserheads;Ligaya|Eraserheads;With A Smile|Eraserheads;Kisapmata|Rivermaya;214|Rivermaya;Hallelujah|Bamboo;Tatsulok|Bamboo;Noypi|Bamboo;Probinsyana|Bamboo;Tuloy Pa Rin|Neocolours;Kung Ako Na Lang Sana|Bituin;Paano|Gary Valenciano;Sana Maulit Muli|Gary Valenciano;Natutulog Ba Ang Diyos|Gary Valenciano;Tagpuan|Moira;Paubaya|Moira;Ikaw At Ako|Moira;Mundo|IV of Spades;Tadhana|Up Dharma Down;Kathang Isip|Ben;Maybe The Night|Ben;Araw-Araw|Ben;Leaves|Ben;Sa Susunod Na Habang Buhay|Ben;Torete|Moonstar88;Migraine|Moonstar88;Kung Wala Ka|Hale;Hawak Kamay|Yeng Constantino;Jopay|Mayonnaise;Bakit Pa|Jessa Zaragoza;Tukso|Eva Eugenio;Ako'y Isang Pinoy|Florante;Kapag Tumibok Ang Puso|Donna Cruz;Bakit Ba Ikaw|Michael Pangilinan;Nandito Ako|Ogie Alcasid;Kailan|MYMP;Pagdating Ng Panahon|Aiza;Ikaw Ang Aking Mahal|VST;Otso Otso|Bayani;Dati|Sam Concepcion;Mahika|Adie;Pasilyo|SunKissed;Dilaw|Maki;Raining In Manila|Lola Amour;Panalangin|APO;Batang-Bata Ka Pa|APO;Pumapatak Ang Ulan|APO;When I Met You|APO;Ewan|APO;Hindi Kita Malilimutan|Basil;Ngayon At Kailanman|Basil;Nais Ko|Basil;Iduyan Mo|Basil;Bituing Walang Ningning|Sharon;Sana'y Wala Nang Wakas|Sharon;Magbalik|Callalily;Beer|Itchyworms;Sundo|Imago;Your Love|Alamid;Upuan|Gloc;Simpleng Tao|Gloc;Till My Heartaches End|Ella May;Kahit Kailan|South Border;Rainbow|South Border;Love Of My Life|South Border;Please Be Careful With My Heart|Jose Mari Chan;Christmas In Our Hearts|Jose Mari Chan;Bakit Ako Mahihiya|;Hindi Na Nga|This Band;Kahit Ayaw Mo Na|This Band;Hindi Tayo Pwede|The Juans;Uhaw|Dilaw;Ere|Juan Karlos;Buwan|Juan Karlos;Pagsamo|Arthur Nery;Binibini|Zack Tabudlo;Imahe|Magnus Haven;Marilag|Dionela;Be My Lady|Martin Nievera;You Are My Song|Martin Nievera;Kahit Isang Saglit|Martin Nievera;Kung Kailangan Mo Ako|Rey Valera;Bakit Ba Ganyan|Dina Bonnevie;Sa Ugoy Ng Duyan|;Bulag Pipi At Bingi|Freddie Aguilar;Habang May Buhay|Afterimage;Next In Line|Afterimage;Ikaw Lamang|Silent Sanctuary;Mahal Na Mahal Kita|Aegis;Ang Pag-ibig Kong Ito|;Sila|SUD;Pangarap Lang Kita|Parokya;Harana|Parokya;Buloy|Parokya;Mr. Suave|Parokya;Sorry Na|Parokya;Bakit Labis Kitang Mahal|;Paalam Na|Rachel Alejandro;Mr. Kupido|Rachel Alejandro;Hanggang Ngayon|Kyla;Nosi Balasi|Sampaguita;Laklak|Teeth;Ikaw Lang Ang Mamahalin|;Before I Let You Go|Freestyle;Himig Ng Pag-ibig|Asin;Mamang Sorbetero|Celeste;Manila|Hotdog;Bongga Ka Day|Hotdog;Hanggang|Wency;Kailangan Kita|Piolo;Kay Tagal Kitang Hinintay|Sponge;Jeepney|Sponge;Isang Linggong Pag-ibig|Imelda Papin".split(';').map((x) => x.split('|'));
  const Book = {
    sig: '', byNum: [], byTitle: [], byArtist: [], artists: [], cat: new Map(), popular: [], catLists: {},
    classify() {
      const stats = new Map(), fil = new Map();
      for (const s of this.byNum) {
        const f = filTitle(s.title); fil.set(s, f);
        for (const part of artistParts(s.artist)) { const r = stats.get(part) || { n: 0, f: 0 }; r.n++; if (f) r.f++; stats.set(part, r); }
      }
      const pinoyArtist = (part) => { if (PINOY_ARTISTS.has(part) || PINOY_LABEL.test(part)) return true; const r = stats.get(part); return !!r && r.f >= 1 && r.f / r.n >= 0.3; };
      const intlArtist = (part) => { const r = stats.get(part); return !!r && r.n >= 5 && r.f / r.n < 0.1 && !PINOY_ARTISTS.has(part); };
      this.cat = new Map();
      for (const s of this.byNum) {
        const parts = artistParts(s.artist), f = fil.get(s), whole = fold(s.artist);
        let c;
        if (s.kind === 'link' && !parts.length) c = f ? 'p' : 'o';
        else if (!parts.length) c = f ? 'p' : 'o';
        else if (OTHER_LABEL.test(whole)) c = f ? 'p' : 'o';
        else if (parts.some(pinoyArtist)) c = 'p';
        else if (f && !parts.every(intlArtist)) c = 'p';
        else c = 'i';
        this.cat.set(s, c);
      }
      // the popular list: each title once, the version by the artist named when there is one, else a Pinoy one
      const byT = new Map();
      for (const s of this.byNum) { const k = keyOf(s).t; const l = byT.get(k); if (l) l.push(s); else byT.set(k, [s]); }
      const seen = new Set();
      this.popular = [];
      for (const [title, hint] of POPULAR) {
        const c = byT.get(fold(title)); if (!c) continue;
        const h = fold(hint);
        const pick = (h && c.find((s) => keyOf(s).a.includes(h))) || (!h && (c.find((s) => this.cat.get(s) === 'p') || c[0])) || null;
        if (pick && !seen.has(pick)) { seen.add(pick); this.popular.push(pick); }
      }
      this.catLists = {};
    },
    inCat(list, c) {
      const key = c + ':' + (list === this.byTitle ? 't' : list === this.byArtist ? 'a' : 'n');
      return this.catLists[key] || (this.catLists[key] = list.filter((s) => this.cat.get(s) === c));
    },
    fresh() {
      const sig = S.songs.length + ':' + (S.rev || 0) + ':' + (S.songs[0] && S.songs[0].id) + ':' + (S.songs.length && S.songs[S.songs.length - 1].id);
      if (sig === this.sig) return;
      this.sig = sig;
      this.byNum = S.songs.slice();
      const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
      const rows = this.byNum.map((s) => { const k = keyOf(s); return { s, t: k.t, a: k.a || '~~~', k }; });   // look each key up once, not in every comparison
      this.byTitle = rows.slice().sort((p, q) => cmp(p.t, q.t) || cmp(p.s.num, q.s.num)).map((r) => r.s);
      const byA = rows.sort((p, q) => cmp(p.a, q.a) || cmp(p.t, q.t));
      this.byArtist = byA.map((r) => r.s);
      const m = new Map();
      for (const r of byA) { const k = r.k; if (!k.a) continue; const e = m.get(k.a); if (e) e.n++; else m.set(k.a, { key: k.a, name: r.s.artist.trim(), n: 1, l: k.al }); }
      this.artists = Array.from(m.values());
      this.classify();
    },
    find(list, q) {
      const words = fold(q).split(' ').filter(Boolean);
      if (!words.length) return list;
      const fq = words.join(' '), digits = /^\d+$/.test(fq), out = [[], [], [], [], []];
      for (const s of list) {
        if (digits && s.num.startsWith(fq)) { out[s.num === fq ? 0 : 1].push(s); continue; }
        const k = keyOf(s);
        let starts = true, ok = true;
        for (const w of words) {
          if (k.all.includes(' ' + w)) continue;
          if (k.all.includes(w) || s.num.includes(w)) { starts = false; continue; }
          ok = false; break;
        }
        if (!ok) continue;
        if (k.t.startsWith(fq)) out[1].push(s);
        else if (starts && words.every((w) => (' ' + k.t).includes(' ' + w))) out[2].push(s);
        else out[starts ? 3 : 4].push(s);
      }
      return out[0].concat(out[1], out[2], out[3], out[4]);
    },
  };
  const CATS = { pinoy: 'p', intl: 'i', others: 'o' };
  const listFilter = () => S.filter === 'all' || S.filter === 'fav' || !!CATS[S.filter];
  function listForBook() {
    Book.fresh();
    if (S.filter === 'history') return S.songs.filter((s) => s.lastSung).sort((a, b) => b.lastSung - a.lastSung).slice(0, 100);
    if (S.filter === 'list') { const pl = curPlaylist(); return pl ? pl.songIds.map((id) => S.songs.find((s) => s.id === id)).filter(Boolean) : []; }
    if (S.filter === 'artists') return S.artist ? Book.byTitle.filter((s) => keyOf(s).a === S.artist) : [];
    if (S.filter === 'popular') return $('search').value.trim() ? Book.byNum : Book.popular;   // a search on Popular looks through every song
    let list = S.sort === 'title' ? Book.byTitle : S.sort === 'artist' ? Book.byArtist : Book.byNum;
    if (CATS[S.filter]) list = Book.inCat(list, CATS[S.filter]);
    if (S.filter === 'fav') list = list.filter((s) => s.fav);
    if (S.letter && !$('search').value.trim()) list = list.filter((s) => (S.sort === 'artist' ? keyOf(s).al : keyOf(s).tl) === S.letter);
    return list;
  }
  function renderAz() {
    const bar = $('azBar');
    if (!bar.childElementCount) {
      for (const l of ['', '#'].concat('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''))) {
        const b = el('button', '', l || 'All'); b.type = 'button'; b.dataset.l = l;
        b.title = l ? (l === '#' ? 'Starting with a number or sign' : 'Starting with ' + l) : 'Every letter';
        bar.appendChild(b);
      }
    }
    const searching = !!$('search').value.trim();
    bar.hidden = S.filter === 'history' || S.filter === 'list' || S.filter === 'popular' || (S.filter === 'artists' && !!S.artist);
    bar.classList.toggle('dim', searching);
    Array.from(bar.children).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.l === (S.letter || ''))));
  }
  function renderFilters() {
    Array.from($('chips').querySelectorAll('[data-f]')).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.f === S.filter)));
    $('sortBtn').textContent = S.sort === 'title' ? 'By title' : S.sort === 'artist' ? 'By artist' : 'By number';
    $('sortBtn').hidden = S.filter === 'history' || S.filter === 'list' || S.filter === 'artists' || S.filter === 'popular';
    renderAz();
    const bar = $('plBar'), pick = $('plPick'), pl = curPlaylist();
    bar.hidden = S.filter !== 'list';
    pick.textContent = '';
    for (const x of S.playlists) { const o = el('option', '', x.name + ' (' + x.songIds.length + ')'); o.value = x.id; o.selected = pl === x; pick.appendChild(o); }
    const fresh = el('option', '', 'New playlist…'); fresh.value = '__new'; pick.appendChild(fresh);
    if (!pl) { const none = el('option', '', 'No playlists yet'); none.value = ''; none.selected = true; pick.insertBefore(none, pick.firstChild); }
    $('plAll').disabled = !pl || !pl.songIds.length; $('plDel').hidden = !pl;
    $('plDel').textContent = 'Delete'; delete $('plDel').dataset.sure;
  }
  function iconBtn(icon, title, fn, small) {
    const b = el('button', 'icon' + (small ? ' small' : ''));
    b.type = 'button'; b.title = title; b.setAttribute('aria-label', title);
    b.innerHTML = '<svg><use href="#' + icon + '"/></svg>';
    b.addEventListener('click', fn);
    return b;
  }
  const BOOK_MAX = 300;
  function renderArtists(list, q) {                                 // the Artists view: every artist, then one artist's songs
    let rows = Book.artists;
    if (q) { const w = fold(q).split(' ').filter(Boolean); rows = rows.filter((a) => w.every((x) => (' ' + a.key).includes(' ' + x) || a.key.includes(x))); }
    else if (S.letter) rows = rows.filter((a) => a.l === S.letter);
    let n = 0;
    for (const a of rows) {
      if (++n > BOOK_MAX) break;
      const li = el('li', 'artist'), b = el('button', '', ''); b.type = 'button';
      b.append(el('b', '', a.name), el('span', '', a.n + (a.n === 1 ? ' song' : ' songs')));
      b.addEventListener('click', () => { S.artist = a.key; S.artistName = a.name; $('search').value = ''; renderBook(); $('songList').parentElement.scrollTop = 0; });
      li.appendChild(b); list.appendChild(li);
    }
    if (rows.length > BOOK_MAX) list.appendChild(el('li', 'more', 'Showing ' + BOOK_MAX + ' of ' + rows.length.toLocaleString() + ' artists. Pick a letter or type a name to find the rest.'));
    $('bookInfo').textContent = rows.length.toLocaleString() + (rows.length === 1 ? ' artist' : ' artists') + (q ? ' match' : '');
    return rows.length;
  }
  function renderBook() {
    clearTimeout(S.bookTimer);
    const q = $('search').value.trim();
    const list = $('songList');
    const keep = keepFocus(list);
    list.textContent = '';
    renderFilters();
    if (S.filter === 'artists' && !S.artist) {
      const n = renderArtists(list, q);
      keep();
      const empty = $('bookEmpty'); empty.hidden = n > 0;
      empty.textContent = Book.artists.length ? 'No artist matches. Try another word.' : 'None of your songs has an artist yet. Name files "Artist - Title" to fill this in.';
      return;
    }
    if (S.filter === 'artists') {
      const back = el('li', 'group back'), b = el('button', 'btn ghost', '‹ All artists'); b.type = 'button';
      b.addEventListener('click', () => { S.artist = ''; $('search').value = ''; renderBook(); });
      back.append(b, el('span', '', S.artistName || '')); list.appendChild(back);
    }
    if (S.filter === 'popular' && !S.pickedPopular) { Book.fresh(); if (!Book.popular.length) { S.filter = 'all'; renderFilters(); } }   // a songbook without these songs opens on All
    const base = listForBook(), found = q ? Book.find(base, q) : base;
    const heads = !q && listFilter() && (S.sort === 'title' || S.sort === 'artist');
    if (S.filter === 'popular' && !q && found.length) list.appendChild(el('li', 'group', 'Most popular Filipino videoke songs'));
    let shown = 0, lastHead = null;
    $('bookInfo').textContent = q ? found.length.toLocaleString() + (found.length === 1 ? ' song matches' : ' songs match') + (found.length > BOOK_MAX ? '. Best matches first.' : '')
      : S.filter === 'popular' ? found.length + ' favourites from your songbook. Type to search every song.'
      : listFilter() ? found.length.toLocaleString() + (found.length === 1 ? ' song' : ' songs') + (S.letter ? ' under ' + S.letter : '')
      : S.filter === 'artists' ? found.length.toLocaleString() + (found.length === 1 ? ' song by ' : ' songs by ') + (S.artistName || '') : '';
    for (const s of found) {
      shown++;
      if (shown > BOOK_MAX) { shown = found.length; break; }
      if (heads) {
        const k = keyOf(s), h = S.sort === 'artist' ? (s.artist || '').trim() || 'No artist listed' : k.tl || '#';
        const hk = S.sort === 'artist' ? k.a : h;
        if (hk !== lastHead) { lastHead = hk; list.appendChild(el('li', 'group', h)); }
      }
      const li = songRow(s, {});
      const r = el('button', 'btn hot', 'Reserve'); r.type = 'button';
      r.addEventListener('click', () => reserve(s));
      li.append(heartBtn(s), r, iconBtn('i-more', 'More for ' + s.title, (ev) => openMenu(ev.currentTarget, s), true));
      list.appendChild(li);
    }
    if (shown > BOOK_MAX) list.appendChild(el('li', 'more', 'Showing the first ' + BOOK_MAX + ' of ' + shown.toLocaleString() + ' songs. Type a title, artist or number, or pick a letter, to find the rest.'));
    if (WEB && q.length >= 3 && !/^\d+$/.test(q) && S.filter !== 'list' && S.filter !== 'artists') {
      const li = el('li', 'more'), b = el('button', 'btn', 'Find “' + $('search').value.trim().slice(0, 40) + '” karaoke on YouTube'); b.type = 'button';
      b.addEventListener('click', () => { const term = $('search').value.trim(); openDialog('dlgAdd'); ytFind(term); });
      li.appendChild(b); list.appendChild(li);
    }
    keep();
    const empty = $('bookEmpty');
    empty.hidden = shown > 0 || (q.length >= 3 && list.childElementCount > 0);
    empty.textContent = !S.songs.length ? 'Your songbook is empty. Choose Add songs to bring in your music.'
      : q ? 'No songs match. Try another word.'
      : S.filter === 'fav' ? 'No favorites yet. Press the heart on a song to keep it here.'
      : S.filter === 'popular' ? 'None of the popular videoke songs is in your songbook yet. Try Pinoy or All.'
      : S.filter === 'history' ? 'Songs you sing show up here, newest first.'
      : S.filter === 'list' ? (curPlaylist() ? 'This playlist is empty. Add songs from the ⋯ menu on any song.' : 'Make a playlist, then add songs from the ⋯ menu on any song.')
      : 'No songs match. Try another word.';
  }
  /* redrawing a list throws its buttons away; put the highlight back on the same button of the same row */
  function keepFocus(list) {
    const a = document.activeElement;
    if (!a || !list.contains(a)) return () => {};
    const row = Array.from(list.children).indexOf(a.closest('li')), cls = a.className;
    return () => {
      const li = list.children[Math.min(row, list.children.length - 1)];
      if (!li) { if (TV) restoreFocus(); return; }
      const same = Array.from(li.querySelectorAll('button')).find((b) => b.className === cls) || li.querySelector('button');
      if (same) same.focus();
    };
  }
  function renderQueue() {
    const list = $('queueList');
    const keep = keepFocus(list);
    list.textContent = '';
    S.queue.forEach((item, i) => {
      const li = songRow(item.song, { queue: true });
      if (item.by) { const who = li.querySelector('.t > span:last-child'); if (who) who.textContent = (who.textContent ? who.textContent + ' · ' : '') + 'reserved by ' + item.by; }
      const g = el('div', 'group');
      g.append(
        iconBtn('i-up', 'Move up', () => { if (i > 0) { S.queue.splice(i - 1, 0, S.queue.splice(i, 1)[0]); renderAll(); } }, true),
        iconBtn('i-down', 'Move down', () => { if (i < S.queue.length - 1) { S.queue.splice(i + 1, 0, S.queue.splice(i, 1)[0]); renderAll(); } }, true));
      li.append(g, iconBtn('i-x', 'Remove from the queue', () => { S.queue.splice(i, 1); renderAll(); }, true));
      list.appendChild(li);
    });
    keep();
    $('queueEmpty').hidden = S.queue.length > 0;
    const badge = $('qBadge'); badge.hidden = !S.queue.length; badge.textContent = S.queue.length;
    const up = $('upnext');                                         // the next three reservations, at the bottom of the stage
    up.hidden = !S.queue.length || !S.cur;
    up.textContent = '';
    if (S.queue.length) {
      up.appendChild(el('span', 'lbl', S.queue.length > 3 ? 'Up next · ' + S.queue.length + ' reserved' : 'Up next'));
      S.queue.slice(0, 3).forEach((q, i) => {
        const r = el('div', 'uprow'); r.append(el('i', '', String(i + 1)), el('b', 'n', q.song.num), el('span', 't', q.song.title + (q.song.artist ? ' · ' + q.song.artist : '')));
        if (q.by) r.appendChild(el('em', '', q.by));
        up.appendChild(r);
      });
    }
    renderNowTop();
  }
  function renderNowTop() {                                         // the song being sung, and who reserved it, at the top of the stage
    const box = $('nowTop'), s = S.cur;
    box.hidden = !s;
    if (!s) return;
    $('ntNum').textContent = s.num; $('ntTitle').textContent = s.title; $('ntArtist').textContent = s.artist || '';
    $('ntBy').hidden = !S.curBy; $('ntBy').textContent = S.curBy ? 'Reserved by ' + S.curBy : '';
  }
  function renderDigits() {
    const d = S.digits;
    for (const id of ['idleSlots', 'padSlots']) Array.from($(id).children).forEach((sp, i) => { sp.textContent = d[i] || ''; sp.classList.toggle('on', i < d.length); });
    let text = '', none = false;
    if (d.length === 5) { const s = songByNum(d); if (s) text = s.title + (s.artist ? ' · ' + s.artist : ''); else { text = 'No song has this number'; none = true; } }
    for (const id of ['idleMatch', 'padMatch']) { $(id).textContent = text; $(id).classList.toggle('none', none); }
    if ($('numInput').value !== d) $('numInput').value = d;       // the boxes on the stage take typing from a phone's keyboard
    $('idleGo').hidden = !(d.length === 5 && !none);
    $('entry').hidden = !(S.cur && d.length);
    $('entryDigits').textContent = d.padEnd(5, '·');
    $('entryWho').textContent = text; $('entryWho').hidden = !text;
  }
  function renderNow() {
    $('nowTitle').textContent = S.cur ? S.cur.title : 'Nothing playing';
    if (!S.cur) $('nowTime').textContent = S.queue.length ? 'Press play for the next song' : '0:00 / 0:00';
    const demos = S.songs.filter((s) => s.demo).map((s) => s.num);
    $('idleHint').textContent = !S.songs.length ? 'Your songbook is empty. Choose Add songs to bring in your music.'
      : (TOUCH ? 'Tap the boxes to type a song number, or use the number pad.' : 'Use your keyboard or the number pad, then press Enter.') + (demos.length ? ' Practice songs: ' + demos.join(' and ') + '.' : '');
    applyControls();
  }
  function renderAll() { renderBook(); renderQueue(); renderDigits(); renderNow(); }

  /* ---------- number entry ---------- */
  function armDigits() { clearTimeout(S.digitsTimer); S.digitsTimer = setTimeout(() => { S.digits = ''; renderDigits(); }, 9000); }
  function typeDigit(ch) { if (S.digits.length >= 5) S.digits = ''; S.digits += ch; armDigits(); renderDigits(); Fx.say(ch); }
  function eraseDigit() { S.digits = S.digits.slice(0, -1); armDigits(); renderDigits(); }
  function enterDigits() {
    if (!S.digits) return false;
    if (S.digits.length < 5) { toast('Type all five digits of the song number.'); return true; }
    const s = songByNum(S.digits);
    if (!s) { toast('No song has the number ' + S.digits + '.'); return true; }
    S.digits = ''; clearTimeout(S.digitsTimer);
    reserve(s); renderDigits();
    return true;
  }

  /* on a phone or tablet: tapping the number boxes opens the number keyboard */
  $('numInput').addEventListener('input', (e) => {
    const was = S.digits;
    S.digits = e.target.value.replace(/\D/g, '').slice(0, 5);
    if (S.digits.length === was.length + 1 && S.digits.startsWith(was)) Fx.say(S.digits.slice(-1));
    armDigits(); renderDigits();
  });
  $('numInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (enterDigits()) e.target.blur(); } });
  $('idleGo').addEventListener('click', () => { $('numInput').blur(); enterDigits(); });
  const TOUCH = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

  /* ---------- transport ---------- */
  function togglePlay() {
    if (!S.cur) { if (S.queue.length) playNext(); else toast('Reserve a song first.'); return; }
    const p = S.player;
    if (!p) return;
    if (p.state === 'playing') p.pause(); else { clearTimeout(S.endTimer); tryPlay(); }
  }
  function restart() { if (S.player) { clearTimeout(S.endTimer); S.player.seek(0); S.li = 0; if (S.player.state !== 'playing') tryPlay(); } }
  function remember() {                                            // keep this song's key, tempo and lyric timing for next time
    const s = S.cur, p = S.player; if (!s || !p) return;
    const key = p.canKey ? S.key : (s.key || 0), tempo = S.tempo === 100 ? 0 : S.tempo;
    if ((s.key || 0) === key && (s.tempo || 0) === tempo) return;
    s.key = key; s.tempo = tempo;
    clearTimeout(S.rememberTimer); S.rememberTimer = setTimeout(() => save(s), 700);
  }
  function nudgeLyrics(d) {
    const s = S.cur; if (!s) return;
    s.offset = Math.round(Math.max(-10, Math.min(10, (s.offset || 0) + d)) * 10) / 10;
    renderLyOffset(); S.li = 0;
    clearTimeout(S.rememberTimer); S.rememberTimer = setTimeout(() => save(s), 700);
  }
  function renderLyOffset() {
    const o = (S.cur && S.cur.offset) || 0;
    $('lyOut').textContent = (o > 0 ? '+' : o < 0 ? '−' : '') + Math.abs(o).toFixed(1) + 's';
    $('dialLy').title = o ? 'Lyrics ' + Math.abs(o).toFixed(1) + ' s ' + (o > 0 ? 'later' : 'earlier') + ' for this song' : 'Move the lyrics earlier or later for this song';
    $('dialLy').classList.toggle('off', !S.cur || !S.lines.length);
  }
  function nudgeKey(d) {
    if (!S.player) return;
    if (!S.player.canKey) { toast('Key change works on MIDI and KAR songs.'); return; }
    S.key = Math.max(-6, Math.min(6, S.key + d)); applyControls();
  }
  function nudgeTempo(d) {
    if (!S.player) return;
    if (S.player.kind === 'yt') d = d > 0 ? 25 : -25;              // YouTube only plays at quarter steps
    S.tempo = Math.max(50, Math.min(150, S.tempo + d)); applyControls();
  }
  /* Full screen: the stage alone fills the window (and, where the browser allows, the whole screen). */
  function setFull(on, auto) {
    on = !!on;
    S.fullAuto = on && !!auto && (S.fullAuto || !S.full);
    if (S.full === on) return;
    S.full = on;
    document.documentElement.classList.toggle('full', on);
    const root = document.documentElement;
    if (on && !auto && !TV && !document.fullscreenElement && root.requestFullscreen) { S.fsByUs = true; root.requestFullscreen().catch(() => { S.fsByUs = false; }); }
    if (!on && document.fullscreenElement && S.fsByUs) { S.fsByUs = false; document.exitFullscreen().catch(() => {}); }
    $('btnFull').setAttribute('aria-pressed', String(on));
    if (on) { pokeFull(); toast(TV ? 'Full screen. Press Back to leave.' : TOUCH ? 'Full screen. Tap the screen to leave.' : 'Full screen. Press F or Esc to leave.'); }
    redrawSlots(); setTimeout(redrawSlots, 350);
  }
  function fullScreen() { setFull(!S.full); }
  let pokeTimer = null;
  function pokeFull() { if (!S.full) return; document.documentElement.classList.add('poke'); clearTimeout(pokeTimer); pokeTimer = setTimeout(() => document.documentElement.classList.remove('poke'), 2600); }
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && S.fsByUs) { S.fsByUs = false; if (S.full) setFull(false); } });
  document.addEventListener('mousemove', pokeFull, { passive: true });
  $('fullExit').addEventListener('click', () => setFull(false));
  $('btnPlay').addEventListener('click', togglePlay);
  $('btnRestart').addEventListener('click', restart);
  $('btnStop').addEventListener('click', () => { if (S.cur) toIdle(); });
  $('btnNext').addEventListener('click', nextPressed);
  $('btnSkip').addEventListener('click', () => { if (S.player) { S.player.seek(S.skipTo); S.li = 0; $('btnSkip').hidden = true; } });
  $('keyUp').addEventListener('click', () => nudgeKey(1)); $('keyDown').addEventListener('click', () => nudgeKey(-1));
  $('tempoUp').addEventListener('click', () => nudgeTempo(5)); $('tempoDown').addEventListener('click', () => nudgeTempo(-5));
  $('lyLater').addEventListener('click', () => nudgeLyrics(0.1)); $('lyEarlier').addEventListener('click', () => nudgeLyrics(-0.1));
  $('btnFull').addEventListener('click', fullScreen);
  $('tapstart').addEventListener('click', tryPlay);
  $('lkDone').addEventListener('click', playNext);
  $('tcAddLyrics').addEventListener('click', () => { if (S.cur) openMaker(S.cur); });
  $('volume').value = S.volume; $('autoNext').checked = S.autoNext;
  $('volume').addEventListener('input', (e) => { S.volume = +e.target.value; LS.set('volume', S.volume); if (S.player) S.player.setVolume(S.volume / 100); });

  /* ---------- the mixer ---------- */
  const db = (v) => (v > 0 ? '+' : '') + v + ' dB';
  /* a vertical fader: drag it, click along it, or use the arrow keys (on a TV remote, up and down) */
  function vfader(o) {
    const w = el('div', 'vf' + (o.small ? ' small' : ''));
    if (o.top != null) w.appendChild(el('span', 'vtop', String(o.top)));
    const track = el('div', 'vtrack'), fill = el('i'), knob = el('b');
    track.append(fill, knob); track.tabIndex = 0;
    track.setAttribute('role', 'slider'); track.setAttribute('aria-orientation', 'vertical'); track.setAttribute('aria-label', o.label);
    track.setAttribute('aria-valuemin', o.min); track.setAttribute('aria-valuemax', o.max);
    if (o.title) track.title = o.title;
    const out = el('span', 'vout'), name = el('span', 'vname', o.name || o.label);
    let v = o.value;
    const draw = () => {
      const k = (v - o.min) / (o.max - o.min);
      fill.style.height = 'calc(' + (k * 100) + '% - ' + (k * 12) + 'px)'; knob.style.bottom = 'calc(' + (k * 100) + '% - ' + (k * 14) + 'px)';
      out.textContent = o.fmt(v); track.setAttribute('aria-valuenow', v); track.setAttribute('aria-valuetext', o.fmt(v));
    };
    const set = (nv) => { nv = Math.max(o.min, Math.min(o.max, Math.round(nv / o.step) * o.step)); if (nv === v) return; v = nv; draw(); o.onInput(v); };
    let held = false;
    const at = (e) => { const r = track.getBoundingClientRect(); set(o.min + (1 - (e.clientY - r.top - 7) / (r.height - 14)) * (o.max - o.min)); };
    track.addEventListener('pointerdown', (e) => { held = true; try { track.setPointerCapture(e.pointerId); } catch (x) {} at(e); e.preventDefault(); track.focus(); });
    track.addEventListener('pointermove', (e) => { if (held) at(e); });
    const let_go = () => { held = false; };
    track.addEventListener('pointerup', let_go); track.addEventListener('pointercancel', let_go);
    track.addEventListener('dblclick', () => set(o.def));
    track.addEventListener('keydown', (e) => {
      const big = o.step * Math.max(1, Math.round((o.max - o.min) / o.step / 10));
      const d = { ArrowUp: o.step, ArrowDown: -o.step, PageUp: big, PageDown: -big }[e.key] ?? (!TV ? { ArrowRight: o.step, ArrowLeft: -o.step }[e.key] : undefined);
      if (d != null) { set(v + d); e.preventDefault(); e.stopPropagation(); return; }
      if (e.key === 'Home') { set(o.min); e.preventDefault(); } else if (e.key === 'End') { set(o.max); e.preventDefault(); }
    });
    w.append(track, out, name);
    w.setValue = (nv) => { v = nv; draw(); };
    draw();
    return w;
  }
  const pct = (v) => Math.round(v) + '%';
  function renderSongFaders() {
    const box = $('songFaders'), p = S.player, midi = !!(p && p.kind === 'midi');
    box.textContent = '';
    const mk = (label, get, put, title, off) => { const f = vfader({ label, value: get(), min: 0, max: 100, step: 1, def: 100, fmt: pct, onInput: put, title }); f.classList.toggle('off', !!off); box.appendChild(f); };
    mk('Bass', () => P.mixBass, (v) => { setPref('mixBass', v); applyControls(); }, 'Bass guitar', p && !midi);
    mk('Drums', () => P.mixDrums, (v) => { setPref('mixDrums', v); applyControls(); }, 'Drums', p && !midi);
    mk('Melody', () => S.guide, (v) => { S.guide = v; LS.set('guide', v); if (S.player) S.player.setGuide(v / 100); }, p && !(p.hasGuide) ? 'This song has no melody guide part' : 'The melody line that guides the singer', p && !(p.hasGuide));
    mk('Others', () => P.mixOthers, (v) => { setPref('mixOthers', v); applyControls(); }, 'Every other instrument', p && !midi);
    const cur = S.cur;
    if (cur && cur.vocal) mk('Vocals', () => P.vocalLevel, (v) => { setPref('vocalLevel', v); Voices.apply(); }, 'The singer\'s vocal track of this song');
    if (cur && cur.duet) mk('Duet', () => P.duetLevel, (v) => { setPref('duetLevel', v); Voices.apply(); }, 'Your saved voice that sings along');
    seg('guideVoiceSeg', [['instrument', 'Its instrument'], ['aah', 'Voice "aah"'], ['ooh', 'Voice "ooh"']], () => P.guideVoice, (v) => { if (v !== 'instrument') setPref('lastGuideVoice', v); setPref('guideVoice', v); applyControls(); renderVocal(); });
    $('guideVoiceNote').textContent = p && p.kind === 'midi' && !p.hasGuide ? 'This song has no melody part to sing.' : '';
  }
  function renderSound() {
    $('bass').value = S.bass; $('treble').value = S.treble;
    $('bassOut').textContent = db(S.bass); $('trebleOut').textContent = db(S.treble);
    const info = E.soundInfo();
    $('soundInfo').textContent = info.switching ? 'Switching the instruments…'
      : info.kind === 'sampled' ? (info.bank === 'rich' ? 'Playing with MuseScore General (MS Basic), by S. Christian Collins and others, MIT licence.' : 'Playing with GeneralUser GS, by S. Christian Collins.') + ' Instruments play through SpessaSynth.'
      : info.kind === 'basic' ? 'The full instrument set did not load, so MIDI songs use the basic built-in sounds. Reload the page to try again.'
      : info.loading ? 'Loading the instruments…' : '';
    renderBanks();
  }
  const BANK_INFO = [['standard', 'Standard', 'GeneralUser GS · 8 MB · loads quickly, good on TVs and phones'], ['rich', 'Rich', 'MuseScore General · 51 MB · fuller pianos, strings and brass; downloads once, then kept']];
  let bankPct = '';
  function renderBanks() {
    const box = $('bankList'), info = E.soundInfo(), using = info.bank || P.bank;
    box.textContent = '';
    for (const [id, name, about] of BANK_INFO) {
      const b = el('button', 'bank'); b.type = 'button';
      const txt = el('div'); txt.append(el('b', '', name), el('span', '', about));
      b.appendChild(txt);
      const busy = info.switching === id;
      if (busy) b.appendChild(el('em', '', 'Loading ' + bankPct));
      else if (using === id && info.kind === 'sampled') b.appendChild(el('em', '', 'In use'));
      b.setAttribute('aria-pressed', String(P.bank === id));
      b.addEventListener('click', () => chooseBank(id));
      box.appendChild(b);
    }
  }
  async function chooseBank(id) {
    if (E.soundInfo().switching) return;
    setPref('bank', id); bankPct = '';
    const p = S.player, was = p && p.kind === 'midi' && p.state === 'playing' ? p.time : null;
    renderSound();
    try {
      const ok = await E.setBank(id, (n) => { bankPct = n + '%'; renderBanks(); });
      if (ok && was != null && S.player === p && p.state === 'playing') p.seek(p.time);   // carry on with the new instruments straight away
      toast(id === 'rich' ? 'Now playing with the Rich instruments.' : 'Now playing with the Standard instruments.');
    } catch (e) {
      setPref('bank', 'standard'); E.setBank('standard').catch(() => {});
      console.warn('Rich instruments:', e);
      toast(navigator.onLine === false ? 'The Rich instruments need the internet the first time. Connect and try again.' : 'The Rich instruments could not be loaded (' + ((e && e.message) || e) + '). Try again.');
    }
    renderSound();
  }
  function setTone(bass, treble) { S.bass = bass; S.treble = treble; LS.set('bass', bass); LS.set('treble', treble); E.setTone(bass, treble); renderSound(); }
  $('bass').addEventListener('input', (e) => setTone(+e.target.value, S.treble));
  $('treble').addEventListener('input', (e) => setTone(S.bass, +e.target.value));
  $('toneReset').addEventListener('click', () => setTone(0, 0));
  $('btnSound').addEventListener('click', () => { renderSound(); renderMixer(); renderMic(); openDialog('dlgMix'); if (TV) navFocus(document.querySelector('#songFaders .vtrack')); });
  $('autoNext').addEventListener('change', (e) => { S.autoNext = e.target.checked; LS.set('autoNext', S.autoNext); });
  $('qClear').addEventListener('click', () => { S.queue = []; renderAll(); });
  $('seek').addEventListener('click', (e) => {
    const p = S.player; if (!p || !p.duration) return;
    const r = e.currentTarget.getBoundingClientRect();
    clearTimeout(S.endTimer);
    p.seek(((e.clientX - r.left) / r.width) * p.duration); S.li = 0;
  });
  $('search').addEventListener('input', () => { clearTimeout(S.bookTimer); S.bookTimer = setTimeout(renderBook, S.songs.length > 3000 ? 160 : 60); });   // wait for a pause in typing on a big songbook
  $('search').addEventListener('keydown', (e) => { if (e.key === 'Enter') renderBook(); });
  $('azBar').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const l = b.dataset.l || '';
    S.letter = S.letter === l ? '' : l;
    if (S.filter === 'popular' || S.filter === 'history' || S.filter === 'list') S.filter = 'all';   // a letter means the whole list
    if (S.letter && S.sort === 'num' && S.filter !== 'artists') { S.sort = 'title'; LS.set('sort', S.sort); }   // a letter means titles in A to Z order
    if ($('search').value) $('search').value = '';
    renderBook(); $('songList').parentElement.scrollTop = 0;
  });

  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    for (const name of ['book', 'queue', 'pad']) $('pane-' + name).classList.toggle('on', name === b.dataset.tab);
  }));
  $('padKeys').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.k === 'del') eraseDigit(); else if (b.dataset.k === 'ok') enterDigits(); else typeDigit(b.textContent);
  });

  /* ---------- TV remote: the arrows move a highlight from button to button, OK presses it ---------- */
  const TV = !!(window.ENCORE && window.ENCORE.tv);
  function navScope() {
    if (!$('menu').hidden) return $('menu');
    for (const id of DIALOGS) if (!$(id).hidden) return $(id);
    return document.body;
  }
  function navItems(scope) {
    return Array.from(scope.querySelectorAll('button, a[href], input:not([type="file"]):not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])'))
      .filter((n) => !n.disabled && n.id !== 'numInput' && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden');
  }
  function navStart(scope, items) {
    if (scope === document.body) return document.querySelector('#songList .btn.hot') || items[0];
    return items.find((n) => !n.hasAttribute('data-close')) || items[0];
  }
  function navFocus(n) { if (n) { n.focus(); if (n.scrollIntoView) n.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } }
  function navMove(dir) {
    const scope = navScope(), items = navItems(scope);
    if (!items.length) return;
    const cur = document.activeElement;
    if (!cur || !items.includes(cur)) { navFocus(navStart(scope, items)); return; }
    const a = cur.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    const gap = (lo1, hi1, lo2, hi2) => Math.max(0, lo2 - hi1, lo1 - hi2);       // 0 when the two spans overlap
    let best = null, bestScore = Infinity;
    for (const n of items) {
      if (n === cur) continue;
      const b = n.getBoundingClientRect(), bx = b.left + b.width / 2, by = b.top + b.height / 2;
      let ahead, aside, drift;
      if (dir === 'right') { ahead = b.left - a.right; aside = gap(a.top, a.bottom, b.top, b.bottom); drift = Math.abs(by - ay); if (bx <= ax) continue; }
      else if (dir === 'left') { ahead = a.left - b.right; aside = gap(a.top, a.bottom, b.top, b.bottom); drift = Math.abs(by - ay); if (bx >= ax) continue; }
      else if (dir === 'down') { ahead = b.top - a.bottom; aside = gap(a.left, a.right, b.left, b.right); drift = Math.abs(bx - ax); if (by <= ay) continue; }
      else { ahead = a.top - b.bottom; aside = gap(a.left, a.right, b.left, b.right); drift = Math.abs(bx - ax); if (by >= ay) continue; }
      if (ahead < -4) continue;                                                   // it overlaps in the direction of travel: not really "that way"
      const score = Math.max(0, ahead) + aside * 3 + drift * 0.15;
      if (score < bestScore) { bestScore = score; best = n; }
    }
    navFocus(best);
  }
  let opener = null;                          // where the highlight was before a panel opened
  const rememberFocus = () => { const a = document.activeElement; if (a && a !== document.body && navScope() === document.body) opener = a; };
  function restoreFocus() {
    if (!TV) return;
    setTimeout(() => {
      const scope = navScope(), items = navItems(scope);
      if (items.includes(document.activeElement)) return;
      navFocus(opener && items.includes(opener) ? opener : navStart(scope, items));
    }, 0);
  }
  /* the Android app calls these: Back closes whatever is open, and leaving the app stops the music */
  window.encoreBack = () => {
    if (S.full && !dialogOpen() && $('menu').hidden && !S.digits) { setFull(false); return true; }
    if (!$('menu').hidden) { closeMenu(); restoreFocus(); return true; }
    for (const id of DIALOGS) if (!$(id).hidden) { closeDialog(id); restoreFocus(); return true; }
    if (S.digits) { S.digits = ''; renderDigits(); return true; }
    return false;
  };
  window.encorePause = () => { if (S.player && S.player.state === 'playing') S.player.pause(); };

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'MediaPlayPause' || e.key === 'MediaPlay' || e.key === 'MediaPause') { togglePlay(); e.preventDefault(); return; }
    if (e.key === 'MediaTrackNext' || e.key === 'MediaFastForward') { nextPressed(); e.preventDefault(); return; }
    if (e.key === 'MediaTrackPrevious' || e.key === 'MediaRewind') { restart(); e.preventDefault(); return; }
    if (e.key === 'MediaStop') { if (S.cur) toIdle(); e.preventDefault(); return; }
    if (TV && /^Arrow/.test(e.key)) {
      const t = e.target, side = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
      const field = t && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes(t.type)));
      if (side && t && t.tagName === 'INPUT' && t.type === 'range') return;       // left and right move a slider
      if (side && field && t.value) return;                                       // and the cursor inside text
      e.preventDefault();
      navMove(e.key.slice(5).toLowerCase());
      return;
    }
    if (!$('dlgMake').hidden && !$('mk3').hidden) {
      if (e.key === ' ' || e.code === 'Space') { e.preventDefault(); makerTap(); } else if (e.key === 'Backspace') { e.preventDefault(); makerUndo(); }
      return;
    }
    if (e.key === 'Escape') { const any = dialogOpen() || !$('menu').hidden; closeMenu(); for (const id of DIALOGS) if (!$(id).hidden) closeDialog(id); if (!any && S.full) setFull(false); return; }
    if (typing(e.target) || dialogOpen()) return;
    if (/^[0-9]$/.test(e.key)) { typeDigit(e.key); e.preventDefault(); return; }
    if (e.key === 'Backspace' && S.digits) { eraseDigit(); e.preventDefault(); return; }
    if (e.key === 'Enter' && S.digits) { enterDigits(); e.preventDefault(); return; }
    if (e.target && e.target.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) return;
    const k = e.key.toLowerCase();
    if (k === ' ') { togglePlay(); e.preventDefault(); }
    else if (k === 'n') nextPressed();
    else if (k === 'r') restart();
    else if (k === 'f') fullScreen();
    else if (k === 'v') toggleVocal();
    else if (k === 'arrowup') { nudgeKey(1); e.preventDefault(); }
    else if (k === 'arrowdown') { nudgeKey(-1); e.preventDefault(); }
    else if (k === 'arrowright') nudgeTempo(5);
    else if (k === 'arrowleft') nudgeTempo(-5);
    else if (k === '[') nudgeLyrics(-0.1);
    else if (k === ']') nudgeLyrics(0.1);
  });
  /* after a mouse click, give the keyboard back to the stage so Space still pauses */
  document.addEventListener('click', (e) => {
    const b = e.detail > 0 && e.target.closest && e.target.closest('button');
    if (b && !dialogOpen()) b.blur();
  });
  let resizeTimer = null;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(redrawSlots, 120); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(redrawSlots).catch(() => {});

  /* ---------- dialogs and the row menu ---------- */
  function openDialog(id) {
    rememberFocus(); closeMenu();
    $(id).hidden = false;
    const f = $(id).querySelector('button.primary, input:not([type="file"])');
    if (f && f.getClientRects().length) f.focus(); else if (TV) navFocus(navStart($(id), navItems($(id))));
  }
  function closeDialog(id) { $(id).hidden = true; if (id === 'dlgMake') makerStop(); restoreFocus(); }
  document.querySelectorAll('.veil').forEach((v) => {
    v.addEventListener('mousedown', (e) => { if (e.target === v) closeDialog(v.id); });
    v.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeDialog(v.id)));
  });
  function closeMenu() { $('menu').hidden = true; }
  $('vocalFile').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0], song = S.vocalFor; e.target.value = '';
    if (!f || !song) return;
    if (!/^audio\//.test(f.type) && !/\.(mp3|m4a|aac|wav|ogg|opus|webm|flac)$/i.test(f.name)) { toast('Choose an audio file, such as an MP3.'); return; }
    song.vocal = f; await save(song);
    if (S.cur === song) Voices.load(song);
    toast('Vocal track added to ' + song.title + '. Set its level in the Mixer under Vocals.');
  });
  function openMenu(anchor, song) {
    const m = $('menu');
    m.textContent = '';
    const add = (text, fn, cls) => { const b = el('button', cls || '', text); b.type = 'button'; b.addEventListener('click', fn); m.appendChild(b); return b; };
    add('Sing this now', () => { closeMenu(); startSong(song); });
    add('Song details', () => { closeMenu(); openEdit(song); });
    if (song.kind === 'midi' || song.kind === 'audio') add(hasLyrics(song) ? 'Redo the lyrics timing' : 'Add lyrics', () => { closeMenu(); openMaker(song); });
    add('Add to a playlist', () => {
      m.textContent = '';
      for (const pl of S.playlists) add(pl.name, () => {
        closeMenu();
        if (pl.songIds.includes(song.id)) { toast('Already in ' + pl.name + '.'); return; }
        pl.songIds.push(song.id); savePlaylists(); renderBook(); toast('Added to ' + pl.name + '.');
      });
      add('New playlist…', () => { closeMenu(); openName(song); });
      if (TV) navFocus(m.querySelector('button'));
    });
    if (S.filter === 'list' && curPlaylist()) add('Take out of this playlist', () => {
      const pl = curPlaylist(); closeMenu();
      pl.songIds = pl.songIds.filter((id) => id !== song.id); savePlaylists(); renderBook();
    });
    if (song.kind !== 'link') add(song.vocal ? 'Change the vocal track…' : 'Add a vocal track…', () => { closeMenu(); S.vocalFor = song; $('vocalFile').click(); });
    if (song.vocal) add('Remove the vocal track', async () => { closeMenu(); song.vocal = null; await save(song); if (S.cur === song) Voices.load(song); toast('Vocal track removed.'); });
    if (song.duet) add('Remove the duet voice', async () => { closeMenu(); song.duet = null; await save(song); if (S.cur === song) Voices.load(song); toast('Duet voice removed.'); });
    if (song.cloud && song.blob) add('Remove the copy on this device', async () => {
      closeMenu();
      if (S.cur === song) toIdle();
      song.blob = null; await save(song); renderAll(); toast('Removed. It downloads again the next time it is sung.');
    });
    const del = add('Delete song', () => {
      if (del.dataset.sure) { closeMenu(); deleteSong(song); } else { del.dataset.sure = '1'; del.textContent = 'Press again to delete'; }
    }, 'danger');
    rememberFocus();
    m.hidden = false;
    if (TV) navFocus(m.querySelector('button'));
    const r = anchor.getBoundingClientRect(), mw = m.offsetWidth, mh = m.offsetHeight;
    m.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, r.right - mw)) + 'px';
    m.style.top = (r.bottom + mh + 8 > window.innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + 'px';
  }
  document.addEventListener('mousedown', (e) => { if (!$('menu').hidden && !e.target.closest('#menu') && !e.target.closest('.song .icon')) closeMenu(); });

  async function deleteSong(song) {
    if (S.cur === song) toIdle();
    S.queue = S.queue.filter((q) => q.song !== song);
    S.songs = S.songs.filter((s) => s !== song);
    for (const pl of S.playlists) pl.songIds = pl.songIds.filter((id) => id !== song.id);
    savePlaylists();
    if (song.demo) LS.set('demoHidden', LS.get('demoHidden', []).concat(song.id)); else await store.del(song.id);
    if (song.cloud) LS.set('driveHidden', LS.get('driveHidden', []).concat(song.cloud.id).slice(-5000));   // so the next check does not bring it back
    renderAll();
    toast('Deleted ' + song.title + '.');
  }

  let editing = null;
  function openEdit(song) {
    editing = song;
    $('edTitle').value = song.title; $('edArtist').value = song.artist || ''; $('edNum').value = song.num; $('edOffset').value = song.offset || 0; $('edKey').value = song.key || 0; $('edTempo').value = song.tempo || 100; $('edVocalAt').value = song.vocalAt || 0; $('edVocalRow').hidden = !song.vocal;
    $('edErr').hidden = true;
    $('edDropLyrics').hidden = !song.lrc;
    openDialog('dlgEdit');
  }
  $('edSave').addEventListener('click', async () => {
    const s = editing, err = $('edErr');
    s.edited = true;
    const title = $('edTitle').value.trim(), num = $('edNum').value.trim();
    const bad = (m) => { err.textContent = m; err.hidden = false; };
    if (!title) return bad('Give the song a title.');
    if (!/^\d{5}$/.test(num)) return bad('The song number needs exactly five digits.');
    const clash = songByNum(num);
    if (clash && clash !== s) return bad('Number ' + num + ' already belongs to ' + clash.title + '.');
    s.title = title; s.artist = $('edArtist').value.trim(); s.num = num;
    s.offset = Math.round(Math.max(-10, Math.min(10, parseFloat($('edOffset').value) || 0)) * 10) / 10;
    s.key = Math.max(-6, Math.min(6, parseInt($('edKey').value, 10) || 0));
    if (s.vocal) s.vocalAt = Math.round(Math.max(-30, Math.min(600, parseFloat($('edVocalAt').value) || 0)) * 100) / 100;
    const tp = parseInt($('edTempo').value, 10) || 100; s.tempo = tp === 100 ? 0 : Math.max(50, Math.min(150, tp));
    if (S.cur === s) { S.key = s.key; S.tempo = s.tempo || 100; applyControls(); }
    sortSongs(); await save(s);
    closeDialog('dlgEdit'); renderAll();
    if (S.cur === s) { $('tcNum').textContent = s.num; $('tcTitle').textContent = s.title; $('tcBy').textContent = s.artist; }
  });
  $('edDropLyrics').addEventListener('click', async () => {
    const s = editing; s.lrc = null; await save(s);
    closeDialog('dlgEdit'); renderAll(); toast('Removed the lyrics you added.');
  });

  /* ---------- adding songs ---------- */
  const MIDI_EXT = ['kar', 'mid', 'midi', 'rmi'], AUDIO_EXT = ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus'], VIDEO_EXT = ['mp4', 'webm', 'mov', 'm4v'];
  const splitName = (name) => { const i = name.lastIndexOf('.'); return i > 0 ? [name.slice(0, i), name.slice(i + 1).toLowerCase()] : [name, '']; };
  function kindOf(file) {
    const ext = splitName(file.name)[1];
    if (MIDI_EXT.includes(ext)) return 'midi';
    if (AUDIO_EXT.includes(ext)) return 'audio';
    if (VIDEO_EXT.includes(ext)) return 'video';
    if (ext === 'lrc') return 'lrc';
    if (/^audio\//.test(file.type)) return file.type === 'audio/midi' || file.type === 'audio/mid' ? 'midi' : 'audio';
    if (/^video\//.test(file.type)) return 'video';
    return null;
  }
  /* Song file names. "Artist - Title", "Title - Artist", and either one after a catalogue number such as
     "000027 - A Time for Us - Donny Osmond". Which order a collection uses is worked out from the names themselves:
     artists repeat from song to song, titles mostly do not. */
  const NO_ARTIST = /^(unknown|unknown artist|various|various artists|n\/?a|-+)$/i;
  function stripLead(base) {
    const clean = String(base || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    const m = clean.match(/^(\d{1,7})\s*[-.]\s*(.+)$/) || clean.match(/^(\d{5,7})\s+(.+)$/);
    if (m && (m[1].length >= 5 || m[2].includes(' - '))) return { lead: m[1], rest: m[2].trim() };
    return { lead: '', rest: clean };
  }
  function guessOrder(bases) {
    const left = new Set(), right = new Set();
    let n = 0;
    for (const b of bases) {
      const r = stripLead(b).rest, i = r.indexOf(' - ');
      if (i <= 0) continue;
      left.add(r.slice(0, i).trim().toLowerCase()); right.add(r.slice(r.lastIndexOf(' - ') + 3).trim().toLowerCase()); n++;
    }
    if (n < 12) return 'artist-title';
    return right.size < left.size * 0.75 ? 'title-artist' : 'artist-title';
  }
  function namesBy(base, order) {
    const r = stripLead(base).rest;
    let title = r, artist = '';
    if (order === 'title-artist') { const j = r.lastIndexOf(' - '); if (j > 0) { title = r.slice(0, j).trim(); artist = r.slice(j + 3).trim(); } }
    else { const i = r.indexOf(' - '); if (i > 0) { artist = r.slice(0, i).trim(); title = r.slice(i + 3).trim(); } }
    if (NO_ARTIST.test(artist)) artist = '';
    return { title: title || r, artist };
  }
  function namesFrom(base) { return namesBy(base, S.importOrder || 'artist-title'); }
  async function fixNames(list, order) {                          // songs named before this was understood: put title and artist right
    const changed = [];
    for (const s of list) {
      if (s.edited || s.demo || !s.fileName) continue;
      const nm = namesBy(splitName(s.fileName)[0], order);
      if (s.kind === 'midi' && s.tagTitle) continue;              // a KAR file's own title tag wins
      if (nm.title !== s.title || nm.artist !== (s.artist || '')) { s.title = nm.title; s.artist = nm.artist; changed.push(s); }
    }
    if (changed.length) { S.rev = (S.rev || 0) + 1; await store.putMany(changed); }
    return changed.length;
  }
  async function makeSong(file, kind, lrcText) {
    const [base] = splitName(file.name);
    const names = namesFrom(base);
    const song = { id: uid(), num: nextNum(), kind, fileName: file.name, size: file.size, blob: file, title: names.title || base, artist: names.artist, lrc: null, builtIn: false, offset: 0, added: Date.now(), sung: 0 };
    if (kind === 'midi') {
      const info = E.extractMidiLyrics(E.parseMidi(await file.arrayBuffer()));
      song.builtIn = info.lines.length > 0;
      if (info.title) { song.title = info.title; song.tagTitle = true; if (info.artist) song.artist = info.artist; }
    }
    if (lrcText != null) {
      const parsed = E.parseLrc(lrcText);
      if (parsed.lines.length) { song.lrc = lrcText; if (parsed.title && !names.artist) song.title = parsed.title; if (parsed.artist && !song.artist) song.artist = parsed.artist; }
    }
    return song;
  }
  async function importFiles(fileList) {
    const files = Array.from(fileList || []);
    const lrcs = new Map(), media = [];
    let ignored = 0;
    for (const f of files) {
      const k = kindOf(f);
      if (k === 'lrc') lrcs.set(splitName(f.name)[0].toLowerCase(), f); else if (k) media.push([f, k]); else ignored++;
    }
    let added = 0, attached = 0, dupes = 0;
    const failed = [];
    S.importOrder = guessOrder(media.map(([f]) => splitName(f.name)[0]));
    const vocals = new Map();
    for (let i = media.length - 1; i >= 0; i--) { const [f, k] = media[i], vb = k === 'audio' ? vocalBase(splitName(f.name)[0]) : ''; if (vb) { vocals.set(vb.toLowerCase(), f); media.splice(i, 1); } }
    for (const [vb, f] of vocals) { const s = S.songs.find((x) => x.fileName && splitName(x.fileName)[0].toLowerCase() === vb); if (s) { s.vocal = f; await save(s); attached++; vocals.delete(vb); } }
    for (const [f, k] of media) {
      if (S.songs.some((s) => s.fileName === f.name && s.size === f.size)) { dupes++; continue; }
      const key = splitName(f.name)[0].toLowerCase();
      try {
        const lrcFile = k === 'video' ? null : lrcs.get(key);
        const song = await makeSong(f, k, lrcFile ? await lrcFile.text() : null);
        if (lrcFile) lrcs.delete(key);
        if (vocals.has(key)) { song.vocal = vocals.get(key); vocals.delete(key); }
        S.songs.push(song); await save(song); added++;
      } catch (e) { failed.push(f.name + ': ' + (e.message || 'could not be read.')); }
    }
    for (const [key, f] of lrcs) {                              // lyrics for a song that is already in the book
      const s = S.songs.find((x) => x.fileName && splitName(x.fileName)[0].toLowerCase() === key && x.kind !== 'video');
      if (!s) { ignored++; continue; }
      const text = await f.text();
      if (E.parseLrc(text).lines.length) { s.lrc = text; await save(s); attached++; } else failed.push(f.name + ': no timed lyrics found in this file.');
    }
    sortSongs(); renderAll();
    if (WEB && added && $('autoLyrics') && $('autoLyrics').checked) autoLyrics();
    if (WEB && added && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    const parts = [];
    if (added) parts.push('Added ' + added + (added === 1 ? ' song' : ' songs'));
    if (attached) parts.push('attached lyrics to ' + attached);
    if (dupes) parts.push(dupes + ' already in the songbook');
    if (ignored) parts.push(ignored + (ignored === 1 ? ' file was' : ' files were') + ' not music');
    const res = $('addResult');
    res.hidden = !failed.length; res.textContent = failed.slice(0, 4).join('  ') + (failed.length > 4 ? '  and ' + (failed.length - 4) + ' more.' : '');
    if (parts.length) toast(parts.join(', ') + '.');
    if (added && !failed.length) closeDialog('dlgAdd');
  }
  $('btnAdd').addEventListener('click', () => { $('addResult').hidden = true; $('ytErr').hidden = true; openDialog('dlgAdd'); });
  $('btnDrive').addEventListener('click', () => { closeDialog('dlgAdd'); renderDrive(); openDialog('dlgDrive'); });
  $('usbGo').addEventListener('click', () => { Usb.sync(false).then((r) => { if (!r) renderUsb(); }, (e) => { usbStatus(e.message); }); });
  $('drvGo').addEventListener('click', driveCheck);
  $('drvOff').addEventListener('click', async () => {             // forget the folder; songs already copied here stay as ordinary songs
    const keepers = S.songs.filter((s) => s.cloud && (s.blob || s.usb)), drop = new Set(S.songs.filter((s) => s.cloud && !s.blob && !s.usb));
    if (S.cur && drop.has(S.cur)) toIdle();
    for (const s of keepers) delete s.cloud;
    S.songs = S.songs.filter((s) => !drop.has(s)); S.queue = S.queue.filter((q) => !drop.has(q.song));
    await store.putMany(keepers); await store.delMany(Array.from(drop, (s) => s.id));
    const dbg = BG.items.find((x) => x.cloud);                      // a background video not copied here cannot play without the key
    if (dbg && !dbg.blob) await BG.remove(dbg);
    Drive.cfg = { link: '', key: '' }; LS.set('drive', Drive.cfg); LS.set('driveHidden', []); LS.set('driveBgOff', '');
    renderAll(); renderDrive('Disconnected. Songs already copied to this device stay in the songbook.');
  });
  $('pickFiles').addEventListener('click', () => $('fileInput').click());
  $('pickFolder').addEventListener('click', () => $('folderInput').click());
  for (const id of ['fileInput', 'folderInput']) $(id).addEventListener('change', (e) => { importFiles(e.target.files); e.target.value = ''; });
  const drop = $('drop');
  for (const ev of ['dragenter', 'dragover']) document.addEventListener(ev, (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) { e.preventDefault(); drop.classList.add('over'); if ($('dlgMake').hidden && $('dlgEdit').hidden && $('dlgAdd').hidden) openDialog('dlgAdd'); } });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.classList.remove('over'); });
  document.addEventListener('drop', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault(); drop.classList.remove('over');
    if (!$('dlgMake').hidden) return;
    importFiles(e.dataTransfer.files);
  });

  function youtubeId(url) {
    const m = /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([A-Za-z0-9_-]{11})/.exec(url.trim());
    return m ? m[1] : (/^[A-Za-z0-9_-]{11}$/.test(url.trim()) ? url.trim() : null);
  }
  /* add a YouTube video to the songbook; used by the Add songs box and by the phone remote */
  /* ---------- find karaoke videos on YouTube by title ---------- */
  /* Uses YouTube's own search service with the Google key already saved for Drive. A found video is added the same
     way as a pasted link: it plays in YouTube's player on the stage. */
  const YT = {
    seen: new Map(), last: 0,
    plain(s) { const a = document.createElement('textarea'); a.innerHTML = String(s || ''); return a.value; },   // titles arrive with &amp; and friends
    explain(status, body) {
      const err = (body && body.error) || {}, first = (err.errors && err.errors[0]) || {}, msg = err.message || '';
      const why = (first.reason || '') + ' ' + (err.status || '') + ' ' + (Array.isArray(err.details) ? err.details.map((d) => (d && d.reason) || '').join(' ') : '');
      if (/quotaExceeded|dailyLimitExceeded|rateLimitExceeded/i.test(why)) return 'Today\'s YouTube searches are used up. They come back tomorrow.';
      if (status === 400 && /API key not valid/i.test(msg)) return 'Google did not accept the key. Check it under Add songs, Set up Google Drive.';
      if (/referer|referrer/i.test(msg)) return 'The Google key is limited to another website. In its settings, allow ' + location.origin + '/*';
      if (/are blocked|API_KEY_SERVICE_BLOCKED/i.test(msg + why)) return 'Your Google key is not allowed to search YouTube yet. In Google Cloud, edit the key and add "YouTube Data API v3" to its API restrictions.';
      if (/accessNotConfigured|SERVICE_DISABLED/i.test(why + msg) || /has not been used in project|is disabled/i.test(msg)) return 'YouTube search is not switched on for your Google key yet. In Google Cloud, enable "YouTube Data API v3", wait a minute, and try again.';
      if (status === 403) return 'Your Google key cannot search YouTube yet. In Google Cloud: 1) open APIs & Services, Library, and enable "YouTube Data API v3"; 2) open Credentials, edit your key, and tick "YouTube Data API v3" under API restrictions. Then wait a few minutes and try again.';
      return 'YouTube search answered with an error' + (status ? ' (' + status + ')' : '') + '.' + (msg ? ' ' + msg.slice(0, 120) : '');
    },
    async search(q) {
      q = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 100);
      if (q.length < 2) return { error: 'Type a song title to search for.' };
      if (!Drive.cfg.key) return { error: 'YouTube search uses your Google key. Set up Google Drive first, under Add songs.' };
      const term = /karaoke|videoke|minus one|instrumental/i.test(q) ? q : q + ' karaoke';
      const hit = this.seen.get(term.toLowerCase());
      if (hit) return { q, items: hit };
      let res;
      try { res = await fetch('https://www.googleapis.com/youtube/v3/search?' + new URLSearchParams({ part: 'snippet', type: 'video', videoEmbeddable: 'true', maxResults: '12', q: term, key: Drive.cfg.key })); }
      catch (e) { return { error: 'Could not reach YouTube. Check the internet connection.' }; }
      let body = null; try { body = await res.json(); } catch (e) {}
      if (!res.ok) return { error: this.explain(res.status, body) };
      const items = ((body && body.items) || []).filter((x) => x && x.id && x.id.videoId).map((x) => ({ id: x.id.videoId, title: this.plain(x.snippet && x.snippet.title).slice(0, 110), by: this.plain(x.snippet && x.snippet.channelTitle).slice(0, 50) }));
      if (this.seen.size > 60) this.seen.clear();
      this.seen.set(term.toLowerCase(), items);
      return { q, items };
    },
  };
  async function ytFind(q) {                                         // the search inside Add songs
    const box = $('ytFound'), say = $('ytFindMsg');
    $('ytFindQ').value = q;
    box.textContent = ''; say.hidden = false; say.style.color = 'var(--mute)'; say.textContent = 'Searching YouTube…';
    const r = await YT.search(q);
    if (r.error) { say.style.color = 'var(--rose)'; say.textContent = r.error; return; }
    if (!r.items.length) { say.textContent = 'YouTube found no karaoke video for that. Try the artist name as well.'; return; }
    say.textContent = 'Choose a video. It is added to the songbook and reserved.';
    for (const v of r.items) {
      const li = el('li', 'ytrow');
      const img = document.createElement('img'); img.alt = ''; img.loading = 'lazy'; img.src = 'https://i.ytimg.com/vi/' + v.id + '/default.jpg';
      const txt = el('div'); txt.append(el('b', '', v.title), el('small', '', v.by));
      const have = S.songs.find((x) => x.yt === v.id);
      const b = el('button', 'btn hot', have ? 'Reserve' : 'Add and reserve'); b.type = 'button';
      b.addEventListener('click', async () => {
        b.disabled = true;
        const res = await addYouTube('https://youtu.be/' + v.id, v.title, '');
        if (res.song) { reserve(res.song); b.textContent = 'Reserved'; } else { b.disabled = false; toast(res.error || 'That video could not be added.'); }
      });
      li.append(img, txt, b); box.appendChild(li);
    }
    if (TV) { const f = box.querySelector('button'); if (f) f.focus(); }
  }

  async function addYouTube(url, title, artist) {
    const id = youtubeId(String(url || ''));
    title = String(title || '').trim().slice(0, 120); artist = String(artist || '').trim().slice(0, 80);
    if (!id) return { error: 'That does not look like a YouTube video link. Copy the link from the video page.' };
    if (!title && !WEB) return { error: 'Type the song title so you can find it in the songbook.' };
    const have = S.songs.find((x) => x.yt === id);
    if (have) return { error: 'This video is already in the songbook as number ' + have.num + '.', song: have };
    let found = '';
    if (!title) {
      try {
        const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id));
        if (r.ok) found = String((await r.json()).title || '').trim();
      } catch (e) {}
    }
    const song = { id: uid(), num: nextNum(), kind: 'link', yt: id, title: title || found || 'YouTube video', autoTitle: !title && !found, artist, lrc: null, builtIn: false, offset: 0, added: Date.now(), sung: 0 };
    S.songs.push(song); sortSongs(); await save(song);
    renderAll();
    return { song };
  }
  $('ytFindGo').addEventListener('click', () => ytFind($('ytFindQ').value));
  $('ytFindQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); ytFind($('ytFindQ').value); } });
  $('ytAdd').addEventListener('click', async () => {
    const err = $('ytErr');
    const res = await addYouTube($('ytUrl').value, $('ytTitle').value, $('ytArtist').value);
    if (res.error) { err.textContent = res.error; err.hidden = false; return; }
    $('ytUrl').value = ''; $('ytTitle').value = ''; $('ytArtist').value = ''; err.hidden = true;
    closeDialog('dlgAdd'); toast('Added as number ' + res.song.num + '.');
  });

  /* ---------- lyrics from LRCLIB, a free lyrics library (site version only) ---------- */
  const norm = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  async function lyricsSearch(q) {
    const r = await fetch('https://lrclib.net/api/search?q=' + encodeURIComponent(q));
    if (!r.ok) throw new Error('The lyrics site answered with error ' + r.status + '.');
    const list = await r.json();
    return Array.isArray(list) ? list : [];
  }
  function lengthOf(blob) {                                       // seconds of a music file
    return new Promise((res) => {
      const a = document.createElement('audio'), url = URL.createObjectURL(blob);
      const done = (v) => { URL.revokeObjectURL(url); res(v); };
      a.preload = 'metadata';
      a.onloadedmetadata = () => done(isFinite(a.duration) ? a.duration : 0);
      a.onerror = () => done(0);
      setTimeout(() => done(0), 8000);
      a.src = url;
    });
  }
  let autoBusy = false;
  async function autoLyrics() {                                   // timed lyrics for music files that have none
    if (autoBusy) return;
    autoBusy = true;
    let got = 0;
    try {
      for (const s of S.songs.slice()) {
        if (s.kind !== 'audio' || s.lrc || s.lyricsTried || s.demo || !s.blob) continue;
        s.lyricsTried = true;
        try {
          const secs = await lengthOf(s.blob);
          if (!secs) { await save(s); continue; }
          const want = norm(s.title);
          const hits = (await lyricsSearch((s.artist ? s.artist + ' ' : '') + s.title))
            .filter((h) => h.syncedLyrics && Math.abs((h.duration || 0) - secs) <= 2.5 && (norm(h.trackName) === want || norm(h.trackName).includes(want) || want.includes(norm(h.trackName))))
            .sort((a, b) => Math.abs(a.duration - secs) - Math.abs(b.duration - secs));
          if (hits.length && E.parseLrc(hits[0].syncedLyrics).lines.length) {
            s.lrc = hits[0].syncedLyrics; s.lrcAuto = true; got++;
            if (!s.artist && hits[0].artistName) s.artist = hits[0].artistName;
          }
          await save(s);
        } catch (e) { s.lyricsTried = false; break; }             // offline or the site is down: try again another time
        await new Promise((r) => setTimeout(r, 400));
      }
    } finally { autoBusy = false; }
    if (got) { renderAll(); toast('Found timed lyrics for ' + got + (got === 1 ? ' song.' : ' songs.')); }
  }
  if ($('mkFind')) {
    if (!WEB) $('mkFind').parentElement.hidden = true;
    $('mkFind').addEventListener('click', async () => {
      const msg = $('mkFindMsg'), list = $('mkFound');
      const q = ($('mkArtist').value.trim() + ' ' + $('mkTitle').value.trim()).trim();
      if (!q) { msg.textContent = 'Type the song title on the first step.'; return; }
      msg.textContent = 'Searching…'; list.hidden = true; list.textContent = '';
      let hits;
      try { hits = (await lyricsSearch(q)).filter((h) => !h.instrumental && (h.syncedLyrics || h.plainLyrics)).slice(0, 15); }
      catch (e) { msg.textContent = (e.message || 'The lyrics site could not be reached.') + ' You can still paste the lyrics below.'; return; }
      if (!hits.length) { msg.textContent = 'Nothing found for “' + q + '”. Check the title and artist, or paste the lyrics below.'; return; }
      msg.textContent = 'Pick the version that matches your music. Timed ones need no tapping if the recording is the same.';
      for (const h of hits) {
        const li = el('li', 'song');
        li.appendChild(el('span', 'n', fmt(h.duration)));
        const t = el('div', 't'), b = el('b', '', h.trackName || 'Untitled');
        b.appendChild(el('span', 'tag' + (h.syncedLyrics ? '' : ' warn'), h.syncedLyrics ? 'TIMED' : 'WORDS ONLY'));
        t.append(b, el('span', '', [h.artistName, h.albumName].filter(Boolean).join(' · ')));
        const use = el('button', 'btn', 'Use'); use.type = 'button';
        use.addEventListener('click', () => {
          const timedOk = h.syncedLyrics && M.kind !== 'midi';    // a MIDI version rarely matches the record's timing
          $('mkText').value = timedOk ? h.syncedLyrics : (h.plainLyrics || String(h.syncedLyrics).replace(/\[[^\]]*\]/g, '').trim());
          list.hidden = true;
          msg.textContent = timedOk ? 'Timed lyrics loaded. Press Next.' : 'Words loaded. Press Next to tap them in time with your music.';
        });
        li.append(t, use);
        list.appendChild(li);
      }
      list.hidden = false;
    });
  }
  if (!WEB && $('autoLyrics')) $('autoLyrics').parentElement.hidden = true;

  /* ---------- song maker ---------- */

  /* ---------- songs kept in a Google Drive folder ---------- */
  /* The folder is shared as "Anyone with the link". The app lists it with the owner's own Google key, shows every
     song in the songbook, and copies a song to this device the first time it is sung. */
  const BGV = /^bgv\.(mp4|webm)$/i;
  const Drive = {
    cfg: LS.get('drive', { link: '', key: '' }), busy: false,
    on() { return !!(this.cfg.link && this.cfg.key && this.parse(this.cfg.link)); },
    parse(link) {
      link = String(link || '').trim();
      const m = link.match(/\/folders\/([\w-]{10,})/) || link.match(/[?&]id=([\w-]{10,})/) || link.match(/^([\w-]{15,})$/);
      if (!m) return null;
      const rk = link.match(/[?&]resourcekey=([\w-]+)/i);
      return { id: m[1], rk: rk ? rk[1] : '' };
    },
    explain(status, body) {                                         // Google's answer, in plain words
      const err = (body && body.error) || {}, first = (err.errors && err.errors[0]) || {}, why = first.reason || err.status || '', msg = err.message || '';
      if (status === 400 && /API key not valid|API_KEY_INVALID/i.test(msg + why)) return 'Google did not accept the key. Copy it again from the Google Cloud page.';
      if (/referer|referrer/i.test(msg)) return 'The key is limited to another website. In its settings, allow ' + location.origin + '/*';
      if (/accessNotConfigured|SERVICE_DISABLED/i.test(why + msg) || /has not been used in project|is disabled/i.test(msg)) return 'The Google Drive API is not switched on for this key yet. Switch it on in Google Cloud, wait a minute, and try again.';
      if (status === 404 || /notFound/i.test(why)) return 'Google could not find it. Check the link, and that sharing is set to "Anyone with the link".';
      if (/downloadQuotaExceeded|rateLimit|userRateLimit/i.test(why)) return 'Google is limiting downloads right now. Try again in a little while.';
      if (/cannotDownload/i.test(why)) return 'Google will not let this file be downloaded.';
      if (status === 403) return 'Google refused. Check that the folder is shared as "Anyone with the link".' + (msg ? ' (' + msg.slice(0, 120) + ')' : '');
      return 'Google Drive answered with an error' + (status ? ' (' + status + ')' : '') + '.' + (msg ? ' ' + msg.slice(0, 120) : '');
    },
    async call(path, params, rkPairs) {
      const qs = new URLSearchParams(Object.assign({}, params, { key: this.cfg.key }));
      const headers = {};
      if (rkPairs && rkPairs.length) headers['X-Goog-Drive-Resource-Keys'] = rkPairs.join(',');
      let res;
      try { res = await fetch('https://www.googleapis.com/drive/v3/' + path + '?' + qs, { headers }); }
      catch (e) { throw new Error('Could not reach Google Drive. Check the internet connection.'); }
      if (!res.ok) { let body = null; try { body = await res.json(); } catch (e) {} throw new Error(this.explain(res.status, body)); }
      return res;
    },
    MAX: 89000,                                                     // five-digit numbers leave room for about this many songs
    async list(root, onCount) {                                     // every file in the folder and the folders inside it
      const out = [], todo = [{ id: root.id, rk: root.rk, depth: 0, path: '' }];
      while (todo.length && out.length < 200000) {
        const dir = todo.shift();
        let pageToken = '';
        do {
          const params = { q: "'" + dir.id + "' in parents and trashed = false", pageSize: '1000', orderBy: 'name',
            fields: 'nextPageToken,files(id,name,mimeType,size,resourceKey)', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' };
          if (pageToken) params.pageToken = pageToken;
          const data = await (await this.call('files', params, dir.rk ? [dir.id + '/' + dir.rk] : null)).json();
          for (const f of data.files || []) {
            if (f.mimeType === 'application/vnd.google-apps.folder') { if (dir.depth < 5) todo.push({ id: f.id, rk: f.resourceKey || '', depth: dir.depth + 1, path: dir.path + f.name + '/' }); }
            else if (!/^application\/vnd\.google-apps\./.test(f.mimeType || '')) out.push({ id: f.id, rk: f.resourceKey || '', name: f.name, size: +f.size || 0, path: dir.path });
          }
          pageToken = data.nextPageToken || '';
          if (onCount) onCount(out.length);
        } while (pageToken && out.length < 200000);
      }
      return out;
    },
    async sync(quiet, onCount) {                                    // bring the songbook in line with the folder
      if (this.busy) return null;
      const root = this.parse(this.cfg.link);
      if (!root || !this.cfg.key) throw new Error('Paste the folder link and the key first.');
      this.busy = true;
      try {
        const files = await this.list(root, onCount);
        const hidden = new Set(LS.get('driveHidden', [])), known = new Map();
        for (const s of S.songs) if (s.cloud) known.set(s.cloud.id, s);
        const lrcs = new Map(), media = [];
        const bgs = files.filter((f) => BGV.test(f.name)).sort((a, b) => a.path.length - b.path.length);   // bgv.mp4: the video behind the lyrics, not a song
        const bgIds = new Set(bgs.map((f) => f.id));
        const vocalFiles = new Map();
        for (const f of files) {
          if (bgIds.has(f.id)) continue;
          const k = kindOf({ name: f.name, type: '' });
          const vb = k === 'audio' ? vocalBase(splitName(f.name)[0]) : '';
          if (vb) { vocalFiles.set((f.path + vb).toLowerCase(), f); continue; }
          if (k === 'lrc') lrcs.set((f.path + splitName(f.name)[0]).toLowerCase(), f); else if (k) media.push([f, k]);
        }
        let added = 0, attached = 0, full = 0;
        const changed = [];
        const order = this.cfg.order = guessOrder(media.map(([f]) => splitName(f.name)[0]));
        const seen = new Set(), used = new Set(S.songs.map((s) => s.num));
        let at = 10001;
        const freeNum = () => { while (used.has(String(at)) && at < 99999) at++; return String(at); };   // the lowest number nobody has
        for (const [f, k] of media) {
          seen.add(f.id);
          const lrc = k === 'video' ? null : lrcs.get((f.path + splitName(f.name)[0]).toLowerCase());
          const vf = k === 'video' ? null : vocalFiles.get((f.path + splitName(f.name)[0]).toLowerCase());
          const old = known.get(f.id);
          if (old) {
            if (vf && old.cloud.vocalId !== vf.id) { old.cloud.vocalId = vf.id; old.cloud.vocalRk = vf.rk; changed.push(old); attached++; }
            if (lrc && !old.cloud.lrcId) { old.cloud.lrcId = lrc.id; old.cloud.lrcRk = lrc.rk; changed.push(old); attached++; }
            if (old.fileName !== f.name && !old.edited) { old.fileName = f.name; const nm = namesBy(splitName(f.name)[0], order); old.title = nm.title; old.artist = nm.artist; changed.push(old); S.rev = (S.rev || 0) + 1; }
            continue;
          }
          if (hidden.has(f.id)) continue;
          if (S.songs.length >= this.MAX) { full++; continue; }
          const base = splitName(f.name)[0];
          let num = '';
          const lead = stripLead(base).lead;                         // "12345 - Artist - Title" keeps its own number on every device
          if (lead.length === 5 && +lead > 0 && !used.has(lead)) num = lead;
          const names = namesBy(base, order);
          if (!num) num = freeNum();
          used.add(num);
          const song = { id: uid(), num, kind: k, fileName: f.name, size: f.size, blob: null, title: names.title || base, artist: names.artist, lrc: null, builtIn: false, offset: 0, added: Date.now(), sung: 0,
            cloud: { id: f.id, rk: f.rk, lrcId: lrc ? lrc.id : '', lrcRk: lrc ? lrc.rk : '', vocalId: vf ? vf.id : '', vocalRk: vf ? vf.rk : '' } };
          S.songs.push(song); changed.push(song); added++;
        }
        if (changed.length && !(await store.putMany(changed)) && !S.warnedSave) { S.warnedSave = true; toast('This browser did not save the song list. It stays until you close the page.'); }
        let gone = 0;                                                // taken out of the folder, and never copied here: drop it from the book
        const drop = new Set(S.songs.filter((s) => s.cloud && S.cur !== s && (bgIds.has(s.cloud.id) || (!seen.has(s.cloud.id) && !s.blob))));
        if (drop.size) {
          S.songs = S.songs.filter((s) => !drop.has(s)); S.queue = S.queue.filter((q) => !drop.has(q.song));
          await store.delMany(Array.from(drop, (s) => s.id)); gone = drop.size;
        }
        const fixed = await fixNames(S.songs.filter((s) => s.cloud), order);
        this.cfg.count = media.length; this.cfg.checked = Date.now(); LS.set('drive', this.cfg);
        if (fixed) toast('Fixed the title and artist of ' + fixed.toLocaleString() + ' songs.');
        sortSongs(); renderAll();
        if (!quiet || added) toast(added ? 'Added ' + added + (added === 1 ? ' song' : ' songs') + ' from Google Drive.' : 'The songbook already matches the Drive folder.');
        if (bgs[0]) BG.fromDrive(bgs[0]).catch(() => {});
        return { added, attached, gone, full, total: media.length, bg: !!bgs[0] };
      } finally { this.busy = false; }
    },
    mediaUrl(id) { return 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?' + new URLSearchParams({ alt: 'media', supportsAllDrives: 'true', key: this.cfg.key }); },
    async blob(id, rk, onPct, size) {
      const res = await this.call('files/' + encodeURIComponent(id), { alt: 'media', supportsAllDrives: 'true' }, rk ? [id + '/' + rk] : null);
      const total = +res.headers.get('Content-Length') || size || 0;
      if (!res.body || !onPct || !total) return res.blob();
      const reader = res.body.getReader(), parts = [];
      let got = 0, last = -1;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value); got += value.length;
        const pc = Math.min(99, Math.floor(got * 100 / total));
        if (pc !== last) { last = pc; onPct(pc); }
      }
      return new Blob(parts, { type: res.headers.get('Content-Type') || '' });
    },
    async fetchSong(song, onPct) {                                  // copy one song to this device, with its lyrics file
      if (song.blob || !song.cloud) return;
      if (!this.cfg.key) throw new Error('This song is in Google Drive. Add the Drive key again under Add songs.');
      const blob = await this.blob(song.cloud.id, song.cloud.rk, onPct, song.size);
      if (!blob.size) throw new Error('Google Drive sent an empty file.');
      let lrc = null;
      if (song.cloud.lrcId && !song.lrc) { try { lrc = await (await this.blob(song.cloud.lrcId, song.cloud.lrcRk)).text(); } catch (e) {} }
      if (song.cloud.vocalId && !song.vocal) { try { const v = await this.blob(song.cloud.vocalId, song.cloud.vocalRk); if (v.size) song.vocal = v; } catch (e) {} }
      if (song.kind === 'midi') { try { song.builtIn = E.extractMidiLyrics(E.parseMidi(await blob.arrayBuffer())).lines.length > 0; } catch (e) {} }
      if (lrc && E.parseLrc(lrc).lines.length) song.lrc = lrc;
      song.blob = blob; song.size = blob.size;
      await save(song);
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    },
  };
  /* ---------- songs on a USB drive (the TV app only) ---------- */
  /* The TV app reads a USB drive with a "songs" folder: the songbook comes from the drive, songs play straight from it,
     and bgv.mp4 on the drive is the background. Nothing is copied into the app, and no internet or key is needed. */
  const Usb = {
    native: window.MJNUsb || null, info: null, present: false, busy: false, ticket: 0, wait: null,
    cfg: LS.get('usb', { count: 0, base: '' }),
    url(abs) { return 'https://mjn-usb.local/f?p=' + encodeURIComponent(abs); },
    fileUrl(rel) { return this.info && this.info.base ? this.url(this.info.base.replace(/\/$/, '') + '/' + rel) : ''; },
    find() {
      if (!this.native) return { state: 'none' };
      try { this.info = JSON.parse(this.native.find()); } catch (e) { this.info = { state: 'error' }; }
      this.present = this.info.state === 'ok';
      return this.info;
    },
    list() {                                                        // the file names under the songs folder, from the TV app
      const ticket = ++this.ticket, names = [];
      return new Promise((res, rej) => {
        const t = setTimeout(() => { this.wait = null; rej(new Error('The song drive took too long to read.')); }, 300000);
        this.wait = { ticket, add: (n) => { for (const x of n) names.push(x); if (names.length % 15000 < 3000) usbStatus('Reading the song drive… ' + names.length.toLocaleString() + ' files'); },
          done: (d) => { clearTimeout(t); this.wait = null; if (d && d.error) rej(new Error(d.error)); else res(names); } };
        this.native.scan(this.info.base, ticket);
      });
    },
    async sync(quiet) {
      if (!this.native || this.busy) return null;
      const info = this.find();
      renderUsb();
      if (info.state !== 'ok') { BG.apply(); return null; }
      this.busy = true;
      try {
        usbStatus('Reading the song drive…');
        const names = await this.list();
        const known = new Map(), byFile = new Map();
        for (const s of S.songs) { if (s.usb) known.set(s.usb.p.toLowerCase(), s); else if (s.cloud && !s.blob && s.fileName) byFile.set(s.fileName.toLowerCase(), s); }
        const dirOf = (rel) => rel.slice(0, rel.lastIndexOf('/') + 1), fileOf = (rel) => rel.slice(rel.lastIndexOf('/') + 1);
        const lrcs = new Map(), vocals = new Map(), media = [];
        for (const rel of names) {
          const name = fileOf(rel);
          if (BGV.test(name)) continue;
          const k = kindOf({ name, type: '' });
          const vb = k === 'audio' ? vocalBase(splitName(name)[0]) : '';
          if (vb) { vocals.set((dirOf(rel) + vb).toLowerCase(), rel); continue; }
          if (k === 'lrc') lrcs.set((dirOf(rel) + splitName(name)[0]).toLowerCase(), rel); else if (k) media.push([rel, name, k]);
        }
        const order = guessOrder(media.map(([, name]) => splitName(name)[0]));
        const used = new Set(S.songs.map((s) => s.num)), seen = new Set(), changed = [];
        let at = 10001, added = 0, full = 0;
        const freeNum = () => { while (used.has(String(at)) && at < 99999) at++; return String(at); };
        for (const [rel, name, k] of media) {
          const key = rel.toLowerCase(); seen.add(key);
          const stem = (dirOf(rel) + splitName(name)[0]).toLowerCase();
          const lrc = k === 'video' ? '' : (lrcs.get(stem) || ''), vocal = k === 'video' ? '' : (vocals.get(stem) || '');
          let s = known.get(key);
          if (!s && byFile.has(name.toLowerCase())) { s = byFile.get(name.toLowerCase()); byFile.delete(name.toLowerCase()); }   // already listed from Google Drive: keep its number
          if (s) {
            if (!s.usb || s.usb.p !== rel || s.usb.lrc !== lrc || s.usb.vocal !== vocal) { s.usb = { p: rel, lrc, vocal }; changed.push(s); }
            continue;
          }
          if (S.songs.length >= Drive.MAX) { full++; continue; }
          const base = splitName(name)[0];
          let num = '';
          const lead = stripLead(base).lead;
          if (lead.length === 5 && +lead > 0 && !used.has(lead)) num = lead;
          if (!num) num = freeNum();
          used.add(num);
          const nm = namesBy(base, order);
          s = { id: uid(), num, kind: k, fileName: name, size: 0, blob: null, title: nm.title || base, artist: nm.artist, lrc: null, builtIn: false, offset: 0, added: Date.now(), sung: 0, usb: { p: rel, lrc, vocal } };
          S.songs.push(s); changed.push(s); added++;
        }
        if (changed.length) await store.putMany(changed);
        const drop = new Set(S.songs.filter((s) => s.usb && !s.cloud && !seen.has(s.usb.p.toLowerCase()) && S.cur !== s));   // taken off the drive
        if (drop.size) { S.songs = S.songs.filter((s) => !drop.has(s)); S.queue = S.queue.filter((q) => !drop.has(q.song)); await store.delMany(Array.from(drop, (s) => s.id)); }
        const fixed = await fixNames(S.songs.filter((s) => s.usb), order);
        const bgOn = !!(this.cfg.bgOn || info.bgv);
        if (info.bgv && !this.cfg.bgOn) { setPref('bg', 'mine'); applyPrefs(); }   // bgv.mp4 on the drive: the background for every song
        this.cfg = { count: media.length, base: info.base, checked: Date.now(), bgOn }; LS.set('usb', this.cfg);
        sortSongs(); renderAll(); BG.apply();
        if (fixed && !quiet) toast('Fixed the title and artist of ' + fixed.toLocaleString() + ' songs.');
        if (added || !quiet) toast(added ? 'Song drive: added ' + added.toLocaleString() + (added === 1 ? ' song.' : ' songs.') : 'Song drive: ' + media.length.toLocaleString() + ' songs, all in the songbook.');
        if (full) toast('The songbook is full at ' + Drive.MAX.toLocaleString() + ' songs; ' + full.toLocaleString() + ' on the drive were left out.');
        return { added, total: media.length, gone: drop.size };
      } finally { this.busy = false; renderUsb(); }
    },
    async fetchSong(song) {                                         // read one song from the drive for this time only
      const get = async (rel) => { const r = await fetch(this.fileUrl(rel)); if (!r.ok) throw new Error('The song drive did not send ' + fileOfRel(rel) + '. Is the drive still plugged in?'); return r.blob(); };
      let blob;
      try { blob = await get(song.usb.p); } catch (e) { this.find(); renderUsb(); throw e.message ? e : new Error('Plug the song drive into the TV to sing this song.'); }
      if (!blob.size) throw new Error('That song file on the drive is empty.');
      if (song.usb.lrc && !song.lrc) { try { const l = await (await get(song.usb.lrc)).text(); if (E.parseLrc(l).lines.length) song.lrc = l; } catch (e) {} }
      if (song.usb.vocal && !song.vocal) { try { const v = await get(song.usb.vocal); if (v.size) song.vocal = v; } catch (e) {} }
      if (song.kind === 'midi') { try { song.builtIn = E.extractMidiLyrics(E.parseMidi(await blob.arrayBuffer())).lines.length > 0; } catch (e) {} }
      song.blob = blob;
      await save(song);
    },
    bgvUrl() { return this.present && this.info.bgv ? this.url(this.info.bgv) : ''; },
  };
  const fileOfRel = (rel) => String(rel).slice(String(rel).lastIndexOf('/') + 1);
  async function fetchRemote(song, onPct) {                       // load a song kept elsewhere: the song drive first, then Google Drive
    if (song.blob) return;
    if (song.usb && Usb.native) {
      if (!Usb.present) Usb.find();
      if (Usb.present) return Usb.fetchSong(song);
      if (!song.cloud) throw new Error('This song is on the song drive. Plug the drive into the TV.');
    }
    if (song.cloud) { $('nowTime').textContent = 'Getting the song from Google Drive…'; return Drive.fetchSong(song, onPct); }
    throw new Error('This song is on the song drive. Plug the drive into the TV.');
  }
  let usbNote = '';
  function usbStatus(text) { usbNote = text; renderUsb(); }
  function renderUsb() {
    const box = $('usbBox');
    if (!box) return;
    box.hidden = !Usb.native;
    if (!Usb.native) return;
    const i = Usb.info || {}, n = S.songs.filter((s) => s.usb).length;
    const text = Usb.busy ? usbNote
      : i.state === 'ok' ? 'Song drive connected: ' + n.toLocaleString() + (n === 1 ? ' song' : ' songs') + ' in the songbook' + (i.bgv ? ', background video bgv.mp4 found.' : '. No bgv.mp4 on the drive.')
      : i.state === 'permission' ? 'Allow MJN KaraOK to read the USB drive (answer the question on the screen).'
      : i.state === 'denied' ? 'MJN KaraOK may not read USB drives. Allow "Files and media" for MJN KaraOK in the TV\'s app settings, then press Check the drive.'
      : i.state === 'nosongs' ? 'A USB drive is plugged in, but it has no folder called "songs". Put the songs in a folder named songs at the top of the drive.'
      : n ? 'The song drive is not plugged in. Its ' + n.toLocaleString() + ' songs stay in the songbook and play when it is back.'
      : 'Plug in a USB drive with your songs in a folder called "songs" (and bgv.mp4 for the background).';
    $('usbNote').textContent = text;
    $('usbGo').disabled = Usb.busy;
  }
  window.MJNUsbEvent = (type, d) => {                               // messages from the TV app
    if (type === 'files' && Usb.wait && d && d.ticket === Usb.wait.ticket) Usb.wait.add(d.names || []);
    else if (type === 'done' && Usb.wait && d && d.ticket === Usb.wait.ticket) Usb.wait.done(d);
    else if (type === 'changed') { clearTimeout(Usb.changeT); Usb.changeT = setTimeout(() => { Usb.sync(true).catch((e) => toast(e.message)); }, 1500); }   // a drive plugged in or pulled out
  };
  function renderDrive(msg, bad) {
    const st = $('drvStatus');
    $('drvLink').value = Drive.cfg.link || ''; $('drvKey').value = Drive.cfg.key || '';
    const n = S.songs.filter((s) => s.cloud).length, here = S.songs.filter((s) => s.cloud && s.blob).length;
    st.style.color = bad ? 'var(--rose)' : 'var(--mute)';
    st.textContent = msg || (Drive.on() ? n + (n === 1 ? ' song' : ' songs') + ' from Google Drive in the songbook, ' + here + ' copied to this device.' : 'Not connected yet.');
    $('drvOff').hidden = !Drive.on();
    $('addDriveNote').textContent = Drive.on() ? 'Connected. ' + n + (n === 1 ? ' song' : ' songs') + ' from your folder.' : 'Keep your songs in one Drive folder and every device shows the same songbook.';
  }
  async function driveCheck() {
    const link = $('drvLink').value.trim(), key = $('drvKey').value.trim();
    if (!Drive.parse(link)) { renderDrive('That does not look like a Google Drive folder link. Open the folder in Drive, choose Share, then Copy link.', true); $('drvLink').value = link; $('drvKey').value = key; return; }
    if (key.length < 20) { renderDrive('Paste the key from Google Cloud. It is a long line of letters and numbers.', true); $('drvLink').value = link; $('drvKey').value = key; return; }
    Drive.cfg = Object.assign({}, Drive.cfg, { link, key }); LS.set('drive', Drive.cfg);
    LS.set('driveBgOff', '');                                       // asking for a check brings back a background video removed earlier
    renderDrive('Looking in the folder…'); $('drvGo').disabled = true;
    try {
      const r = await Drive.sync(false, (n) => { $('drvStatus').textContent = 'Looking in the folder… ' + n.toLocaleString() + ' files so far'; });
      if (r && r.full) renderDrive('The songbook is full at ' + Drive.MAX.toLocaleString() + ' songs. ' + r.full.toLocaleString() + ' more in the folder were left out.', true);
      else if (r) renderDrive(r.total ? 'Found ' + r.total.toLocaleString() + (r.total === 1 ? ' song' : ' songs') + ' in the folder' + (r.added ? ', ' + r.added.toLocaleString() + ' new.' : '. Nothing new.') + (r.bg ? ' Background video found.' : '') : 'The folder has no song files yet. Put MIDI, KAR, MP3 or video files in it and check again.');
    } catch (e) { renderDrive(e.message, true); }
    $('drvGo').disabled = false;
  }

  const M = { song: null, file: null, kind: null, timed: false, mode: 'line', lines: [], units: [], marks: [], rate: 1, player: null, started: false, lrc: '', tick: null };
  function makerStep(n) {
    for (let i = 1; i <= 4; i++) $('mk' + i).hidden = i !== n;
    Array.from($('mkSteps').children).forEach((s, i) => s.classList.toggle('on', i === n - 1));
  }
  function makerStop() {
    clearInterval(M.tick); M.tick = null;
    if (M.player) { M.player.onend = null; M.player.unload(); M.player = null; }
    M.started = false;
  }
  async function openMaker(song) {
    toIdle();
    makerStop();
    M.song = song || null; M.file = null; M.kind = song ? song.kind : null; M.marks = []; M.lrc = '';
    $('mkH').textContent = song ? 'Lyrics for ' + song.title : 'Make a song';
    $('mkPick').hidden = !!song;
    $('mkFileName').textContent = song ? 'Music: ' + (song.fileName || song.title) : '';
    $('mkTitle').value = song ? song.title : ''; $('mkArtist').value = song ? song.artist || '' : '';
    $('mkText').value = '';
    if ($('mkFound')) { $('mkFound').hidden = true; $('mkFindMsg').textContent = ''; }
    for (const id of ['mkErr1', 'mkErr2']) $(id).hidden = true;
    makerStep(1);
    openDialog('dlgMake');
    if (song && online(song)) {
      $('mkFileName').textContent = song.usb ? 'Reading the song drive…' : 'Getting the song from Google Drive…';
      try { await fetchRemote(song); } catch (e) { toast(e.message); closeDialog('dlgMake'); return; }
      if (M.song !== song) return;
      $('mkFileName').textContent = 'Music: ' + (song.fileName || song.title);
    }
    if (song && hasLyrics(song)) {                              // start from the words the song already has
      try {
        const lines = song.lrc ? E.parseLrc(song.lrc).lines : E.extractMidiLyrics(E.parseMidi(await song.blob.arrayBuffer())).lines;
        if (M.song === song && !$('mkText').value) $('mkText').value = lines.map((l) => l.text).join('\n');
      } catch (e) {}
    }
  }
  $('btnMake').addEventListener('click', () => openMaker(null));
  $('mkPick').addEventListener('click', () => $('mkFile').click());
  $('mkFile').addEventListener('change', (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    const k = kindOf(f);
    if (k !== 'midi' && k !== 'audio') { $('mkErr1').textContent = 'Choose a music file: MP3, WAV, OGG, M4A, MIDI or KAR.'; $('mkErr1').hidden = false; return; }
    M.file = f; M.kind = k; $('mkErr1').hidden = true;
    $('mkFileName').textContent = f.name;
    const names = namesFrom(splitName(f.name)[0]);
    if (!$('mkTitle').value) $('mkTitle').value = names.title;
    if (!$('mkArtist').value) $('mkArtist').value = names.artist;
  });
  $('mkTo2').addEventListener('click', () => {
    const err = $('mkErr1');
    if (!M.song && !M.file) { err.textContent = 'Choose the music file first.'; err.hidden = false; return; }
    if (!$('mkTitle').value.trim()) { err.textContent = 'Type the song title.'; err.hidden = false; return; }
    err.hidden = true; makerStep(2); $('mkText').focus();
  });
  $('mkBack1').addEventListener('click', () => makerStep(1));
  $('mkBack2').addEventListener('click', () => { makerStop(); makerStep(2); });
  $('mkMode').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    M.mode = b.dataset.mode;
    Array.from($('mkMode').children).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  });
  $('mkSpeed').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    M.rate = +b.dataset.rate;
    Array.from($('mkSpeed').children).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    if (M.player) M.player.setTempo(M.rate);
  });
  $('mkTo3').addEventListener('click', async () => {
    const err = $('mkErr2');
    const rawText = $('mkText').value;
    if (/^\s*\[\d{1,3}:\d{1,2}/m.test(rawText)) {               // lyrics that already carry their times
      const timed = E.parseLrc(rawText).lines;
      if (timed.length) {
        makerStop();
        M.lines = timed.map((l) => l.text); M.lrc = rawText.replace(/\r\n|\r/g, '\n').trim() + '\n'; M.timed = true;
        err.hidden = true;
        $('mkDoneMsg').textContent = 'These lyrics already have times for ' + timed.length + ' lines, so there is nothing to tap. Save the song and sing it to check. If the words run early or late, adjust them in Song details, or tap them in yourself.';
        $('mkAgain').textContent = 'Tap them in myself';
        makerStep(4);
        return;
      }
    }
    M.timed = false;
    $('mkAgain').textContent = 'Tap it in again';
    M.lines = rawText.split(/\r\n|\r|\n/).map((l) => l.replace(/\[[^\]]*\]|<\d[^>]*>/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (!M.lines.length) { err.textContent = 'Paste or type the lyrics first.'; err.hidden = false; return; }
    M.units = [];
    M.lines.forEach((text, li) => {
      if (M.mode === 'word') text.split(' ').forEach((w, wi) => M.units.push({ li, wi, text: w })); else M.units.push({ li, wi: 0, text });
    });
    try {
      makerStop();
      const blob = M.song ? M.song.blob : M.file;
      if (M.kind === 'midi') { await midiP.load(null, E.parseMidi(await blob.arrayBuffer())); M.player = midiP; } else { await mediaP.load(blob); M.player = mediaP; }
    } catch (e) { err.textContent = e.message || 'The music could not be opened.'; err.hidden = false; return; }
    err.hidden = true;
    M.marks = []; M.started = false;
    M.player.setVolume(S.volume / 100); M.player.setGuide(1); M.player.setKey(0); M.player.setTempo(M.rate);
    M.player.onend = () => { if (M.marks.length < M.units.length) toast('The music ended before the last ' + (M.mode === 'word' ? 'word' : 'line') + '. Use Back one or Start again.'); };
    $('mkHelp').textContent = M.mode === 'word'
      ? 'Listen to the music. Tap the big button, or press Space, at the moment each highlighted word is sung.'
      : 'Listen to the music. Tap the big button, or press Space, at the moment each highlighted line begins.';
    makerStep(3); makerDraw();
    clearInterval(M.tick); M.tick = setInterval(makerDraw, 250);
    $('mkTap').focus();
  });
  function makerDraw() {
    const done = M.marks.length, total = M.units.length;
    const u = M.units[Math.min(done, total - 1)];
    const li = u.li;
    $('mkPrev').textContent = li > 0 ? M.lines[li - 1] : '';
    $('mkNext').textContent = M.lines[li + 1] || '';
    const cur = $('mkCur');
    cur.textContent = '';
    if (M.mode === 'word') {
      M.lines[li].split(' ').forEach((w, wi) => {
        const node = wi < u.wi ? el('span', 'done', w) : wi === u.wi ? el('mark', '', w) : el('span', '', w);
        cur.append(node, document.createTextNode(' '));
      });
    } else cur.appendChild(el('mark', '', M.lines[li]));
    const t = M.player ? M.player.time : 0;
    $('mkProg').textContent = (M.mode === 'word' ? 'Word ' : 'Line ') + Math.min(done + 1, total) + ' of ' + total + '   ' + fmt(t) + ' / ' + fmt(M.player ? M.player.duration : 0);
    $('mkTap').textContent = !M.started ? 'Start the music' : 'Tap (Space)';
  }
  async function makerTap() {
    if (!M.player || $('mk3').hidden) return;
    if (!M.started) {
      try {
        if (!(await E.unlock())) { toast('Click the big button to start the music.'); return; }
        if (M.player.kind === 'midi' && !E.soundInfo().kind) $('mkTap').textContent = 'Loading instruments…';
        await M.player.play(); M.started = true;
      } catch (e) { toast(e.message || 'The music could not start.'); }
      makerDraw(); return;
    }
    if (M.player.state !== 'playing') { try { await M.player.play(); } catch (e) {} }
    if (M.marks.length >= M.units.length) return;
    const last = M.marks.length ? M.marks[M.marks.length - 1] : -1;
    M.marks.push(Math.max(last + 0.02, M.player.time - 0.08));
    if (M.marks.length >= M.units.length) makerFinish(); else makerDraw();
  }
  function makerUndo() {
    if (!M.player || !M.marks.length) return;
    M.marks.pop();
    const from = M.marks.length ? M.marks[M.marks.length - 1] : 0;
    M.player.seek(Math.max(0, from - 2));
    makerDraw();
  }
  function makerRestart() {
    if (!M.player) return;
    M.marks = []; M.player.stop(); M.started = false; makerDraw();
  }
  function makerFinish() {
    M.player.pause();
    clearInterval(M.tick); M.tick = null;
    const out = M.lines.map((text) => ({ text, t: 0, words: M.mode === 'word' ? [] : null }));
    M.units.forEach((u, i) => { if (M.mode === 'word') out[u.li].words.push({ t: M.marks[i], text: u.text }); else out[u.li].t = M.marks[i]; });
    M.lrc = E.buildLrc(out, { title: $('mkTitle').value.trim(), artist: $('mkArtist').value.trim() });
    $('mkDoneMsg').textContent = 'All ' + M.lines.length + ' lines are timed. Save the song, then sing it to check. You can redo the timing later from the songbook.';
    makerStep(4);
  }
  async function makerSave(singNow) {
    const title = $('mkTitle').value.trim(), artist = $('mkArtist').value.trim();
    let song = M.song;
    try {
      if (song) { song.lrc = M.lrc; song.title = title || song.title; song.artist = artist; }
      else { song = await makeSong(M.file, M.kind, M.lrc); song.title = title || song.title; song.artist = artist; S.songs.push(song); }
    } catch (e) { toast(e.message || 'The song could not be saved.'); return; }
    sortSongs(); await save(song);
    closeDialog('dlgMake'); renderAll();
    if (singNow) startSong(song); else toast('Saved as number ' + song.num + '.');
  }
  $('mkTap').addEventListener('click', (e) => { e.currentTarget.blur(); makerTap(); });
  $('mkUndo').addEventListener('click', makerUndo);
  $('mkRedo').addEventListener('click', makerRestart);
  $('mkAgain').addEventListener('click', () => {
    if (M.timed || !M.player) {                                // drop the pasted times, keep the words, then tap
      $('mkText').value = M.lines.join('\n'); M.timed = false;
      $('mkTo3').click();
      return;
    }
    M.marks = []; M.player.stop(); M.started = false; makerStep(3); makerDraw(); clearInterval(M.tick); M.tick = setInterval(makerDraw, 250);
  });
  $('mkSave').addEventListener('click', () => makerSave(false));
  $('mkSaveSing').addEventListener('click', () => makerSave(true));
  $('mkCopy').addEventListener('click', () => {
    const fail = () => toast('Copying is not available here.');
    if (!navigator.clipboard || !navigator.clipboard.writeText) return fail();
    navigator.clipboard.writeText(M.lrc).then(() => toast('Copied. Paste it into a file named like the music, ending in .lrc.'), fail);
  });

  /* ---------- microphone: real score, level, echo, replays ---------- */
  const Scorer = {
    timer: null, f: null, ref: null, ri: 0,
    begin() {
      this.stop();
      const p = S.player;
      if (!p || p.kind === 'yt') return;
      this.ref = p.kind === 'midi' && p.hasGuide ? p.guideNotes() : null;
      if (this.ref && this.ref.length < 8) this.ref = null;
      this.f = { note: 0, sung: 0, hit: 0 }; this.ri = 0;
      this.timer = setInterval(() => this.sample(), 70);
    },
    stop() { clearInterval(this.timer); this.timer = null; $('pitchDot').hidden = true; },
    sample() {
      const p = S.player, dot = $('pitchDot');
      if (!p || p.state !== 'playing' || !Mic || !Mic.on || S.scoring || !this.f) { if (!dot.hidden) dot.hidden = true; return; }
      const t = p.time - 0.1;                 // sound takes a moment to reach the singer and come back
      let active = false, target = null;
      if (this.ref) {
        const R = this.ref;
        let i = this.ri;
        if (i > 0 && t < R[i - 1].t0) i = 0;
        while (i < R.length && R[i].t1 < t) i++;
        this.ri = i;
        if (i < R.length && R[i].t0 <= t) { active = true; target = R[i].n + S.key; }
      } else if (S.lines.length) {
        const lt = t - ((S.cur && S.cur.offset) || 0);
        for (let k = Math.max(0, S.li - 1); k <= Math.min(S.lines.length - 1, S.li + 1); k++) if (lt >= S.lines[k].t0 - 0.2 && lt <= S.lines[k].t1 + 0.3) { active = true; break; }
      }
      const r = Mic.read();
      const voiced = !!(r && r.hz > 0 && r.clarity >= 0.6);
      let hit = false;
      if (voiced) {
        if (target == null) hit = r.clarity >= 0.85;
        else { let d = (((69 + 12 * Math.log2(r.hz / 440) - target) % 12) + 12) % 12; if (d > 6) d -= 12; hit = Math.abs(d) <= 1.2; }   // any octave counts
      }
      const show = P.score === 'mic' && !!this.ref;
      if (dot.hidden === show) dot.hidden = !show;
      if (show) dot.classList.toggle('hit', active && hit);
      if (!active) return;
      this.f.note++;
      if (voiced) { this.f.sung++; if (hit) this.f.hit++; }
    },
    end() {
      this.stop();
      const f = this.f; this.f = null;
      if (!f || !Mic || !Mic.on || f.note < 25) return null;
      const cov = f.sung / f.note;
      if (cov < 0.06) return { heard: false };
      const acc = f.hit / Math.max(1, f.sung), pitch = !!this.ref;
      const raw = pitch ? 35 + 65 * (0.35 * Math.min(1, cov / 0.75) + 0.65 * acc) : 45 + 50 * (0.7 * Math.min(1, cov / 0.7) + 0.3 * acc);
      return { heard: true, score: Math.max(1, Math.min(100, Math.round(raw))), cov, acc, pitch };
    },
  };

  S.takes = [];
  function finishTake(song) {
    if (!Mic || !Mic.rec) return;
    const voiceOnly = !!(S.player && S.player.kind === 'yt');
    Mic.recStop().then((t) => {
      if (!t || t.seconds < 15 || !t.blob.size) return;
      S.takes.unshift({ id: uid(), songId: song.id, title: song.title, num: song.num, blob: t.blob, url: URL.createObjectURL(t.blob), seconds: t.seconds, voiceOnly, voice: t.voice || null, at: S.takeAt || 0 });
      for (const old of S.takes.splice(3)) URL.revokeObjectURL(old.url);
      renderTakes();
    });
  }
  function renderTakes() {
    $('btnTakes').hidden = !S.takes.length;
    $('btnTakes').textContent = 'Replays (' + S.takes.length + ')';
    const box = $('takeList');
    box.textContent = '';
    if (!S.takes.length) { box.appendChild(el('p', '', 'No replays yet. Turn on Keep replays in Settings and sing with the microphone on.')); return; }
    for (const t of S.takes) {
      const card = el('div', 'take');
      card.appendChild(el('b', '', t.num + ' · ' + t.title + '  (' + fmt(t.seconds) + ')' + (t.voiceOnly ? '  voice only' : '')));
      const a = document.createElement('audio'); a.controls = true; a.preload = 'metadata'; a.src = t.url;
      const row = el('div', 'row');
      const ext = /mp4/.test(t.blob.type) ? 'm4a' : /ogg/.test(t.blob.type) ? 'ogg' : 'webm';
      const dl = el('a', 'btn', 'Save to this device'); dl.href = t.url; dl.download = (t.num + ' ' + t.title).replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() + '.' + ext;
      dl.style.textDecoration = 'none';
      const del = el('button', 'btn ghost', 'Delete'); del.type = 'button';
      del.addEventListener('click', () => { a.pause(); URL.revokeObjectURL(t.url); S.takes = S.takes.filter((x) => x !== t); renderTakes(); });
      const song = S.songs.find((s) => s.id === t.songId);
      if (t.voice && song && song.kind !== 'link') {
        const duet = el('button', 'btn', song.duet ? 'Use this voice for the duet instead' : 'Sing a duet with this next time'); duet.type = 'button';
        duet.title = 'Keeps your voice from this replay. The next time ' + song.title + ' is sung, it sings along.';
        duet.addEventListener('click', async () => { song.duet = t.voice; song.duetAt = t.at || 0; await save(song); renderTakes(); toast('Saved. Next time you sing ' + song.title + ', this voice sings along. Set its level in the Mixer under Duet.'); });
        row.appendChild(duet);
      }
      row.append(dl, del); card.append(a, row); box.appendChild(card);
    }
  }
  $('btnTakes').addEventListener('click', () => { renderTakes(); openDialog('dlgTakes'); });

  /* ---------- microphones: two inputs, each with its own device, side, level, echo and mute ---------- */
  const Mic2 = window.Mic2;
  const MICS = [
    { n: 1, m: Mic, want: 'micWanted', dev: 'micDevice', lvl: 'micLevel', echo: 'micEcho', side: 'micSide', mute: 'micMute' },
    { n: 2, m: Mic2, want: 'mic2Wanted', dev: 'mic2Device', lvl: 'mic2Level', echo: 'mic2Echo', side: 'mic2Side', mute: 'mic2Mute' },
  ];
  let meterTimer = null;
  function micSetup(x) { const m = x.m; m.monitor = P.micMonitor; m.echo = P[x.echo]; m.level = P[x.lvl] / 100; m.deviceId = P[x.dev] || ''; m.side = P[x.side] || 'both'; m.muted = !!P[x.mute]; }
  async function micStart(x, quiet) {
    micSetup(x);
    try { await x.m.start(); }
    catch (e) { if (!quiet) $('micMsg').textContent = 'Mic ' + x.n + ': ' + e.message; renderMic(); throw e; }
    setPref(x.want, true); renderMic();
  }
  async function micRestart(x) { if (!x.m.on) return; micSetup(x); try { await x.m.restart(); } catch (e) { $('micMsg').textContent = 'Mic ' + x.n + ': ' + e.message; } renderMic(); }
  function micStop(x) { if (x.n === 1) finishTake(S.cur || { title: '', num: '' }); x.m.stop(); setPref(x.want, false); renderMic(); }
  const micOn = (quiet) => micStart(MICS[0], quiet);
  const micOff = () => micStop(MICS[0]);
  let micList = [];
  async function renderMic() {
    if (!MIC_OK || !WEB) { $('micBox').hidden = true; $('btnMic').hidden = true; if ($('setRecordRow')) $('setRecordRow').hidden = true; return; }
    $('btnMic').hidden = false; $('btnMic').setAttribute('aria-pressed', String(Mic.on));
    $('micMonBtn').setAttribute('aria-pressed', String(!!P.micMonitor));
    if (Mic.on || (Mic2 && Mic2.on)) micList = await Mic.devices();
    for (const x of MICS) drawMicCard(x);
    clearInterval(meterTimer); meterTimer = null;
    if (Mic.on || (Mic2 && Mic2.on)) meterTimer = setInterval(() => {
      if ($('dlgMix').hidden) return;
      for (const x of MICS) { const bar = document.querySelector('#mic' + x.n + ' .meter b'); if (bar) bar.style.width = x.m && x.m.on ? Math.min(100, Math.round(Math.sqrt(x.m.volume()) * 140)) + '%' : '0%'; }
    }, 80);
  }
  function drawMicCard(x) {
    const box = $('mic' + x.n), m = x.m;
    box.textContent = '';
    if (!m) { box.hidden = true; return; }
    const on = m.on;
    box.classList.toggle('offcard', !on);
    const head = el('div', 'mhead');
    head.appendChild(el('b', '', 'Mic ' + x.n));
    const onB = el('button', 'btn' + (on ? ' on' : ''), on ? 'On' : 'Off'); onB.type = 'button'; onB.setAttribute('aria-pressed', String(on));
    onB.title = on ? 'Turn mic ' + x.n + ' off' : 'Turn mic ' + x.n + ' on';
    onB.addEventListener('click', () => { if (m.on) micStop(x); else micStart(x, false).catch(() => {}); });
    const muteB = el('button', 'btn mute', 'Mute'); muteB.type = 'button'; muteB.setAttribute('aria-pressed', String(!!P[x.mute]));
    muteB.addEventListener('click', () => { setPref(x.mute, !P[x.mute]); m.muted = !!P[x.mute]; m.apply(); drawMicCard(x); });
    head.append(onB, muteB);
    if (x.n === 1) head.appendChild(el('span', 'dev', 'Scores and replays'));
    box.appendChild(head);
    const current = on && m.stream && m.stream.getAudioTracks()[0] ? m.stream.getAudioTracks()[0].getSettings().deviceId : '';
    const curDev = micList.find((d) => d.deviceId === current);
    box.appendChild(el('div', 'dev', on ? (curDev && curDev.label) || 'Default microphone' : 'Off'));
    const meter = el('div', 'meter'); meter.appendChild(el('b')); box.appendChild(meter);
    const pills = (opts, get, put) => { const row = el('div', 'pills'); for (const [val, text] of opts) { const b = el('button', '', text); b.type = 'button'; b.title = text; b.setAttribute('aria-pressed', String(get() === val)); b.addEventListener('click', () => put(val)); row.appendChild(b); } return row; };
    const devs = [['', 'Default']].concat(micList.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications').map((d, i) => [d.deviceId, d.label || 'Microphone ' + (i + 1)]));
    box.appendChild(pills(devs, () => P[x.dev] || '', (v) => { setPref(x.dev, v); micRestart(x); drawMicCard(x); }));
    box.appendChild(pills([['both', 'Both channels'], ['left', 'Left only'], ['right', 'Right only']], () => P[x.side] || 'both', (v) => { setPref(x.side, v); micRestart(x); drawMicCard(x); }));
    const lab = el('label', 'slide'); lab.append('Level ');
    const r = el('input'); r.type = 'range'; r.min = 0; r.max = 200; r.value = P[x.lvl]; r.setAttribute('aria-label', 'Mic ' + x.n + ' level');
    const o = el('output', '', P[x.lvl] + '%');
    r.addEventListener('input', () => { setPref(x.lvl, +r.value); o.textContent = r.value + '%'; m.level = r.value / 100; m.apply(); });
    lab.append(r, o); box.appendChild(lab);
    const echoRow = el('div', 'setrow'); echoRow.appendChild(el('span', 'cap', 'Effect'));
    const segBox = el('div', 'seg'); segBox.id = 'micEcho' + x.n; echoRow.appendChild(segBox); box.appendChild(echoRow);
    seg(segBox.id, [['off', 'Off'], ['light', 'Echo'], ['strong', 'Big echo'], ['studio', 'Studio'], ['hall', 'Hall'], ['stadium', 'Stadium']], () => P[x.echo], (v) => { setPref(x.echo, v); m.echo = v; m.apply(); });
  }
  if (MIC_OK) {
    $('btnMic').addEventListener('click', () => { if (Mic.on) micOff(); else micOn(false).catch((e) => toast(e.message)); });
    $('micMonBtn').addEventListener('click', async () => {
      setPref('micMonitor', !P.micMonitor);
      if (P.micMonitor) toast('Your voice is on the speakers. Use a hand-held or headset mic: a laptop mic will howl.');
      for (const x of MICS) await micRestart(x);
      renderMic();
    });
  }

  /* ---------- admin password for phone remotes ---------- */
  const Admin = {
    has() { return !!LS.get('remotePw', ''); },
    async hash(pw) {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('mjn-karaok-admin:' + String(pw)));
      return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
    },
    async set(pw) { if (pw) LS.set('remotePw', await this.hash(pw)); else LS.set('remotePw', ''); LS.set('remoteTokens', []); for (const c of Remote.conns) if (c.admin) { c.admin = false; try { c.send({ t: 'admin', ok: false, forget: true }); } catch (e) {} } },
    async check(c, m) {
      const say = (o) => { try { c.send(Object.assign({ t: 'admin' }, o)); } catch (e) {} };
      if (!this.has()) { say({ ok: false, text: 'No admin password is set on the screen yet. Set one under Phone remote on the screen.' }); return; }
      const tokens = LS.get('remoteTokens', []);
      if (m.token) { if (typeof m.token === 'string' && tokens.includes(m.token)) { c.admin = true; say({ ok: true }); } else say({ ok: false, forget: true }); return; }
      const now = Date.now();
      if ((c.pwWait || 0) > now) { say({ ok: false, text: 'Too many tries. Wait a minute, then try again.' }); return; }
      if (typeof m.pw === 'string' && m.pw.length <= 200 && (await this.hash(m.pw)) === LS.get('remotePw', '')) {
        c.admin = true; c.pwFails = 0;
        const tok = Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, '0')).join('');
        LS.set('remoteTokens', tokens.concat(tok).slice(-20));
        say({ ok: true, token: tok, text: 'Unlocked. The controls are on this phone now.' });
      } else {
        c.pwFails = (c.pwFails || 0) + 1;
        if (c.pwFails >= 5) { c.pwWait = now + 60000; c.pwFails = 0; }
        say({ ok: false, text: 'That password is not right.' });
      }
    },
  };
  function renderAdminPw() { $('remPwState').textContent = Admin.has() ? 'An admin password is set.' : 'No admin password yet: phones can only pick songs.'; $('remPwClear').hidden = !Admin.has(); }
  $('remPwSave').addEventListener('click', async () => {
    const pw = $('remPw').value;
    if (pw.length < 4) { toast('Use at least 4 characters.'); return; }
    await Admin.set(pw); $('remPw').value = ''; renderAdminPw(); toast('Admin password saved. Phones that were unlocked need it again.');
  });
  $('remPwClear').addEventListener('click', async () => { await Admin.set(''); renderAdminPw(); toast('Admin password removed. Phones can only pick songs now.'); });

  /* ---------- phone remote: phones connect straight to this screen and send it commands ---------- */
  /* ---------- the relay route: for remotes that cannot open a direct line to this screen ---------- */
  const RelayHost = {
    lines: [], clients: new Map(), lock: null, code: '', token: null, timer: null,
    async start(code) {
      this.stop();
      if (!window.EncoreRelay || !window.EncoreRelay.ok) return;
      const my = this.token = {}; this.code = code;
      let lk; try { lk = await window.EncoreRelay.lock(code); } catch (e) { return; }
      if (this.token !== my) return;
      this.lock = lk;
      for (const url of window.EncoreRelay.urls()) this.dial(url, my);       // listen on every service, so a remote can use whichever it reaches
      this.timer = setInterval(() => this.tick(), 10000);
    },
    dial(url, my) {
      if (this.token !== my) return;
      const line = new window.EncoreRelay.Line(url, {
        open: (l) => { if (this.token !== my || !this.lock) { l.close(); return; } l.sub(this.lock.topic + '/up'); },
        msg: (topic, bytes, l) => { this.hear(bytes, l, my); },
        close: (l) => { this.lines = this.lines.filter((x) => x !== l); if (this.token === my) setTimeout(() => this.dial(url, my), 15000); },
      });
      this.lines.push(line);
    },
    async hear(bytes, line, my) {
      if (this.token !== my || !this.lock) return;
      const env = await this.lock.open(bytes);
      if (this.token !== my || !env || typeof env.id !== 'string' || !/^[a-z0-9]{6,20}$/.test(env.id) || !env.m || typeof env.m !== 'object') return;
      let c = this.clients.get(env.id);
      if (!c) {
        if (this.clients.size >= 10) return;
        c = { id: env.id, open: true, lite: true, line, last: 0, beat: 0, close() {}, send: (obj) => { this.say(c, obj); } };
        this.clients.set(env.id, c); Remote.conns.add(c); renderRemote();
      }
      c.line = line; c.last = Date.now();
      const m = env.m;
      if (m.c === 'hi') { c.send({ t: 'hello', v: 1, build: BUILD, relay: true }); c.send(Remote.stateMsg()); c.beat = Date.now(); }
      else if (m.c === 'bye') this.drop(c);
      else if (m.c !== 'ping') { try { Remote.handle(c, m); } catch (e) {} }
    },
    async say(c, obj) {
      const lk = this.lock;
      if (!lk || !c.open) return;
      const bytes = await lk.seal(obj);
      if (this.lock === lk && c.line && c.line.ready) c.line.pub(lk.topic + '/dn/' + c.id, bytes);
    },
    drop(c) { c.open = false; this.clients.delete(c.id); Remote.conns.delete(c); renderRemote(); },
    tick() {                                                          // forget remotes that went quiet; tell the others we are still here
      const now = Date.now();
      for (const c of Array.from(this.clients.values())) {
        if (now - c.last > 75000) this.drop(c);
        else if (now - c.beat > 20000) { c.beat = now; c.send(Remote.stateMsg()); }
      }
    },
    stop() {
      this.token = null; this.code = ''; clearInterval(this.timer);
      for (const c of Array.from(this.clients.values())) this.drop(c);
      for (const l of this.lines.slice()) l.close();
      this.lines = []; this.lock = null;
    },
  };
  const Remote = {
    peer: null, conns: new Set(), status: 'off', code: LS.get('remoteCode', ''), lastState: '', lastSongs: '', timer: null, retry: null,
    newCode() {
      const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', rnd = new Uint32Array(8);
      crypto.getRandomValues(rnd);
      this.code = Array.from(rnd, (n) => abc[n % abc.length]).join('');
      LS.set('remoteCode', this.code);
    },
    pretty() { return this.code.slice(0, 4) + '-' + this.code.slice(4); },
    link() { return new URL('remote.html', location.href.split(/[?#]/)[0]).href + '#' + this.code; },
    start() {
      if (this.peer) return;
      if (!window.Peer) { this.status = 'missing'; renderRemote(); return; }
      if (!/^[A-Z2-9]{8}$/.test(this.code)) this.newCode();
      this.status = 'connecting'; renderRemote();
      if (RelayHost.code !== this.code) RelayHost.start(this.code);
      const peer = this.peer = new window.Peer('encore-kara-' + this.code.toLowerCase(), Object.assign({ debug: 0 }, window.ENCORE_PEER || {}));
      peer.on('open', () => { this.status = 'ready'; this.wasReady = true; this.takenTries = 0; renderRemote(); });
      peer.on('connection', (c) => this.accept(c));
      peer.on('disconnected', () => {
        if (this.peer !== peer || this.takenWait) return;         // a code that is taken is dealt with where that is found out
        this.status = this.conns.size ? 'ready' : 'connecting'; renderRemote();
        clearTimeout(this.retry); this.retry = setTimeout(() => {
          if (this.peer !== peer) return;
          if (peer.destroyed) { this.stop(true); this.start(); }
          else if (peer.disconnected) { try { peer.reconnect(); } catch (e) {} }
        }, 3000);
      });
      peer.on('error', (e) => {
        if (this.peer !== peer) return;
        const type = e && e.type;
        if (type === 'peer-unavailable') return;                 // a phone's own problem, not ours
        // Phones talk to this screen directly. Losing the connection service only stops new phones from joining,
        // so phones already linked are left alone while the screen signs in again.
        if (type === 'unavailable-id' && !this.conns.size && !this.wasReady) {
          // Another window of this app (a second tab, or the installed app beside the browser) is already using the
          // code, or the service has not let go of our last visit yet. Try once more, then take a code of our own.
          this.takenTries = (this.takenTries || 0) + 1;
          this.status = 'connecting'; renderRemote();
          clearTimeout(this.retry); this.takenWait = true;
          this.retry = setTimeout(() => {
            this.takenWait = false;
            if (this.peer !== peer) return;
            const tries = this.takenTries;
            this.stop(true);
            if (tries >= 2) this.newCode();
            this.start(); this.takenTries = tries; renderRemote();
          }, 3000);
          return;
        }
        this.status = this.conns.size ? 'ready' : 'offline'; renderRemote();
        clearTimeout(this.retry);
        this.retry = setTimeout(() => {
          if (this.peer !== peer) return;
          if (!peer.destroyed) { if (peer.disconnected) { try { peer.reconnect(); } catch (err) {} } return; }
          this.stop(true); this.start();                         // the service gave up on us for good: start over (linked phones are gone by now anyway)
        }, type === 'unavailable-id' ? 15000 : 5000);
      });
      clearInterval(this.timer); this.timer = setInterval(() => this.push(), 700);
      clearInterval(this.watch); this.watch = setInterval(() => this.check(), 20000);
    },
    check() {                                                       // a screen left on for hours must stay findable
      const peer = this.peer;
      if (!peer || P.remote !== true) return;
      if (peer.destroyed) { this.stop(true); this.start(); return; }
      if (peer.disconnected) { try { peer.reconnect(); } catch (e) {} }
    },
    stop(keepStatus) {
      clearInterval(this.timer); clearInterval(this.watch); clearTimeout(this.retry);
      const p = this.peer; this.peer = null; this.wasReady = false; this.takenWait = false;
      for (const c of Array.from(this.conns)) { if (c.lite && keepStatus) continue; try { c.close(); } catch (e) {} this.conns.delete(c); }   // remotes on the relay stay while the direct side restarts
      if (!keepStatus) RelayHost.stop();
      if (p) { try { p.destroy(); } catch (e) {} }
      if (!keepStatus) this.status = 'off';
    },
    accept(c) {
      if (this.conns.size >= 10) { try { c.close(); } catch (e) {} return; }
      const gone = () => { this.conns.delete(c); renderRemote(); };
      c.on('open', () => {
        this.conns.add(c);
        try { c.send({ t: 'hello', v: 1, build: BUILD }); this.sendSongs(c, this.songsMsg()); c.send(this.stateMsg()); } catch (e) {}
        renderRemote();
      });
      c.on('data', (m) => { try { this.handle(c, m); } catch (e) {} });
      c.on('close', gone); c.on('error', () => { if (!c.open) gone(); });
    },
    songsMsg() { Book.fresh(); const pop = new Map(Book.popular.map((x, i) => [x, i + 1])); return { t: 'songs', songs: S.songs.map((x) => [x.id, x.num, x.title.slice(0, 100), (x.artist || '').slice(0, 60), x.kind, Book.cat.get(x) || 'o', pop.get(x) || 0]) }; },
    sendSongs(c, msg) {                                           // a long songbook goes in pieces: one message has to stay small
      const enc = new TextEncoder();                                // the connection refuses a message over about 16 KB
      let part = [], size = 0, first = true;
      const flush = (last) => { c.send({ t: 'songs', first, last, songs: part }); first = false; part = []; size = 0; };
      for (const row of msg.songs) {
        const n = enc.encode(JSON.stringify(row)).length + 1;
        if (size + n > 11000 && part.length) flush(false);
        part.push(row); size += n;
      }
      flush(true);
    },
    stateMsg() {
      const p = S.player;
      return { t: 'state', cur: S.cur ? { num: S.cur.num, title: S.cur.title.slice(0, 100), artist: (S.cur.artist || '').slice(0, 60), by: S.curBy || '' } : null, playing: !!(p && p.state === 'playing'),
        key: S.key, tempo: S.tempo, volume: S.volume, canKey: !!(p && p.canKey), full: !!S.full, vocal: vocalKind(), vocalOn: vocalOn(), ly: (S.cur && S.cur.offset) || 0, hasLy: !!S.lines.length, qn: S.queue.length, queue: S.queue.slice(0, 60).map((q) => [q.qid, q.song.num, q.song.title.slice(0, 100), q.by || '']) };
    },
    push() {
      if (!this.conns.size) return;
      const now = Date.now();
      if (S.songs.length !== this.bookN || now - (this.bookAt || 0) > 6000) {      // a long songbook is checked for changes every few seconds, not on every beat
        let h = S.songs.length;
        for (const x of S.songs) h = (Math.imul(h, 31) + x.title.length + x.title.charCodeAt(0) + (x.artist || '').length + (+x.num || 0)) | 0;
        this.bookN = S.songs.length; this.bookAt = now; this.bookSig = S.songs.length + ':' + h;
      }
      const a = this.bookSig, state = this.stateMsg(), b = JSON.stringify(state);
      const songs = a !== this.lastSongs ? this.songsMsg() : null;
      for (const c of this.conns) {
        if (!c.open) continue;
        try { if (songs && !c.lite) this.sendSongs(c, songs); if (b !== this.lastState) { c.send(state); c.beat = Date.now(); } } catch (e) {}
      }
      this.lastSongs = a; this.lastState = b;
    },
    async handle(c, m) {
      if (!m || typeof m !== 'object') return;
      const song = () => S.songs.find((x) => x.id === m.id);
      const reply = (text, ok) => { try { c.send({ t: 'note', text, ok: !!ok }); } catch (e) {} };
      // guests may find, reserve and add YouTube songs; everything else needs the admin password set on this screen
      if (m.c === 'admin') { await Admin.check(c, m); return; }
      if (m.c === 'lock') { c.admin = false; return; }
      if (!['reserve', 'ytfind', 'yt', 'find', 'nick'].includes(m.c) && !c.admin) { reply(Admin.has() ? 'That needs the admin password. Tap Admin at the bottom.' : 'The controls are turned off for phones.', false); return; }
      switch (m.c) {
        case 'nick': c.nick = nick(m.by); break;
        case 'reserve': { const x = song(); if (x) { reserve(x, m.by || c.nick); reply('Reserved ' + x.num + ' · ' + x.title, true); } break; }
        case 'toggle': togglePlay(); break;
        case 'next': nextPressed(); break;
        case 'restart': restart(); break;
        case 'stop': if (S.cur) toIdle(); break;
        case 'key': nudgeKey(m.d > 0 ? 1 : -1); break;
        case 'tempo': nudgeTempo(m.d > 0 ? 5 : -5); break;
        case 'volume': { const v = Math.max(0, Math.min(100, Math.round(+m.v || 0))); S.volume = v; LS.set('volume', v); $('volume').value = v; if (S.player) S.player.setVolume(v / 100); break; }
        case 'remove': S.queue = S.queue.filter((q) => q.qid !== m.qid); renderAll(); break;
        case 'top': { const i = S.queue.findIndex((q) => q.qid === m.qid); if (i > 0) { S.queue.unshift(S.queue.splice(i, 1)[0]); renderAll(); } break; }
        case 'yt': { const r = await addYouTube(m.url, m.title, m.artist); if (r.error && !r.song) reply(r.error, false); else { reserve(r.song, m.by || c.nick); reply('Added and reserved: ' + r.song.num + ' · ' + r.song.title, true); } break; }
        case 'msg': showGuestMsg(m.text); break;
        case 'full': setFull(m.on == null ? !S.full : !!m.on); break;
        case 'vocal': toggleVocal(); break;
        case 'lyrics': nudgeLyrics(m.d > 0 ? 0.1 : -0.1); break;
        case 'find': {                                                // a remote on the relay searches here instead of holding the whole songbook
          const q = String(m.q || '').trim().slice(0, 60), out = [], cat = CATS[m.cat];
          Book.fresh();
          const base = m.cat === 'popular' ? (q ? Book.byTitle : Book.popular) : cat ? Book.inCat(Book.byTitle, cat) : Book.byTitle;
          for (const x of (q ? Book.find(base, q) : base)) {
            out.push([x.id, x.num, x.title.slice(0, 80), (x.artist || '').slice(0, 40), x.kind]);
            if (out.length >= 50) break;
          }
          try { c.send({ t: 'found', q: String(m.q || ''), cat: String(m.cat || ''), n: cat ? Book.inCat(Book.byTitle, cat).length : S.songs.length, songs: out }); } catch (e) {}
          return;
        }
        case 'ytfind': {                                              // the phone asks; the screen searches with its own key
          if (Date.now() - (c.ytAt || 0) < 1500) { reply('One search at a time. Try again in a moment.', false); break; }
          c.ytAt = Date.now();
          const r = await YT.search(m.q);
          if (r.error) reply(r.error, false); else { try { c.send({ t: 'yt', q: r.q, items: r.items.map((v) => [v.id, v.title, v.by, S.songs.some((x) => x.yt === v.id) ? 1 : 0]) }); } catch (e) {} }
          break;
        }
        case 'drive': {                                               // the phone hands over its Drive folder, so nobody types a key on a TV
          const link = String(m.link || '').trim().slice(0, 300), key = String(m.key || '').trim();
          if (!Drive.parse(link) || !/^[\w-]{20,200}$/.test(key)) { reply('That Drive setup does not look right. Set up Google Drive on this phone first.', false); break; }
          if (Drive.cfg.link === link && Drive.cfg.key === key) { reply('The screen already uses this Drive folder.', true); break; }
          if (askBusy) { reply('The screen is already answering a request.', false); break; }
          const ok = await askOnScreen(Drive.on() ? 'A phone using the remote wants to switch this screen to its own Google Drive song folder.' : 'A phone using the remote wants to connect this screen to its Google Drive song folder.');
          if (!ok) { reply('The screen said no.', false); break; }
          Drive.cfg = Object.assign({}, Drive.cfg, { link, key }); LS.set('drive', Drive.cfg); LS.set('driveBgOff', '');
          try { const r = await Drive.sync(false); renderDrive(); reply(r ? 'Connected. ' + r.total.toLocaleString() + (r.total === 1 ? ' song' : ' songs') + ' in the folder.' : 'Connected. The screen is still reading the folder.', true); }
          catch (e) { renderDrive(e.message, true); reply(e.message, false); }
          break;
        }
      }
      this.push();
    },
  };
  let askBusy = false;
  function askOnScreen(text) {                                       // someone at the screen has to say yes
    return new Promise((res) => {
      askBusy = true;
      $('askText').textContent = text;
      const done = (ok) => { clearTimeout(timer); askBusy = false; $('askYes').onclick = $('askNo').onclick = null; if (!$('dlgAsk').hidden) closeDialog('dlgAsk'); res(ok); };
      const timer = setTimeout(() => done(false), 60000);
      $('askYes').onclick = () => done(true); $('askNo').onclick = () => done(false);
      openDialog('dlgAsk');
    });
  }
  let guestTimer = null;
  function showGuestMsg(text) {
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    if (!text) return;
    const box = $('guestMsg');
    box.textContent = text; box.hidden = false;
    clearTimeout(guestTimer); guestTimer = setTimeout(() => { box.hidden = true; }, 8000);
  }
  function drawQr(canvas, text) {
    const g = canvas.getContext('2d'), size = canvas.width;
    g.fillStyle = '#fff'; g.fillRect(0, 0, size, size);
    if (!window.qrcode) return;
    const q = window.qrcode(0, 'M'); q.addData(text); q.make();
    const n = q.getModuleCount(), cell = Math.floor(size / (n + 8)), off = Math.floor((size - cell * n) / 2);
    g.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) g.fillRect(off + c * cell, off + r * cell, cell, cell);
  }
  function renderCornerQr() {
    const box = $('qrCorner'), show = WEB && P.remote === true && P.qrCorner !== false && !!Remote.code && Remote.status !== 'off' && Remote.status !== 'missing';
    box.hidden = !show;
    if (!show) return;
    if (box.dataset.code !== Remote.code) { box.dataset.code = Remote.code; drawQr($('qrMini'), Remote.link()); $('qrMiniCode').textContent = Remote.pretty(); }
    box.classList.toggle('wait', Remote.status !== 'ready');
  }
  function renderRemote() {
    if (!WEB) return;
    renderCornerQr(); renderAdminPw();
    $('btnRemote').hidden = false;
    const on = P.remote === true, n = Remote.conns.size;
    $('btnRemote').textContent = on && n ? 'Phone remote (' + n + ')' : 'Phone remote';
    if ($('dlgRemote').hidden) return;
    seg('remOn', [[true, 'On'], [false, 'Off']], () => P.remote === true, (v) => { setPref('remote', v); if (v) Remote.start(); else Remote.stop(); renderRemote(); });
    $('remBox').hidden = !on;
    $('remStatus').textContent = !on ? '' : Remote.status === 'ready' ? (n ? n + (n === 1 ? ' phone connected' : ' phones connected') : 'Ready. Waiting for a phone.')
      : Remote.status === 'connecting' ? 'Connecting…'
      : Remote.status === 'taken' ? 'This code is in use by another screen. Make a new code.'
      : Remote.status === 'missing' ? 'The remote could not load. Reload the app.'
      : Remote.status === 'offline' ? 'No internet connection. Trying again…' : '';
    if (on) {
      $('remCode').textContent = Remote.pretty();
      $('remLink').textContent = Remote.link().replace(/^https?:\/\//, '').replace(/#.*$/, '');
      drawQr($('remQr'), Remote.link());
    }
  }
  /* The other way round: this device becomes the remote for another screen. */
  $('remJoinBox').hidden = TV;
  $('remJoinShow').addEventListener('click', () => { $('remJoinShow').hidden = true; $('remJoinRow').hidden = false; $('remJoin').focus(); });
  const joinClean = (v) => String(v || '').toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 8);
  $('remJoin').addEventListener('input', (e) => { const c = joinClean(e.target.value); e.target.value = c.length > 4 ? c.slice(0, 4) + '-' + c.slice(4) : c; $('remJoinErr').hidden = true; });
  const joinGo = () => {
    const c = joinClean($('remJoin').value), err = $('remJoinErr');
    const say = (m) => { err.textContent = m; err.hidden = false; };
    if (c.length !== 8) return say('Type the eight letters and numbers shown on the other screen.');
    if (P.remote === true && c === Remote.code) return say('That is the code of this screen. Type the code shown on the screen you want to control.');
    location.href = new URL('remote.html', location.href.split(/[?#]/)[0]).href + '#' + c;
  };
  $('remJoinGo').addEventListener('click', joinGo);
  $('remJoin').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); joinGo(); } });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') Remote.check(); });
  window.addEventListener('online', () => Remote.check());
  $('btnRemote').addEventListener('click', () => {
    if (P.remote == null) { setPref('remote', true); Remote.start(); }       // the first visit turns it on
    openDialog('dlgRemote'); renderRemote();
  });
  $('remNew').addEventListener('click', () => { Remote.stop(); Remote.newCode(); Remote.start(); renderRemote(); });   // stop() also leaves the relay, start() joins it under the new code

  /* ---------- songbook filters and playlists ---------- */
  $('chips').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'sortBtn') { S.sort = S.sort === 'num' ? 'title' : S.sort === 'title' ? 'artist' : 'num'; LS.set('sort', S.sort); if (S.sort === 'num') S.letter = ''; }
    else { S.filter = b.dataset.f; S.artist = ''; if (S.filter === 'popular') S.pickedPopular = true; }
    renderBook();
  });
  function openName(song) {
    S.nameFor = song || null;
    $('plName').value = ''; $('plErr').hidden = true;
    openDialog('dlgName'); $('plName').focus();
  }
  $('plPick').addEventListener('change', (e) => {
    if (e.target.value === '__new') { openName(null); renderFilters(); return; }
    if (e.target.value) S.pl = e.target.value;
    renderBook();
  });
  function createPlaylist() {
    const name = $('plName').value.trim(), err = $('plErr');
    const bad = (m) => { err.textContent = m; err.hidden = false; };
    if (!name) return bad('Give the playlist a name.');
    if (S.playlists.some((x) => x.name.toLowerCase() === name.toLowerCase())) return bad('You already have a playlist with that name.');
    const pl = { id: uid(), name, songIds: S.nameFor ? [S.nameFor.id] : [] };
    S.playlists.push(pl); S.pl = pl.id; savePlaylists();
    closeDialog('dlgName'); renderBook();
    toast(S.nameFor ? 'Made ' + name + ' and added the song.' : 'Made ' + name + '.');
  }
  $('plSave').addEventListener('click', createPlaylist);
  $('plName').addEventListener('keydown', (e) => { if (e.key === 'Enter') createPlaylist(); });
  $('plAll').addEventListener('click', () => {
    const pl = curPlaylist(); if (!pl) return;
    const songs = pl.songIds.map((id) => S.songs.find((s) => s.id === id)).filter(Boolean);
    for (const s of songs) S.queue.push({ qid: ++S.qid, song: s });
    if (!S.cur) playNext(); else renderAll();
    toast('Reserved ' + songs.length + (songs.length === 1 ? ' song.' : ' songs.'));
  });
  $('plDel').addEventListener('click', (e) => {
    const pl = curPlaylist(); if (!pl) return;
    if (!e.currentTarget.dataset.sure) { e.currentTarget.dataset.sure = '1'; e.currentTarget.textContent = 'Press again'; return; }
    S.playlists = S.playlists.filter((x) => x !== pl); S.pl = null; savePlaylists(); renderBook();
  });

  /* ---------- mixer: the band, echo and each instrument ---------- */
  function seg(id, opts, get, set) {
    const box = $(id);
    box.textContent = '';
    for (const [val, text] of opts) {
      const b = el('button', '', text);
      b.type = 'button'; b.setAttribute('aria-pressed', String(get() === val));
      b.addEventListener('click', () => { set(val); seg(id, opts, get, set); });
      box.appendChild(b);
    }
  }
  function renderChannels() {
    const box = $('chList');
    box.textContent = '';
    const p = S.player && S.player.kind === 'midi' ? S.player : null;
    $('chAll').hidden = !p || !p.channels.length;
    if (!p || !p.channels.length) { box.appendChild(el('p', 'empty', 'Play a MIDI or KAR song to see and adjust each of its instruments.')); return; }
    for (const c of p.channels) {
      const f = vfader({ top: c.ch + 1, label: 'Channel ' + (c.ch + 1) + ', ' + c.name, name: c.name, value: Math.round(p.chLevel[c.ch] * 100), min: 0, max: 150, step: 5, def: 100, fmt: pct, onInput: (v) => p.setChannel(c.ch, { level: v / 100 }), small: true });
      const ms = el('div', 'ms');
      const tog = (cls, text, title, key, arr) => {
        const b = el('button', 'tog' + cls, text);
        b.type = 'button'; b.title = title; b.setAttribute('aria-label', title + ' ' + c.name); b.setAttribute('aria-pressed', String(arr[c.ch]));
        b.addEventListener('click', () => { p.setChannel(c.ch, { [key]: !arr[c.ch] }); renderChannels(); });
        return b;
      };
      ms.append(tog('', 'M', 'Mute', 'mute', p.chMute), tog(' solo', 'S', 'Solo: hear only this', 'solo', p.chSolo));
      f.insertBefore(ms, f.querySelector('.vname'));
      box.appendChild(f);
    }
  }
  $('chAll').addEventListener('click', () => {
    const p = S.player && S.player.kind === 'midi' ? S.player : null;
    if (p) for (const c of p.channels) p.setChannel(c.ch, { level: 1, mute: false, solo: false });
    renderChannels();
  });
  function renderMixer() {
    renderSongFaders();
    seg('echoSeg', [['off', 'Off'], ['light', 'Light'], ['normal', 'Normal'], ['strong', 'Strong']], () => P.echo, (v) => { setPref('echo', v); applyControls(); });
    renderChannels();
  }

  /* ---------- settings: lyric looks, singing, screen ---------- */
  const FONTS = [['rounded', 'Rounded', '"Baloo 2"', ''], ['plain', 'Plain', '"Figtree"', ''], ['easy', 'Easy to read', '"Atkinson Hyperlegible"', 'Atkinson+Hyperlegible:wght@700'],
    ['narrow', 'Narrow', '"Barlow Condensed"', 'Barlow+Condensed:wght@700'], ['heavy', 'Heavy', '"Rubik"', 'Rubik:wght@800'], ['slab', 'Slab', '"Bitter"', 'Bitter:wght@800'],
    ['comic', 'Comic', '"Comic Neue"', 'Comic+Neue:wght@700'], ['brush', 'Brush', '"Caveat Brush"', 'Caveat+Brush']];
  const COLOURS = [['gold', 'Gold', '#f4efe4', '#ffb82e'], ['sky', 'Sky', '#f4efe4', '#4cc9ff'], ['lime', 'Lime', '#f4efe4', '#9be564'], ['rose', 'Rose', '#f4efe4', '#ff7aa2'], ['classic', 'Yellow to red', '#fff3a3', '#ff5a4d']];
  const SKINS = [['teal', 'Teal'], ['blue', 'Blue'], ['plum', 'Plum'], ['rose', 'Rose'], ['charcoal', 'Charcoal']];
  const loadedFonts = new Set();
  function applyPrefs() {
    const root = document.documentElement;
    const f = FONTS.find((x) => x[0] === P.font) || FONTS[0];
    if (f[3] && !loadedFonts.has(f[0])) {
      loadedFonts.add(f[0]);
      const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'https://fonts.googleapis.com/css2?family=' + f[3] + '&display=swap';
      document.head.appendChild(link);
    }
    root.style.setProperty('--lyric', f[2] + ',"Figtree","Segoe UI",sans-serif');
    root.style.setProperty('--ls', String(P.size / 100));
    const c = COLOURS.find((x) => x[0] === P.colour) || COLOURS[0];
    root.style.setProperty('--ly-base', c[2]); root.style.setProperty('--ly-fill', c[3]);
    root.style.setProperty('--ly-edge', c[0] === 'gold' ? '#3a1d00' : '#04090d');
    if (P.skin && P.skin !== 'teal') root.dataset.skin = P.skin; else delete root.dataset.skin;
    stage.dataset.lypos = ['top', 'middle', 'bottom'].includes(P.lyPos) ? P.lyPos : 'middle';
    $('sizeOut').textContent = P.size + '%';
    $('pvLine').querySelector('.fill').style.clipPath = 'inset(-30% 52% -30% -5%)';
    $('bgBox').hidden = P.bg !== 'mine';
    redrawSlots();
    if (document.fonts && document.fonts.load) document.fonts.load('800 40px ' + f[2]).then(redrawSlots).catch(() => {});
    BG.apply();
  }
  const pick = (key) => [() => P[key], (v) => { setPref(key, v); applyPrefs(); }];
  function renderSettings() {
    seg('setFont', FONTS.map((x) => [x[0], x[1]]), ...pick('font'));
    seg('setColour', COLOURS.map((x) => [x[0], x[1]]), ...pick('colour'));
    seg('setPos', [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']], ...pick('lyPos'));
    seg('setScore', MIC_OK && WEB ? [['fun', 'For fun'], ['mic', 'Microphone'], ['off', 'Off']] : [['fun', 'For fun'], ['off', 'Off']], () => P.score, (v) => { setPref('score', v); renderSettings(); });
    $('setScoreNote').textContent = P.score === 'mic' ? 'Listens to your singing. On MIDI and KAR songs it checks your pitch against the melody. Turn the microphone on in the Mixer.'
      : P.score === 'fun' ? 'A score for fun. It does not listen to your singing.' : '';
    if ($('setRecord')) seg('setRecord', [[true, 'On'], [false, 'Off']], ...pick('record'));
    seg('setCheer', [[true, 'On'], [false, 'Off']], ...pick('cheer'));
    seg('setSay', [[true, 'On'], [false, 'Off']], ...pick('sayNum'));
    seg('setAutoFull', [[true, 'On'], [false, 'Off']], ...pick('autoFull'));
    seg('setSuggest', [[true, 'On'], [false, 'Off']], () => P.suggest !== false, (v) => { setPref('suggest', v); Suggest.tick(); });
    seg('setQrCorner', [[true, 'On'], [false, 'Off']], () => P.qrCorner !== false, (v) => { setPref('qrCorner', v); renderCornerQr(); });
    seg('setCount', [['dots', 'Dots'], ['numbers', '3 2 1'], ['off', 'Off']], ...pick('count'));
    seg('setSkin', SKINS, ...pick('skin'));
    seg('setBg', [['lights', 'Stage lights'], ['mine', 'My pictures and videos']], ...pick('bg'));
    seg('setBgEvery', [[5, 'Every 5 s'], [10, 'Every 10 s'], [20, 'Every 20 s'], [0, 'Once a song']], ...pick('bgEvery'));
    BG.renderList();
  }
  $('btnSettings').addEventListener('click', () => { renderSettings(); openDialog('dlgSet'); });
  $('sizeUp').addEventListener('click', () => { setPref('size', Math.min(150, P.size + 10)); applyPrefs(); });
  $('sizeDown').addEventListener('click', () => { setPref('size', Math.max(70, P.size - 10)); applyPrefs(); });

  /* ---------- your own pictures and videos behind the lyrics ---------- */
  /* A photo straight from a phone or camera is far bigger than any screen. Showing it full size behind the lyrics
     makes every change of picture stutter, so a picture is scaled to screen size once, when it is added. */
  async function fitPicture(blob) {
    if (!blob || /gif|svg/i.test(blob.type) || !window.createImageBitmap) return null;
    let bmp;
    try { bmp = await createImageBitmap(blob); } catch (e) { return null; }
    try {
      const draw = (max, q, asUrl) => {
        const k = Math.min(1, max / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
        const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
        return asUrl ? c.toDataURL('image/jpeg', q) : new Promise((res) => c.toBlob(res, 'image/jpeg', q));
      };
      const small = await draw(1920, 0.85), thumb = draw(220, 0.7, true);
      if (!small) return null;
      return { blob: small.size < blob.size || bmp.width > 1920 || bmp.height > 1920 ? small : blob, thumb };
    } finally { if (bmp.close) bmp.close(); }
  }
  const BG = {
    items: [], urls: new Map(), i: -1, timer: null, flip: false,
    url(item) {
      if (item.usb) return Usb.bgvUrl();
      if (!item.blob) return Drive.mediaUrl(item.cloud);            // not copied to this device yet: play it straight from Google Drive
      if (!this.urls.has(item.id)) this.urls.set(item.id, URL.createObjectURL(item.blob)); return this.urls.get(item.id);
    },
    // The Drive video, when there is one, plays alone; if Drive will not send it (its daily download limit for one
    // file), the pictures and videos added here play instead until the app is opened again.
    live() {
      if (Usb.bgvUrl()) return [this.usbItem || (this.usbItem = { id: 'usb-bgv', name: 'bgv.mp4', kind: 'video', usb: true })];   // bgv.mp4 on the song drive comes first
      const d = this.items.find((x) => x.cloud), own = this.items.filter((x) => !x.cloud);
      if (d && (this.driveFailed !== d.id || d.blob)) return [d];
      return own.length ? own : d ? [d] : [];
    },
    async load() {
      this.items = (await store.all('bgs')).filter((x) => x && (x.blob || x.cloud)); this.apply();
      setTimeout(() => this.tidy(), 4000);
    },
    async tidy() {                                                  // pictures added before they were scaled: scale them now, one at a time
      for (const item of this.items.slice()) {
        if (item.kind !== 'image' || item.fit || !item.blob) continue;
        const r = await fitPicture(item.blob);
        if (!this.items.includes(item)) continue;
        item.fit = true;
        if (r) {
          item.blob = r.blob; item.thumb = r.thumb;
          if (this.urls.has(item.id)) { const old = this.urls.get(item.id); this.urls.delete(item.id); setTimeout(() => URL.revokeObjectURL(old), 30000); }
        }
        await store.putTo('bgs', item);
        await new Promise((res) => setTimeout(res, 300));
      }
      if (!$('dlgSet').hidden) this.renderList();
    },
    async fromDrive(f) {                                          // bgv.mp4 in the Drive folder: on for every song, on every device
      if (LS.get('driveBgOff', '') === f.id || this.fetching) return;
      let rec = this.items.find((x) => x.cloud);
      const fresh = !rec || rec.cloud !== f.id || rec.size !== f.size;
      if (fresh) {
        if (rec && this.urls.has(rec.id)) { URL.revokeObjectURL(this.urls.get(rec.id)); this.urls.delete(rec.id); }
        this.items = this.items.filter((x) => !x.cloud);
        rec = { id: 'drive-bgv', name: f.name, kind: 'video', cloud: f.id, rk: f.rk || '', size: f.size, blob: null };
        this.items.unshift(rec); await store.putTo('bgs', rec);
        this.i = -1; setPref('bg', 'mine'); applyPrefs(); this.renderList();
      }
      if (rec.blob || f.size > 600e6) return;                     // a very long video keeps playing from Drive
      this.fetching = true;
      try {                                                       // keep a copy here so it plays without the internet
        const got = await Drive.blob(f.id, f.rk, null, f.size);
        if (got.size && this.items.includes(rec)) { rec.blob = new Blob([got], { type: /\.webm$/i.test(f.name) ? 'video/webm' : 'video/mp4' }); await store.putTo('bgs', rec); }
      } catch (e) {} finally { this.fetching = false; }
    },
    apply() {
      const list = this.live(), on = P.bg === 'mine' && list.length > 0;
      stage.classList.toggle('hasbg', on);
      clearInterval(this.timer); this.timer = null;
      const v = $('bgV');
      if (/^usb-bgv:/.test(v.dataset.item || '') && v.dataset.item !== 'usb-bgv:' + Usb.bgvUrl()) { v.pause(); v.removeAttribute('src'); v.load(); v.dataset.item = ''; this.i = -1; }   // the song drive left, or came back somewhere else
      if (!on) { v.pause(); return; }
      if (this.i < 0 || this.i >= list.length) this.next();
      else if (list[this.i].kind === 'video' && $('bgV').paused) $('bgV').play().catch(() => {});
      if (P.bgEvery > 0 && list.length > 1) this.timer = setInterval(() => this.next(), P.bgEvery * 1000);
    },
    next() {
      const list = this.live();
      if (P.bg !== 'mine' || !list.length) return;
      if (stage.dataset.mode === 'video' || stage.dataset.mode === 'yt') return;   // hidden behind the song's own video: nothing to change
      this.i = (this.i + 1) % list.length;
      const item = list[this.i], a = $('bgA'), b = $('bgB'), v = $('bgV');
      const show = (node) => { for (const x of [a, b, v]) x.classList.toggle('on', x === node); if (node !== v) v.pause(); };
      if (item.kind === 'video') {
        const tag = item.id + ':' + (item.usb ? Usb.bgvUrl() : item.blob ? 'here' : 'drive');
        if (v.dataset.item !== tag || v.error) { v.dataset.item = tag; v.src = this.url(item); }   // one video keeps running; it does not start over at every song
        v.play().catch(() => {}); show(v); return;
      }
      const img = this.flip ? a : b; this.flip = !this.flip;
      img.onload = null;
      const src = this.url(item); img.src = src;
      const ready = () => { if (img.src === src || img.getAttribute('src') === src) show(img); };
      if (img.decode) img.decode().then(ready, ready); else img.onload = ready;   // unpack the picture first, so the fade does not stutter
    },
    async add(files) {
      let n = 0, failed = 0;
      for (const f of Array.from(files || [])) {
        const kind = /^video\//.test(f.type) ? 'video' : /^image\//.test(f.type) ? 'image' : null;
        if (!kind) { failed++; continue; }
        const rec = { id: uid(), name: f.name, kind, blob: f };
        if (kind === 'image') { const r = await fitPicture(f); rec.fit = true; if (r) { rec.blob = r.blob; rec.thumb = r.thumb; } }
        if (await store.putTo('bgs', rec)) { this.items.push(rec); n++; } else failed++;
      }
      $('bgMsg').textContent = (n ? 'Added ' + n + '. ' : '') + (failed ? failed + ' could not be added (pictures and MP4 or WebM videos only).' : '');
      this.renderList(); this.apply();
    },
    async remove(item) {
      this.items = this.items.filter((x) => x !== item);
      if (item.cloud) LS.set('driveBgOff', item.cloud);               // do not fetch it again at the next check
      await store.del(item.id, 'bgs');
      if (this.urls.has(item.id)) { URL.revokeObjectURL(this.urls.get(item.id)); this.urls.delete(item.id); }
      this.i = -1; this.renderList(); this.apply();
    },
    renderList() {
      const box = $('bgList');
      box.textContent = '';
      if (!this.items.length) { box.appendChild(el('span', '', 'No pictures yet.')); return; }
      if (this.items.some((x) => x.cloud)) $('bgMsg').textContent = 'Using bgv from your Google Drive folder for every song. Remove it here to use your own pictures instead.';
      for (const item of this.items) {
        const t = el('div', 'thumb');
        const m = document.createElement(item.kind === 'video' ? 'video' : 'img');
        if (item.kind === 'video') { m.muted = true; m.preload = 'metadata'; m.src = this.url(item); } else { m.alt = item.name; m.loading = 'lazy'; m.decoding = 'async'; m.src = item.thumb || this.url(item); }
        const x = el('button', '', '×'); x.type = 'button'; x.title = 'Remove ' + item.name; x.setAttribute('aria-label', x.title);
        x.addEventListener('click', () => this.remove(item));
        t.append(m, x); box.appendChild(t);
      }
    },
  };
  $('bgV').addEventListener('error', () => {
    const v = $('bgV'), d = BG.items.find((x) => x.cloud);
    if (!d || d.blob || v.dataset.item !== d.id + ':drive' || BG.driveFailed === d.id) return;
    BG.driveFailed = d.id; v.removeAttribute('src'); v.dataset.item = ''; BG.i = -1;
    const own = BG.items.some((x) => !x.cloud);
    toast(own ? 'Google Drive is not sending bgv.mp4 right now (its daily download limit for that file). Playing your own background instead.'
              : 'Google Drive is not sending bgv.mp4 right now (its daily download limit for that file). A shorter video, under 600 MB, avoids this.');
    BG.apply();
  });
  new MutationObserver(() => {                                     // a song with its own video hides the background: let it rest meanwhile
    const hidden = stage.dataset.mode === 'video' || stage.dataset.mode === 'yt', v = $('bgV');
    if (hidden) v.pause(); else if (stage.classList.contains('hasbg') && v.classList.contains('on') && v.paused) v.play().catch(() => {});
  }).observe(stage, { attributes: true, attributeFilter: ['data-mode'] });
  $('bgAdd').addEventListener('click', () => $('bgFile').click());
  $('bgFile').addEventListener('change', (e) => { BG.add(e.target.files); e.target.value = ''; });

  /* ---------- start ---------- */
  (async function boot() {
    await store.open();
    const stored = await store.all();
    S.songs = stored.filter((s) => s && s.id && s.num && s.title);
    const demoVoices = new Map(stored.filter((s) => s && /^voices-/.test(s.id)).map((s) => [s.id.slice(7), s]));
    { const cloud = S.songs.filter((s) => s.cloud); if (cloud.length) { const order = Drive.cfg.order || guessOrder(cloud.map((s) => splitName(s.fileName || '')[0])); Drive.cfg.order = order; fixNames(cloud, order).then((n) => { if (n) { sortSongs(); renderAll(); toast('Fixed the title and artist of ' + n.toLocaleString() + ' songs.'); } }); } }
    const hiddenDemos = LS.get('demoHidden', []);
    E.practiceSongs().forEach((d, i) => {
      const id = 'demo-' + (i + 1), num = String(10001 + i);
      if (hiddenDemos.includes(id) || songByNum(num)) return;
      const names = splitName(d.name), vx = demoVoices.get(id);
      S.songs.push(Object.assign({ id, num, kind: 'midi', fileName: d.name, size: d.bytes.length, blob: new Blob([d.bytes], { type: 'audio/midi' }), title: names[0], artist: 'Traditional', lrc: null, builtIn: true, offset: 0, added: 0, sung: 0, demo: true }, LS.get('demoMeta', {})[id] || {}, vx ? { vocal: vx.vocal || null, duet: vx.duet || null, vocalAt: vx.vocalAt || 0, duetAt: vx.duetAt || 0, hadVoices: true } : {}));
    });
    sortSongs();
    renderAll();
    requestAnimationFrame(frame);
    E.setTone(S.bass, S.treble); renderSound();
    applyPrefs(); BG.load(); renderMic(); renderTakes();
    renderRemote(); if (WEB && P.remote === true) Remote.start();
    renderDrive(); renderUsb();
    $('buildNo').textContent = 'Version ' + BUILD;
    if (Usb.native) setTimeout(() => { Usb.sync(true).catch((e) => usbStatus(e.message)); }, 1200);   // the song drive, when one is plugged in
    if (WEB && Drive.on() && ((Drive.cfg.count || 0) < 3000 || Date.now() - (Drive.cfg.checked || 0) > 6 * 3600e3)) setTimeout(() => { Drive.sync(true).then(() => renderDrive(), () => {}); }, 2500);   // pick up songs added to the folder since last time
    if (TV) setTimeout(() => navFocus(navStart(document.body, navItems(document.body))), 300);
    E._sound.bank = P.bank === 'rich' ? 'rich' : 'standard';
    try { E.loadVoice().then(renderSound, renderSound); renderSound(); } catch (e) {}
  })();

  /* ---------- installed desktop app (only where Claude offers it) ---------- */
  function appIcon() {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#0e1a22'; g.beginPath(); g.roundRect(0, 0, 256, 256, 56); g.fill();
    g.fillStyle = '#ffb82e'; g.translate(32, 28); g.scale(8, 8);
    g.fill(new Path2D('M12 3a3.5 3.5 0 0 0-3.5 3.5v5a3.5 3.5 0 0 0 7 0v-5A3.5 3.5 0 0 0 12 3zM6 11.5a6 6 0 0 0 4.9 5.9V20H8v2h8v-2h-2.9v-2.6A6 6 0 0 0 18 11.5h-2a4 4 0 0 1-8 0z'));
    return c.toDataURL('image/png');
  }
  /* ---------- the installable site: offline copy and an Install button ---------- */
  if (WEB) {
    if ('serviceWorker' in navigator) {
      const had = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.register('sw.js').then((reg) => { setInterval(() => reg.update().catch(() => {}), 30 * 60e3); }).catch(() => {});
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {     // a newer version arrived: switch to it when nobody is singing
        if (!had || reloaded) return;
        const go = () => { if (S.cur || S.queue.length || document.querySelector('.veil:not([hidden])')) return false; reloaded = true; location.reload(); return true; };
        if (!go()) { const t = setInterval(() => { if (go()) clearInterval(t); }, 5000); }
      });
    }
    let offer = null;
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); offer = e; $('btnInstall').hidden = false; });
    window.addEventListener('appinstalled', () => { offer = null; $('btnInstall').hidden = true; });
    $('btnInstall').addEventListener('click', () => {
      if (!offer) return;
      offer.prompt();
      offer.userChoice.then(() => { offer = null; $('btnInstall').hidden = true; }).catch(() => {});
    });
  }

  (async function desktopApp() {
    try {
      if (!window.claude || typeof window.claude.use !== 'function') return;
      const desktop = await window.claude.use('desktop');
      if (!desktop) return;
      if (desktop.app && desktop.app.dock) desktop.app.dock.setIcon(appIcon()).catch(() => {});
      if (!desktop.install) return;
      const btn = $('btnInstall');
      if ((await desktop.install.state()) !== 'available') return;
      btn.hidden = false;
      btn.addEventListener('click', () => { desktop.install.request().then((r) => { if (r === 'installed') btn.hidden = true; }).catch(() => {}); });
    } catch (e) {}
  })();

})();
