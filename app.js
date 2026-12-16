/* Encore Karaoke: screens, songbook, queue and song maker. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const E = window.Engine;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('encore.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('encore.' + k, JSON.stringify(v)); } catch (e) {} },
  };

  /* ---------- songs kept in this browser ---------- */
  const store = {
    db: null, ok: false,
    open() {
      return new Promise((res) => {
        try {
          const r = indexedDB.open('encore-karaoke', 1);
          r.onupgradeneeded = () => { r.result.createObjectStore('songs', { keyPath: 'id' }); };
          r.onsuccess = () => { this.db = r.result; this.ok = true; res(true); };
          r.onerror = r.onblocked = () => res(false);
        } catch (e) { res(false); }
      });
    },
    all() {
      if (!this.ok) return Promise.resolve([]);
      return new Promise((res) => {
        try { const q = this.db.transaction('songs').objectStore('songs').getAll(); q.onsuccess = () => res(q.result || []); q.onerror = () => res([]); } catch (e) { res([]); }
      });
    },
    put(song) {
      if (!this.ok || song.demo) return Promise.resolve(!!song.demo);
      return new Promise((res) => {
        try { const tx = this.db.transaction('songs', 'readwrite'); tx.objectStore('songs').put(song); tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => res(false); } catch (e) { res(false); }
      });
    },
    del(id) {
      if (!this.ok) return Promise.resolve(false);
      return new Promise((res) => {
        try { const tx = this.db.transaction('songs', 'readwrite'); tx.objectStore('songs').delete(id); tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => res(false); } catch (e) { res(false); }
      });
    },
  };

  const S = {
    songs: [], queue: [], cur: null, player: null, lines: [], li: 0, slotLine: [-2, -2],
    key: 0, tempo: 100, digits: '', digitsTimer: null, endTimer: null, qid: 0, lastSec: -1,
    autoNext: LS.get('autoNext', true), volume: LS.get('volume', 80), guide: LS.get('guide', 100), warnedSave: false,
    bass: LS.get('bass', 0), treble: LS.get('treble', 0),
  };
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
  const hasLyrics = (s) => !!s.lrc || !!s.builtIn;
  const sortSongs = () => S.songs.sort((a, b) => a.num.localeCompare(b.num));
  async function save(song) {
    const ok = await store.put(song);
    if (!ok && !S.warnedSave) { S.warnedSave = true; toast('This browser did not save the song. It stays until you close the page.'); }
  }
  const typing = (t) => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  const dialogOpen = () => !$('dlgAdd').hidden || !$('dlgEdit').hidden || !$('dlgMake').hidden;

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
    if (lead == null) { c.hidden = true; return; }
    const on = Math.ceil(lead);
    if (c.hidden || c._on !== on) {
      c._on = on; c.textContent = '';
      for (let i = 3; i >= 1; i--) c.appendChild(el('i', i <= on ? '' : 'off'));
      c.hidden = false;
    }
  }

  function frame() {
    requestAnimationFrame(frame);
    const p = S.player, song = S.cur;
    if (!song || !p) return;
    const t = p.time, d = p.duration || 0;
    $('seekFill').style.width = (d ? Math.min(100, (t / d) * 100) : 0) + '%';
    const sec = Math.floor(t);
    if (sec !== S.lastSec) { S.lastSec = sec; $('nowTime').textContent = fmt(t) + ' / ' + fmt(d); $('seek').setAttribute('aria-valuenow', d ? Math.round((t / d) * 100) : 0); }
    const icon = p.state === 'playing' ? '#i-pause' : '#i-play';
    if ($('playIcon').getAttribute('href') !== icon) $('playIcon').setAttribute('href', icon);

    if (p.kind === 'yt') { setMode('yt'); return; }
    if (song.kind === 'video') { setMode('video'); return; }
    const n = S.lines.length;
    if (!n) { setMode('title'); return; }
    const lt = t - (song.offset || 0);
    const first = S.lines[0].t0;
    if (lt < Math.max(first - 5, Math.min(2.5, first - 2))) { setMode('title'); showCount(null); return; }
    setMode('lyrics');
    let i = S.li;
    if (i > n || (i > 0 && lt < S.lines[i - 1].t1)) i = 0;
    while (i < n && lt >= S.lines[i].t1) i++;
    S.li = i;
    const prev = i > 0 ? S.lines[i - 1] : null;
    if (i >= n) {
      showCount(null);
      if (lt > prev.t1 + 1.5) { clearSlots(); $('interlude').hidden = false; } else { paintSlot(0, lt); paintSlot(1, lt); }
      return;
    }
    const cur = S.lines[i];
    const lead = cur.t0 - lt;
    const gap = cur.t0 - (prev ? prev.t1 : 0);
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
    clearTimeout(S.endTimer);
    midiP.onend = null; mediaP.onend = null;
    midiP.unload(); mediaP.unload(); ytP.unload();
    S.player = null; S.lines = []; S.li = 0;
    clearSlots();
    $('tapstart').hidden = true; $('interlude').hidden = true; showCount(null);
    $('seekFill').style.width = '0%';
    $('playIcon').setAttribute('href', '#i-play');
  }
  function toIdle() { haltPlayers(); S.cur = null; setMode('idle'); renderAll(); }

  function applyControls() {
    const p = S.player;
    $('keyOut').textContent = (S.key > 0 ? '+' : '') + S.key;
    $('tempoOut').textContent = S.tempo + '%';
    $('dialKey').classList.toggle('off', !!p && !p.canKey);
    $('dialKey').title = p && !p.canKey ? 'Key change works on MIDI and KAR songs' : '';
    $('guideWrap').hidden = !(p && p.hasGuide);
    if (!p) return;
    p.setVolume(S.volume / 100); p.setGuide(S.guide / 100); p.setTempo(S.tempo / 100); p.setKey(S.key);
  }

  async function tryPlay() {
    const p = S.player;
    if (!p) return;
    try {
      if (!(await E.unlock())) { $('tapstart').hidden = false; return; }
      if (p.kind === 'midi' && !E.soundInfo().kind) $('nowTime').textContent = 'Loading instruments…';
      await p.play();
      S.lastSec = -1; renderSound();
      p.setVolume(S.volume / 100);
      $('tapstart').hidden = true;
    } catch (e) {
      if (e && e.name === 'NotAllowedError') $('tapstart').hidden = false; else toast(e.message || 'The song could not start.');
    }
  }

  async function startSong(song) {
    haltPlayers();
    S.cur = song; S.key = 0; S.tempo = 100; S.lastSec = -1;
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
    renderAll();
    await tryPlay();
    song.sung = (song.sung || 0) + 1; save(song);
  }
  function onSongEnd() {
    clearTimeout(S.endTimer);
    S.endTimer = setTimeout(() => { if (S.queue.length && S.autoNext) playNext(); else toIdle(); }, 2200);
  }
  function playNext() {
    if (!S.queue.length) { toIdle(); return; }
    startSong(S.queue.shift().song);
  }
  function reserve(song) {
    S.queue.push({ qid: ++S.qid, song });
    if (!S.cur) playNext(); else { toast('Reserved ' + song.num + ' · ' + song.title); renderAll(); }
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
    if ((s.kind === 'midi' || s.kind === 'audio') && !hasLyrics(s)) b.appendChild(el('span', 'tag warn', 'NO LYRICS'));
    t.append(b, el('span', '', s.artist || (s.kind === 'link' ? (WEB ? 'Plays from YouTube' : 'Opens on YouTube') : 'Unknown artist')));
    li.appendChild(t);
    return li;
  }
  function iconBtn(icon, title, fn, small) {
    const b = el('button', 'icon' + (small ? ' small' : ''));
    b.type = 'button'; b.title = title; b.setAttribute('aria-label', title);
    b.innerHTML = '<svg><use href="#' + icon + '"/></svg>';
    b.addEventListener('click', fn);
    return b;
  }
  function renderBook() {
    const q = $('search').value.trim().toLowerCase();
    const list = $('songList');
    list.textContent = '';
    let shown = 0;
    for (const s of S.songs) {
      if (q && !(s.title.toLowerCase().includes(q) || (s.artist || '').toLowerCase().includes(q) || s.num.includes(q))) continue;
      shown++;
      const li = songRow(s, {});
      const r = el('button', 'btn hot', 'Reserve'); r.type = 'button';
      r.addEventListener('click', () => reserve(s));
      li.append(r, iconBtn('i-more', 'More for ' + s.title, (ev) => openMenu(ev.currentTarget, s), true));
      list.appendChild(li);
    }
    const empty = $('bookEmpty');
    empty.hidden = shown > 0;
    empty.textContent = S.songs.length ? 'No songs match. Try another word.' : 'Your songbook is empty. Choose Add songs to bring in your music.';
  }
  function renderQueue() {
    const list = $('queueList');
    list.textContent = '';
    S.queue.forEach((item, i) => {
      const li = songRow(item.song, { queue: true });
      const g = el('div', 'group');
      g.append(
        iconBtn('i-up', 'Move up', () => { if (i > 0) { S.queue.splice(i - 1, 0, S.queue.splice(i, 1)[0]); renderAll(); } }, true),
        iconBtn('i-down', 'Move down', () => { if (i < S.queue.length - 1) { S.queue.splice(i + 1, 0, S.queue.splice(i, 1)[0]); renderAll(); } }, true));
      li.append(g, iconBtn('i-x', 'Remove from the queue', () => { S.queue.splice(i, 1); renderAll(); }, true));
      list.appendChild(li);
    });
    $('queueEmpty').hidden = S.queue.length > 0;
    const badge = $('qBadge'); badge.hidden = !S.queue.length; badge.textContent = S.queue.length;
    const up = $('upnext');
    up.hidden = !S.queue.length || !S.cur;
    if (S.queue.length) { up.textContent = 'Next: '; up.appendChild(el('b', '', label(S.queue[0].song))); }
  }
  function renderDigits() {
    const d = S.digits;
    for (const id of ['idleSlots', 'padSlots']) Array.from($(id).children).forEach((sp, i) => { sp.textContent = d[i] || ''; sp.classList.toggle('on', i < d.length); });
    let text = '', none = false;
    if (d.length === 5) { const s = songByNum(d); if (s) text = s.title + (s.artist ? ' · ' + s.artist : ''); else { text = 'No song has this number'; none = true; } }
    for (const id of ['idleMatch', 'padMatch']) { $(id).textContent = text; $(id).classList.toggle('none', none); }
    $('entry').hidden = !(S.cur && d.length);
    $('entryDigits').textContent = d.padEnd(5, '·');
    $('entryWho').textContent = text; $('entryWho').hidden = !text;
  }
  function renderNow() {
    $('nowTitle').textContent = S.cur ? S.cur.title : 'Nothing playing';
    if (!S.cur) $('nowTime').textContent = S.queue.length ? 'Press play for the next song' : '0:00 / 0:00';
    const demos = S.songs.filter((s) => s.demo).map((s) => s.num);
    $('idleHint').textContent = !S.songs.length ? 'Your songbook is empty. Choose Add songs to bring in your music.'
      : 'Use your keyboard or the number pad, then press Enter.' + (demos.length ? ' Practice songs: ' + demos.join(' and ') + '.' : '');
    applyControls();
  }
  function renderAll() { renderBook(); renderQueue(); renderDigits(); renderNow(); }

  /* ---------- number entry ---------- */
  function armDigits() { clearTimeout(S.digitsTimer); S.digitsTimer = setTimeout(() => { S.digits = ''; renderDigits(); }, 9000); }
  function typeDigit(ch) { if (S.digits.length >= 5) S.digits = ''; S.digits += ch; armDigits(); renderDigits(); }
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

  /* ---------- transport ---------- */
  function togglePlay() {
    if (!S.cur) { if (S.queue.length) playNext(); else toast('Reserve a song first.'); return; }
    const p = S.player;
    if (!p) return;
    if (p.state === 'playing') p.pause(); else { clearTimeout(S.endTimer); tryPlay(); }
  }
  function restart() { if (S.player) { clearTimeout(S.endTimer); S.player.seek(0); S.li = 0; if (S.player.state !== 'playing') tryPlay(); } }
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
  function fullScreen() {
    const box = $('stagecol');
    if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return; }
    if (!box.requestFullscreen) { toast('Full screen is not available here.'); return; }
    box.requestFullscreen().catch(() => toast('Full screen is not available here.'));
  }
  $('btnPlay').addEventListener('click', togglePlay);
  $('btnRestart').addEventListener('click', restart);
  $('btnStop').addEventListener('click', () => { if (S.cur) toIdle(); });
  $('btnNext').addEventListener('click', () => { if (!S.queue.length && !S.cur) toast('The queue is empty.'); else playNext(); });
  $('keyUp').addEventListener('click', () => nudgeKey(1)); $('keyDown').addEventListener('click', () => nudgeKey(-1));
  $('tempoUp').addEventListener('click', () => nudgeTempo(5)); $('tempoDown').addEventListener('click', () => nudgeTempo(-5));
  $('btnFull').addEventListener('click', fullScreen);
  $('tapstart').addEventListener('click', tryPlay);
  $('lkDone').addEventListener('click', playNext);
  $('tcAddLyrics').addEventListener('click', () => { if (S.cur) openMaker(S.cur); });
  $('volume').value = S.volume; $('guide').value = S.guide; $('autoNext').checked = S.autoNext;
  $('volume').addEventListener('input', (e) => { S.volume = +e.target.value; LS.set('volume', S.volume); if (S.player) S.player.setVolume(S.volume / 100); });
  $('guide').addEventListener('input', (e) => { S.guide = +e.target.value; LS.set('guide', S.guide); if (S.player) S.player.setGuide(S.guide / 100); renderSound(); });

  /* ---------- sound panel: bass, treble, melody guide ---------- */
  const db = (v) => (v > 0 ? '+' : '') + v + ' dB';
  function renderSound() {
    $('bass').value = S.bass; $('treble').value = S.treble;
    $('bassOut').textContent = db(S.bass); $('trebleOut').textContent = db(S.treble); $('guideOut').textContent = S.guide + '%';
    const info = E.soundInfo();
    $('soundInfo').textContent = info.kind === 'sampled' ? 'MIDI songs play with the GeneralUser GS instruments by S. Christian Collins, through SpessaSynth.'
      : info.kind === 'basic' ? 'The full instrument set did not load, so MIDI songs use the basic built-in sounds. Reload the page to try again.'
      : info.loading ? 'Loading the instruments…' : '';
  }
  function setTone(bass, treble) { S.bass = bass; S.treble = treble; LS.set('bass', bass); LS.set('treble', treble); E.setTone(bass, treble); renderSound(); }
  $('bass').addEventListener('input', (e) => setTone(+e.target.value, S.treble));
  $('treble').addEventListener('input', (e) => setTone(S.bass, +e.target.value));
  $('toneReset').addEventListener('click', () => setTone(0, 0));
  function closeSound() { $('soundPop').hidden = true; $('btnSound').setAttribute('aria-expanded', 'false'); }
  $('btnSound').addEventListener('click', (e) => {
    const pop = $('soundPop');
    if (!pop.hidden) { closeSound(); return; }
    renderSound();
    pop.hidden = false; e.currentTarget.setAttribute('aria-expanded', 'true');
    const r = e.currentTarget.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w)) + 'px';
    pop.style.top = Math.max(8, r.top - h - 8) + 'px';
  });
  document.addEventListener('mousedown', (e) => { if (!$('soundPop').hidden && !e.target.closest('#soundPop') && !e.target.closest('#btnSound')) closeSound(); });
  $('autoNext').addEventListener('change', (e) => { S.autoNext = e.target.checked; LS.set('autoNext', S.autoNext); });
  $('qClear').addEventListener('click', () => { S.queue = []; renderAll(); });
  $('seek').addEventListener('click', (e) => {
    const p = S.player; if (!p || !p.duration) return;
    const r = e.currentTarget.getBoundingClientRect();
    clearTimeout(S.endTimer);
    p.seek(((e.clientX - r.left) / r.width) * p.duration); S.li = 0;
  });
  $('search').addEventListener('input', renderBook);

  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    for (const name of ['book', 'queue', 'pad']) $('pane-' + name).classList.toggle('on', name === b.dataset.tab);
  }));
  $('padKeys').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.k === 'del') eraseDigit(); else if (b.dataset.k === 'ok') enterDigits(); else typeDigit(b.textContent);
  });

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!$('dlgMake').hidden && !$('mk3').hidden) {
      if (e.key === ' ' || e.code === 'Space') { e.preventDefault(); makerTap(); } else if (e.key === 'Backspace') { e.preventDefault(); makerUndo(); }
      return;
    }
    if (e.key === 'Escape') { closeMenu(); closeSound(); for (const id of ['dlgAdd', 'dlgEdit', 'dlgMake']) if (!$(id).hidden) closeDialog(id); return; }
    if (typing(e.target) || dialogOpen()) return;
    if (/^[0-9]$/.test(e.key)) { typeDigit(e.key); e.preventDefault(); return; }
    if (e.key === 'Backspace' && S.digits) { eraseDigit(); e.preventDefault(); return; }
    if (e.key === 'Enter' && S.digits) { enterDigits(); e.preventDefault(); return; }
    if (e.target && e.target.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) return;
    const k = e.key.toLowerCase();
    if (k === ' ') { togglePlay(); e.preventDefault(); }
    else if (k === 'n') playNext();
    else if (k === 'r') restart();
    else if (k === 'f') fullScreen();
    else if (k === 'arrowup') { nudgeKey(1); e.preventDefault(); }
    else if (k === 'arrowdown') { nudgeKey(-1); e.preventDefault(); }
    else if (k === 'arrowright') nudgeTempo(5);
    else if (k === 'arrowleft') nudgeTempo(-5);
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
  function openDialog(id) { closeMenu(); $(id).hidden = false; const f = $(id).querySelector('button.primary, input'); if (f) f.focus(); }
  function closeDialog(id) { $(id).hidden = true; if (id === 'dlgMake') makerStop(); }
  document.querySelectorAll('.veil').forEach((v) => {
    v.addEventListener('mousedown', (e) => { if (e.target === v) closeDialog(v.id); });
    v.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeDialog(v.id)));
  });
  function closeMenu() { $('menu').hidden = true; }
  function openMenu(anchor, song) {
    const m = $('menu');
    m.textContent = '';
    const add = (text, fn, cls) => { const b = el('button', cls || '', text); b.type = 'button'; b.addEventListener('click', fn); m.appendChild(b); return b; };
    add('Sing this now', () => { closeMenu(); startSong(song); });
    add('Song details', () => { closeMenu(); openEdit(song); });
    if (song.kind === 'midi' || song.kind === 'audio') add(hasLyrics(song) ? 'Redo the lyrics timing' : 'Add lyrics', () => { closeMenu(); openMaker(song); });
    const del = add('Delete song', () => {
      if (del.dataset.sure) { closeMenu(); deleteSong(song); } else { del.dataset.sure = '1'; del.textContent = 'Press again to delete'; }
    }, 'danger');
    m.hidden = false;
    const r = anchor.getBoundingClientRect(), mw = m.offsetWidth, mh = m.offsetHeight;
    m.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, r.right - mw)) + 'px';
    m.style.top = (r.bottom + mh + 8 > window.innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + 'px';
  }
  document.addEventListener('mousedown', (e) => { if (!$('menu').hidden && !e.target.closest('#menu') && !e.target.closest('.song .icon')) closeMenu(); });

  async function deleteSong(song) {
    if (S.cur === song) toIdle();
    S.queue = S.queue.filter((q) => q.song !== song);
    S.songs = S.songs.filter((s) => s !== song);
    if (song.demo) LS.set('demoHidden', LS.get('demoHidden', []).concat(song.id)); else await store.del(song.id);
    renderAll();
    toast('Deleted ' + song.title + '.');
  }

  let editing = null;
  function openEdit(song) {
    editing = song;
    $('edTitle').value = song.title; $('edArtist').value = song.artist || ''; $('edNum').value = song.num; $('edOffset').value = song.offset || 0;
    $('edErr').hidden = true;
    $('edDropLyrics').hidden = !song.lrc;
    openDialog('dlgEdit');
  }
  $('edSave').addEventListener('click', async () => {
    const s = editing, err = $('edErr');
    const title = $('edTitle').value.trim(), num = $('edNum').value.trim();
    const bad = (m) => { err.textContent = m; err.hidden = false; };
    if (!title) return bad('Give the song a title.');
    if (!/^\d{5}$/.test(num)) return bad('The song number needs exactly five digits.');
    const clash = songByNum(num);
    if (clash && clash !== s) return bad('Number ' + num + ' already belongs to ' + clash.title + '.');
    s.title = title; s.artist = $('edArtist').value.trim(); s.num = num;
    s.offset = Math.max(-10, Math.min(10, parseFloat($('edOffset').value) || 0));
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
  function namesFrom(base) {
    const clean = base.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    const i = clean.indexOf(' - ');
    return i > 0 ? { artist: clean.slice(0, i).trim(), title: clean.slice(i + 3).trim() } : { artist: '', title: clean };
  }
  async function makeSong(file, kind, lrcText) {
    const [base] = splitName(file.name);
    const names = namesFrom(base);
    const song = { id: uid(), num: nextNum(), kind, fileName: file.name, size: file.size, blob: file, title: names.title || base, artist: names.artist, lrc: null, builtIn: false, offset: 0, added: Date.now(), sung: 0 };
    if (kind === 'midi') {
      const info = E.extractMidiLyrics(E.parseMidi(await file.arrayBuffer()));
      song.builtIn = info.lines.length > 0;
      if (info.title) { song.title = info.title; if (info.artist) song.artist = info.artist; }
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
    for (const [f, k] of media) {
      if (S.songs.some((s) => s.fileName === f.name && s.size === f.size)) { dupes++; continue; }
      const key = splitName(f.name)[0].toLowerCase();
      try {
        const lrcFile = k === 'video' ? null : lrcs.get(key);
        const song = await makeSong(f, k, lrcFile ? await lrcFile.text() : null);
        if (lrcFile) lrcs.delete(key);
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
  $('ytAdd').addEventListener('click', async () => {
    const err = $('ytErr'), id = youtubeId($('ytUrl').value), title = $('ytTitle').value.trim();
    const bad = (m) => { err.textContent = m; err.hidden = false; };
    if (!id) return bad('That does not look like a YouTube video link. Copy the link from the video page.');
    if (!title && !WEB) return bad('Type the song title so you can find it in the songbook.');
    if (S.songs.some((s) => s.yt === id)) return bad('This video is already in your songbook.');
    let found = '';
    if (!title) {
      try {
        const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id));
        if (r.ok) found = String((await r.json()).title || '').trim();
      } catch (e) {}
    }
    const song = { id: uid(), num: nextNum(), kind: 'link', yt: id, title: title || found || 'YouTube video', autoTitle: !title && !found, artist: $('ytArtist').value.trim(), lrc: null, builtIn: false, offset: 0, added: Date.now(), sung: 0 };
    S.songs.push(song); sortSongs(); await save(song);
    $('ytUrl').value = ''; $('ytTitle').value = ''; $('ytArtist').value = ''; err.hidden = true;
    renderAll(); closeDialog('dlgAdd'); toast('Added as number ' + song.num + '.');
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
        if (s.kind !== 'audio' || s.lrc || s.lyricsTried || s.demo) continue;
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

  /* ---------- start ---------- */
  (async function boot() {
    await store.open();
    S.songs = (await store.all()).filter((s) => s && s.id && s.num && s.title);
    const hiddenDemos = LS.get('demoHidden', []);
    E.practiceSongs().forEach((d, i) => {
      const id = 'demo-' + (i + 1), num = String(10001 + i);
      if (hiddenDemos.includes(id) || songByNum(num)) return;
      const names = splitName(d.name);
      S.songs.push({ id, num, kind: 'midi', fileName: d.name, size: d.bytes.length, blob: new Blob([d.bytes], { type: 'audio/midi' }), title: names[0], artist: 'Traditional', lrc: null, builtIn: true, offset: 0, added: 0, sung: 0, demo: true });
    });
    sortSongs();
    renderAll();
    requestAnimationFrame(frame);
    E.setTone(S.bass, S.treble); renderSound();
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
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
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
