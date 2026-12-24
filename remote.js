/* MJN KaraOK remote: a phone page that connects straight to a karaoke screen and sends it commands. */
(function () {
  'use strict';
  const BUILD = 29.2;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const store = { get(k) { try { return localStorage.getItem('encore.remote.' + k) || ''; } catch (e) { return ''; } }, set(k, v) { try { localStorage.setItem('encore.remote.' + k, v); } catch (e) {} } };
  const clean = (t) => String(t || '').toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 8);

  const R = { cat: 'popular', peer: null, conn: null, code: '', songs: [], state: null, wanted: false, retry: null, tries: 0, everOpen: false };

  let noteTimer = null;
  function note(text, bad) {
    const n = $('note'); n.textContent = text; n.classList.toggle('bad', !!bad); n.hidden = false;
    clearTimeout(noteTimer); noteTimer = setTimeout(() => { n.hidden = true; }, 3200);
  }
  function show(connected) { $('join').hidden = connected; $('top').hidden = !connected; $('pane').hidden = !connected; }
  const send = function (m) {
    if (R.mode === 'relay') { if (Relay.ready && Relay.line && Relay.line.ready) { Relay.say(m); return true; } }
    else if (R.conn && R.conn.open) { try { R.conn.send(m); return true; } catch (e) {} }
    if (!arguments[1]) note('Not connected to the screen right now.', true); return false;
  };

  /* The relay route. A direct line to the screen is tried first; when it cannot form, the same messages go through a
     public message service instead, encrypted with a key made from the code. */
  const Relay = {
    id: Math.random().toString(36).slice(2, 12) + Date.now().toString(36).slice(-4), line: null, lock: null, ready: false, token: null, heard: 0,
    async join() {
      this.leave();
      if (!window.EncoreRelay || !window.EncoreRelay.ok) return;
      const my = this.token = {};
      let lk; try { lk = await window.EncoreRelay.lock(R.code); } catch (e) { return; }
      if (this.token !== my) return;
      this.lock = lk; this.dial(my, 0);
    },
    dial(my, n) {
      if (this.token !== my) return;
      const urls = window.EncoreRelay.urls();
      let knocks = 0, timer = null;
      const line = this.line = new window.EncoreRelay.Line(urls[n % urls.length], {
        open: (l) => {
          if (this.token !== my || !this.lock) { l.close(); return; }
          l.sub(this.lock.topic + '/dn/' + this.id);
          const knock = () => {                                              // say hello until the screen answers; no answer means try the next service
            if (this.token !== my || this.line !== l || this.ready) return;
            if (knocks++ >= 3) { l.close(); return; }
            this.say({ c: 'hi' }); timer = setTimeout(knock, 2200);
          };
          timer = setTimeout(knock, 350);
        },
        msg: async (topic, bytes) => {
          if (this.token !== my || !this.lock) return;
          const m = await this.lock.open(bytes);
          if (!m || this.token !== my) return;
          this.heard = Date.now();
          if (m.t === 'hello' && !this.ready) { this.ready = true; relayReady(); }
          if (R.mode === 'relay') onData(m);
        },
        close: (l) => {
          clearTimeout(timer);
          if (this.token !== my || this.line !== l) return;
          const was = this.ready; this.ready = false;
          if (R.mode === 'relay') relayLost();
          setTimeout(() => this.dial(my, was ? n : n + 1), was ? 1500 : 500);
        },
      });
    },
    async say(m, last) {
      const l = this.line, lk = this.lock;
      if (!l || !l.ready || !lk) return;
      const bytes = await lk.seal({ id: this.id, m });
      if (last || this.line === l) l.pub(lk.topic + '/up', bytes);
    },
    leave() {
      const l = this.line;
      if (l && l.ready && this.ready) this.say({ c: 'bye' }, true);
      this.token = null; this.line = null; this.ready = false; this.lock = null;
      if (l) setTimeout(() => l.close(), 200);
    },
  };
  function relayReady() {                                                  // the screen answered on the relay
    clearTimeout(R.pendingFail);
    if (R.mode === 'relay') { $('lost').hidden = true; refresh(); return; }
    if (R.mode === 'direct') { Relay.leave(); return; }
    const wait = R.directFailed ? 0 : Math.max(0, 4000 - (Date.now() - R.startAt));   // give the direct line a few seconds first
    clearTimeout(R.relayTimer);
    R.relayTimer = setTimeout(() => { if (R.wanted && R.mode !== 'direct' && Relay.ready) useRelay(); }, wait);
  }
  function useRelay() {
    R.mode = 'relay'; R.lite = true;
    clearTimeout(R.retry); clearTimeout(R.relink); clearTimeout(R.pendingFail);
    R.gen = (R.gen || 0) + 1;                                              // drop the direct attempt
    const old = R.peer; R.peer = null; R.conn = null;
    if (old) { try { old.destroy(); } catch (e) {} }
    R.tries = 0; R.everOpen = true;
    store.set('code', R.code);
    if (location.hash.slice(1) !== R.code) { try { history.replaceState(null, '', location.pathname + location.search + '#' + R.code); } catch (e) {} }
    $('lost').hidden = true; $('via').hidden = false; $('go').disabled = false; $('joinErr').textContent = '';
    show(true); refresh();
  }
  function refresh() { Relay.say({ c: 'hi' }); askFind(); }
  function askFind() { Relay.say({ c: 'find', q: $('search').value.trim(), cat: R.cat }); }
  function relayLost() { $('lost').hidden = false; $('lost').textContent = 'Connection lost. Trying again…'; }
  setInterval(() => {                                                      // on the relay: stay known to the screen, and notice when it goes quiet
    if (R.mode !== 'relay' || !R.wanted) return;
    if (Relay.ready) Relay.say({ c: 'ping' });
    if (Date.now() - Relay.heard > 55000) { relayLost(); Relay.join(); }
  }, 25000);


  function connect(code) {
    R.code = clean(code);
    if (R.code.length !== 8) { $('joinErr').textContent = 'The code has eight letters and numbers.'; return; }
    R.wanted = true; R.tries = 0; R.everOpen = false;
    R.mode = null; R.lite = false; R.startAt = Date.now(); R.directFailed = false; $('via').hidden = true;
    clearTimeout(R.pendingFail); clearTimeout(R.relayTimer);
    $('joinErr').textContent = 'Reaching the connection service…'; $('go').disabled = true;
    Relay.join();
    if (/[?&]relay=1/.test(location.search)) { R.directFailed = true; $('joinErr').textContent = 'Looking for the screen through the relay…'; R.pendingFail = setTimeout(() => { if (R.mode !== 'relay') fail('The screen did not answer through the relay. Check the code, and that Phone remote is on.'); }, 20000); return; }
    open();
  }
  function open() {
    clearTimeout(R.retry); clearTimeout(R.relink);
    if (!window.Peer) { fail('The remote could not load. Check the internet connection and reload.'); return; }
    const gen = R.gen = (R.gen || 0) + 1;                                // events from an earlier attempt are ignored
    const live = () => gen === R.gen;
    const old = R.peer; R.peer = null; R.conn = null;
    if (old) { try { old.destroy(); } catch (e) {} }
    const peer = R.peer = new window.Peer(Object.assign({ debug: 0 }, window.ENCORE_PEER || {}));
    R.stage = 'service';
    // The link to the screen is direct. The connection service is only needed to find it, so losing the service
    // while the link is up is no reason to drop the link: quietly sign in again instead.
    const relink = () => { clearTimeout(R.relink); R.relink = setTimeout(() => { if (live() && peer.disconnected && !peer.destroyed) { try { peer.reconnect(); } catch (e) {} } }, 4000); };
    let conn = null;
    const linked = () => !!(conn && conn.open);
    peer.on('open', () => {
      if (!live() || conn) return;                                       // signing in again later does not start a second link
      conn = R.conn = peer.connect('encore-kara-' + R.code.toLowerCase(), { reliable: true, serialization: 'json' });
      R.stage = 'link';
      if (!R.everOpen) $('joinErr').textContent = 'Looking for the screen…';
      const giveUp = setTimeout(() => {
        if (!live() || conn.open) return;
        let ice = ''; try { ice = conn.peerConnection.iceConnectionState; } catch (e) {}
        again('The screen was found but the link did not form' + (ice ? ' (' + ice + ')' : '') + '. Put this device on the same Wi-Fi as the screen and try again.');
      }, 15000);
      conn.on('open', () => {
        if (!live()) return;
        clearTimeout(giveUp); clearTimeout(R.retry); clearTimeout(R.relayTimer); clearTimeout(R.pendingFail);
        R.mode = 'direct'; R.lite = false; $('via').hidden = true; Relay.leave();
        R.tries = 0; R.everOpen = true;
        store.set('code', R.code);
        if (location.hash.slice(1) !== R.code) { try { history.replaceState(null, '', '#' + R.code); } catch (e) {} }
        $('lost').hidden = true; $('go').disabled = false; $('joinErr').textContent = '';
        show(true);
      });
      conn.on('data', (m) => { if (live()) onData(m); });
      conn.on('close', () => { if (live()) { clearTimeout(giveUp); again('The connection closed.'); } });
      conn.on('error', () => { if (live() && !conn.open) { clearTimeout(giveUp); again('The connection failed.'); } });
    });
    peer.on('error', (e) => {
      if (!live()) return;
      if (e && e.type === 'peer-unavailable') {
        const why = 'No karaoke screen is using this code right now. Check the code, and that Phone remote is on.';
        R.directFailed = true;
        if (Relay.ready) { useRelay(); return; }
        if (R.everOpen && R.tries < 20) { again(why); return; }             // a screen that left: keep trying for about two minutes
        const left = 7000 - (Date.now() - R.startAt);                       // a wrong code: say so, once the relay has had its chance too
        if (Relay.token && left > 0) { clearTimeout(R.pendingFail); R.pendingFail = setTimeout(() => { if (R.wanted && R.mode !== 'relay' && R.mode !== 'direct') { if (Relay.ready) useRelay(); else fail(why); } }, left); }
        else fail(why);
      }
      else if (linked()) relink();
      else again('Could not reach the connection service' + (e && e.type ? ' (' + e.type + ')' : '') + '. Check the internet on this device.');
    });
    peer.on('disconnected', () => { if (!live() || !R.wanted) return; if (linked()) relink(); else again('The connection dropped.'); });
  }
  function again(why) {
    if (!R.wanted || R.mode === 'relay') return;
    R.directFailed = true;
    if (R.mode === 'direct') { R.mode = null; R.startAt = Date.now(); Relay.join(); }   // the direct line dropped: the relay may take over
    if (Relay.ready) { useRelay(); return; }
    clearTimeout(R.retry);
    R.tries++;
    if (!R.everOpen && R.tries >= 3) { fail(why); return; }               // never got through: back to the code box
    R.why = why;
    if (R.everOpen) { $('lost').hidden = false; $('lost').textContent = 'Connection lost. Trying again… ' + (R.tries > 2 ? why : ''); }
    else $('joinErr').textContent = 'Trying again… ' + why;
    R.retry = setTimeout(open, Math.min(8000, 1500 * R.tries));
  }
  function fail(why) {
    R.wanted = false; clearTimeout(R.retry); clearTimeout(R.relink); clearTimeout(R.pendingFail); clearTimeout(R.relayTimer); R.gen = (R.gen || 0) + 1;
    Relay.leave(); R.mode = null; R.lite = false; $('via').hidden = true;
    if (R.peer) { try { R.peer.destroy(); } catch (e) {} R.peer = null; }
    R.conn = null;
    show(false);
    $('go').disabled = false; $('joinErr').textContent = why;
  }

  function onData(m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'hello') { if (store.get('nick')) setTimeout(() => send({ c: 'nick', by: store.get('nick') }, true), 30); const tok = store.get('admin'); if (tok) setTimeout(() => send({ c: 'admin', token: tok }, true), 50); R.screenBuild = m.build || 0; if (R.screenBuild < BUILD) note('The karaoke screen is running an older version. Close and reopen the app on the screen.', true); else if (R.screenBuild > BUILD) note('This remote page is out of date. Reload it.', true); return; }
    if (m.t === 'songs' && Array.isArray(m.songs)) {                    // a long songbook arrives in pieces
      const part = m.songs.map((s) => ({ id: s[0], num: String(s[1]), title: String(s[2]), artist: String(s[3] || ''), kind: s[4], cat: s[5] || '', pop: +s[6] || 0 }));
      if (m.first !== false) R.incoming = [];
      R.incoming = (R.incoming || []).concat(part);
      if (m.last !== false) { R.songs = R.incoming; R.incoming = []; renderSongs(); }
    }
    else if (m.t === 'found' && Array.isArray(m.songs)) {                 // on the relay the screen does the searching
      if (String(m.q || '') !== $('search').value.trim() || (m.cat && m.cat !== R.cat)) return;
      if (m.cat === 'popular' && !m.q && !(m.songs || []).length && !R.pickedPopular) { R.cat = 'all'; askFind(); return; }         // an answer to something typed earlier
      R.songs = m.songs.map((s) => ({ id: s[0], num: String(s[1]), title: String(s[2]), artist: String(s[3] || ''), kind: s[4], cat: s[5] || '', pop: +s[6] || 0 })); R.total = +m.n || 0; renderSongs();
    }
    else if (m.t === 'state') { R.state = m; renderState(); }
    else if (m.t === 'yt' && Array.isArray(m.items)) { R.yt = m.items.slice(0, 15); renderYt(); }
    else if (m.t === 'admin') {
      setAdmin(!!m.ok);
      if (m.ok && m.token) store.set('admin', String(m.token).slice(0, 80));
      if (!m.ok && m.forget) store.set('admin', '');
      if (m.text) note(String(m.text), !m.ok);
    }
    else if (m.t === 'note') { note(String(m.text || ''), !m.ok); if (!m.ok && R.ytQ && !R.yt) { R.ytQ = ''; R.yt = []; renderYt(m.text); } }
  }

  function renderState() {
    const s = R.state; if (!s) return;
    $('nowTitle').textContent = s.cur ? s.cur.title : 'Nothing playing';
    $('nowSub').textContent = s.cur ? s.cur.num + (s.cur.by ? ' · ' + s.cur.by : '') + (s.playing ? '' : ' · paused') : '';
    $('bToggle').textContent = s.playing ? 'Pause' : 'Play';
    $('bFull').textContent = s.full ? 'Exit full' : 'Full screen';
    $('bVocal').setAttribute('aria-pressed', String(!!s.vocalOn)); $('bVocal').classList.toggle('none', !s.vocal); $('bVocal').textContent = s.vocal === 'voice' ? 'Voice' : 'Vocal'; $('bFull').setAttribute('aria-pressed', String(!!s.full));
    $('keyOut').textContent = (s.key > 0 ? '+' : '') + s.key;
    $('tempoOut').textContent = s.tempo + '%';
    const ly = +s.ly || 0; $('lyOut').textContent = (ly > 0 ? '+' : ly < 0 ? '−' : '') + Math.abs(ly).toFixed(1) + 's';
    $('dLy').classList.toggle('off', !s.cur || !s.hasLy);
    $('dKey').classList.toggle('off', !!s.cur && !s.canKey);
    if (document.activeElement !== $('vol')) $('vol').value = s.volume;
    const q = s.queue || [], list = $('queue');
    list.textContent = '';
    q.forEach((item, i) => {
      const li = el('li', 'row');
      const t = el('div'); t.append(el('b', '', String(item[2])), el('small', '', (i === 0 ? 'Up next' : 'Number ' + (i + 1) + ' in line') + (item[3] ? ' · ' + item[3] : '')));
      const first = el('button', 'btn', 'Sing next'); first.type = 'button'; first.hidden = i === 0;
      first.addEventListener('click', () => send({ c: 'top', qid: item[0] }));
      const rm = el('button', 'btn', 'Remove'); rm.type = 'button';
      rm.addEventListener('click', () => send({ c: 'remove', qid: item[0] }));
      const acts = el('div', 'acts'); acts.append(first, rm); acts.hidden = !R.admin;
      li.classList.add('q');
      li.append(el('span', 'n', String(item[1])), t, acts);
      list.appendChild(li);
    });
    $('queueEmpty').hidden = q.length > 0;
    const qn = s.qn > q.length ? s.qn : q.length;
    $('qBadge').hidden = !qn; $('qBadge').textContent = qn;
    if (qn > q.length) list.appendChild(el('li', 'empty', 'And ' + (qn - q.length) + ' more.'));
  }
  const fold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const keys = new WeakMap();
  const keyOf = (s) => { let k = keys.get(s); if (!k) { k = ' ' + fold(s.title) + ' ' + fold(s.artist) + ' ' + s.num + ' '; keys.set(s, k); } return k; };
  function renderSongs() {
    const q = $('search').value.trim().toLowerCase(), list = $('songs'), words = fold(q).split(' ').filter(Boolean);
    list.textContent = '';
    let shown = 0, songs = R.songs;
    if (R.cat === 'popular' && !R.pickedPopular && !R.lite && R.songs.length && !R.songs.some((s) => s.pop)) R.cat = 'all';   // a songbook without the popular songs opens on All
    const CAT = { pinoy: 'p', intl: 'i', others: 'o' }[R.cat];
    if (!R.lite && R.cat === 'popular' && !words.length) songs = R.songs.filter((s) => s.pop).sort((a, b) => a.pop - b.pop);
    else if (!R.lite && CAT) songs = R.songs.filter((s) => s.cat === CAT);
    Array.from($('cats').children).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.c === R.cat)));
    if (R.cat === 'popular' && !words.length && songs.length) list.appendChild(el('li', 'empty', 'Most popular Filipino videoke songs'));
    for (const s of songs) {
      if (!R.lite && words.length) { const k = keyOf(s); if (!words.every((w) => k.includes(w))) continue; }
      if (++shown > 300) break;
      const li = el('li', 'row');
      const t = el('div'); t.append(el('b', '', s.title), el('small', '', s.artist || (s.kind === 'link' ? 'YouTube' : '')));
      const r = el('button', 'btn hot', 'Reserve'); r.type = 'button';
      r.addEventListener('click', () => withNick({ c: 'reserve', id: s.id }));
      li.append(el('span', 'n', s.num), t, r);
      list.appendChild(li);
    }
    if (R.lite && R.total > shown) list.appendChild(el('li', 'empty', 'Showing ' + shown + ' of ' + R.total.toLocaleString() + ' songs. Type more of the title to find the rest.'));
    const typed = $('search').value.trim();
    if (typed.length >= 3 && !/^\d+$/.test(typed)) {                     // not in the songbook? look on YouTube
      const li = el('li', 'row yt'), b = el('button', 'btn', 'Find “' + typed.slice(0, 40) + '” karaoke on YouTube'); b.type = 'button';
      b.addEventListener('click', () => { showTab('yt'); $('ytQ').value = typed; ytSearch(); });
      li.appendChild(b); list.appendChild(li);
    }
    const empty = $('songsEmpty');
    empty.hidden = shown > 0 || typed.length >= 3;
    empty.textContent = (R.lite ? typed || R.total : R.songs.length) ? 'No songs match. Try another word.' : 'The songbook on the screen is empty.';
  }

  $('cats').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    R.cat = b.dataset.c; if (R.cat === 'popular') R.pickedPopular = true; $('songs').scrollTop = 0; window.scrollTo(0, 0);
    if (R.lite) askFind(); renderSongs();
  });
  /* The nickname: asked once, kept on this phone, shown on the screen with each song reserved from here. */
  let pending = null;
  const myNick = () => store.get('nick');
  function renderNick() { const n = myNick(); $('nickShow').textContent = n ? 'Singing as ' + n : 'Add your nickname'; $('nickShow').classList.toggle('none', !n); }
  function askNick(m) { pending = m || null; $('nickIn').value = myNick(); $('nickAsk').hidden = false; setTimeout(() => $('nickIn').focus(), 50); }
  let skipped = false;
  function withNick(m) { const n = myNick(); if (!n && !skipped) { askNick(m); return false; } return send(n ? Object.assign({}, m, { by: n }) : m); }
  function saveNick() {
    const n = $('nickIn').value.replace(/\s+/g, ' ').trim().slice(0, 20);
    if (!n) { $('nickIn').focus(); return; }
    store.set('nick', n); $('nickAsk').hidden = true; renderNick(); send({ c: 'nick', by: n }, true);
    if (pending) { const m = pending; pending = null; withNick(m); }
  }
  $('nickShow').addEventListener('click', () => askNick(null));
  $('nickSave').addEventListener('click', saveNick);
  $('nickIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveNick(); });
  $('nickCancel').addEventListener('click', () => { skipped = true; $('nickAsk').hidden = true; if (pending) { const m = pending; pending = null; send(m); } });
  renderNick();
  $('go').addEventListener('click', () => connect($('code').value));
  $('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') connect($('code').value); });
  $('code').addEventListener('input', (e) => { const c = clean(e.target.value); e.target.value = c.length > 4 ? c.slice(0, 4) + '-' + c.slice(4) : c; });
  let findTimer = null;
  $('search').addEventListener('input', () => {
    if (!R.lite) { clearTimeout(findTimer); findTimer = setTimeout(renderSongs, R.songs.length > 3000 ? 140 : 30); return; }
    clearTimeout(findTimer); findTimer = setTimeout(askFind, 350);
  });
  $('bToggle').addEventListener('click', () => send({ c: 'toggle' }));
  $('bNext').addEventListener('click', () => send({ c: 'next' }));
  $('bRestart').addEventListener('click', () => send({ c: 'restart' }));
  $('bStop').addEventListener('click', () => send({ c: 'stop' }));
  $('bFull').addEventListener('click', () => send({ c: 'full' }));
  $('bVocal').addEventListener('click', () => send({ c: 'vocal' }));
  $('lyUp').addEventListener('click', () => send({ c: 'lyrics', d: 1 }));
  $('lyDown').addEventListener('click', () => send({ c: 'lyrics', d: -1 }));
  $('keyUp').addEventListener('click', () => send({ c: 'key', d: 1 }));
  $('keyDown').addEventListener('click', () => send({ c: 'key', d: -1 }));
  $('tempoUp').addEventListener('click', () => send({ c: 'tempo', d: 1 }));
  $('tempoDown').addEventListener('click', () => send({ c: 'tempo', d: -1 }));
  let volTimer = null;
  $('vol').addEventListener('input', (e) => { clearTimeout(volTimer); const v = +e.target.value; volTimer = setTimeout(() => send({ c: 'volume', v }), 120); });
  function showTab(name) {
    document.querySelectorAll('.tabs button').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.tab === name)));
    for (const n of ['songs', 'yt', 'queue', 'admin']) $('tab-' + n).hidden = n !== name;
    if (name === 'yt' && !$('ytQ').value) setTimeout(() => $('ytQ').focus(), 50);
  }
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  /* YouTube: the screen searches with its own Google key and sends back what it found */
  function ytSearch() {
    const q = $('ytQ').value.trim();
    if (q.length < 2) { note('Type a song title first.', true); return; }
    if (send({ c: 'ytfind', q })) { R.ytQ = q; R.yt = null; renderYt(); }
  }
  function renderYt(err) {
    const list = $('ytList'), empty = $('ytEmpty');
    list.textContent = '';
    if (R.ytQ && !R.yt) { empty.hidden = false; empty.textContent = 'Searching YouTube for “' + R.ytQ + '”…'; return; }
    if (R.yt && !R.yt.length) { empty.hidden = false; empty.textContent = err || 'YouTube found no karaoke video for that. Try adding the artist.'; return; }
    if (!R.yt) { empty.hidden = false; empty.textContent = 'Search YouTube for a karaoke version of any song. Pick one and it is added to the queue.'; return; }
    empty.hidden = true;
    for (const v of R.yt) {
      const row = el('li', 'row ytv');
      const img = document.createElement('img'); img.alt = ''; img.loading = 'lazy'; img.src = 'https://i.ytimg.com/vi/' + encodeURIComponent(v[0]) + '/default.jpg';
      const t = el('div'); t.append(el('b', '', String(v[1])), el('small', '', 'YouTube · ' + String(v[2] || '')));
      const add = el('button', 'btn hot', 'Reserve'); add.type = 'button';
      add.addEventListener('click', () => { if (withNick({ c: 'yt', url: 'https://youtu.be/' + v[0], title: String(v[1]), artist: '' })) { add.disabled = true; add.textContent = 'Sent'; } });
      row.append(img, t, add); list.appendChild(row);
    }
  }
  $('ytGo').addEventListener('click', ytSearch);
  $('ytQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ytSearch(); } });
  /* Admin: the controls stay hidden until the password set on the screen is given */
  function setAdmin(on) {
    R.admin = on;
    $('adminCtl').hidden = !on; $('tabAdmin').hidden = !on;
    $('adminBox').hidden = on;
    if (!on && !$('tab-admin').hidden) showTab('songs');
    if (R.state) renderState();
  }
  $('adminShow').addEventListener('click', () => { $('adminRow').hidden = false; $('adminShow').hidden = true; $('adminPw').focus(); });
  const unlock = () => { const pw = $('adminPw').value; if (!pw) return; if (send({ c: 'admin', pw })) { $('adminPw').value = ''; } };
  $('adminGo').addEventListener('click', unlock);
  $('adminPw').addEventListener('keydown', (e) => { if (e.key === 'Enter') unlock(); });
  $('adminLock').addEventListener('click', () => { store.set('admin', ''); send({ c: 'lock' }, true); setAdmin(false); $('adminRow').hidden = true; $('adminShow').hidden = false; note('Locked. The controls are hidden on this phone.'); });
  $('ytSend').addEventListener('click', () => {
    const url = $('ytUrl').value.trim();
    if (!url) { note('Paste the YouTube link first.', true); return; }
    if (withNick({ c: 'yt', url, title: $('ytTitle').value.trim(), artist: '' })) { $('ytUrl').value = ''; $('ytTitle').value = ''; }
  });
  $('msgSend').addEventListener('click', () => {
    const text = $('msg').value.trim();
    if (text && send({ c: 'msg', text })) { $('msg').value = ''; note('Sent to the screen.'); }
  });
  /* The Drive folder link and key go from this phone to the screen, so nobody has to type them with a TV remote. */
  const savedDrive = () => { try { const d = JSON.parse(localStorage.getItem('encore.drive') || '{}'); return d && d.link && d.key ? d : null; } catch (e) { return null; } };
  function renderDriveBox() {
    const d = savedDrive();
    $('drvFields').hidden = !!d;
    $('drvNote').textContent = d ? 'This phone is already set up. Send the same folder to the screen, then press Allow there.'
      : 'Paste your folder link and Google key here once. They are saved on this phone and sent to the screen, so you never type them on the TV.';
    $('drvSend').textContent = d ? 'Send my Drive setup to the screen' : 'Save and send to the screen';
  }
  $('drvSend').addEventListener('click', () => {
    let d = savedDrive();
    if (!d) {
      const link = $('drvLink').value.trim(), key = $('drvKey').value.trim();
      if (!/\/folders\/[\w-]{10,}/.test(link)) { note('Paste the folder link from Google Drive (Share, then Copy link).', true); return; }
      if (!/^[\w-]{20,200}$/.test(key)) { note('Paste the Google key. It is one long line of letters and numbers.', true); return; }
      d = { link, key };
      try { localStorage.setItem('encore.drive', JSON.stringify(d)); } catch (e) {}
      $('drvLink').value = ''; $('drvKey').value = ''; renderDriveBox();
    }
    if (send({ c: 'drive', link: d.link, key: d.key })) note('Sent. Press Allow on the screen.');
  });
  renderDriveBox();
  $('leave').addEventListener('click', () => { store.set('code', ''); try { history.replaceState(null, '', location.pathname); } catch (e) {} fail(''); $('code').value = ''; });

  const first = clean(location.hash.slice(1)) || clean(store.get('code'));
  if (first.length === 8) { $('code').value = first.slice(0, 4) + '-' + first.slice(4); connect(first); }
  window.addEventListener('hashchange', () => {                           // a new QR code scanned while this page is open
    const c = clean(location.hash.slice(1));
    if (c.length === 8 && c !== R.code) { $('code').value = c.slice(0, 4) + '-' + c.slice(4); connect(c); }
  });
  const wake = () => {                                                   // back from another app or a locked screen: link up again at once
    if (document.visibilityState !== 'visible' || !R.wanted || (R.conn && R.conn.open)) return;
    if (R.mode === 'relay') { if (!Relay.line || !Relay.line.ready) { relayLost(); Relay.join(); } else refresh(); return; }
    R.tries = 0; R.startAt = Date.now(); if (!Relay.token) Relay.join(); open();
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  $('buildNo').textContent = $('buildNo2').textContent = 'Version ' + BUILD;
  setAdmin(false); renderYt();
  if ('serviceWorker' in navigator) {                                   // so this page also picks up new versions at once
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').catch(() => {});
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !reloaded) { reloaded = true; location.reload(); } });
  }
  window.EncoreRemote = R;
})();
