/* MJN KaraOK: the relay route for the remote.
   When a phone and a screen cannot open a direct line to each other (some routers and devices refuse), they talk
   through a public message service instead. Both sides only ever connect outwards, so no router setting matters.
   Everything sent is encrypted with a key made from the remote code, so the service passes on bytes it cannot read. */
(function () {
  'use strict';
  const URLS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt', 'wss://test.mosquitto.org:8081/mqtt'];
  const te = new TextEncoder(), td = new TextDecoder();

  /* ---- a small MQTT 3.1.1 client: connect, subscribe, publish (no delivery receipts), keep alive ---- */
  function str(s) { const b = te.encode(s), out = new Uint8Array(b.length + 2); out[0] = b.length >> 8; out[1] = b.length & 255; out.set(b, 2); return out; }
  function packet(type, parts) {
    let n = 0; for (const p of parts) n += p.length;
    const len = []; let x = n;
    do { let d = x % 128; x = Math.floor(x / 128); if (x > 0) d |= 128; len.push(d); } while (x > 0);
    const out = new Uint8Array(1 + len.length + n); out[0] = type; out.set(len, 1);
    let at = 1 + len.length; for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }
  class Line {
    constructor(url, on) {
      this.url = url; this.on = on || {}; this.ready = false; this.closed = false; this.buf = new Uint8Array(0); this.pid = 1;
      let ws;
      try { ws = this.ws = new WebSocket(url, 'mqtt'); } catch (e) { setTimeout(() => this.end(), 0); return; }
      ws.binaryType = 'arraybuffer';
      this.giveUp = setTimeout(() => { if (!this.ready) this.close(); }, 8000);
      ws.onopen = () => {
        const id = 'mjnk' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36).slice(-4);
        this.raw(packet(0x10, [str('MQTT'), new Uint8Array([4, 2, 0, 30]), str(id)]));       // clean session, keep alive 30 s
      };
      ws.onmessage = (e) => { if (e.data instanceof ArrayBuffer) this.feed(new Uint8Array(e.data)); };
      ws.onclose = ws.onerror = () => this.end();
    }
    raw(bytes) { try { if (this.ws && this.ws.readyState === 1) { this.ws.send(bytes); return true; } } catch (e) {} return false; }
    feed(chunk) {
      const joined = new Uint8Array(this.buf.length + chunk.length); joined.set(this.buf); joined.set(chunk, this.buf.length); this.buf = joined;
      for (;;) {
        const b = this.buf;
        if (b.length < 2) return;
        let len = 0, mult = 1, i = 1, done = false;
        for (; i < b.length && i < 5; i++) { len += (b[i] & 127) * mult; mult *= 128; if (!(b[i] & 128)) { done = true; i++; break; } }
        if (!done) { if (i >= 5) { this.close(); } return; }
        if (b.length < i + len) return;
        const type = b[0] >> 4, body = b.subarray(i, i + len);
        this.buf = b.slice(i + len);
        if (type === 2) {                                                    // the service said hello
          if (body[1] !== 0) { this.close(); return; }
          clearTimeout(this.giveUp); this.ready = true;
          this.ping = setInterval(() => { if (!this.raw(new Uint8Array([0xC0, 0]))) this.end(); }, 20000);
          if (this.on.open) this.on.open(this);
        } else if (type === 3) {                                             // a message for us
          const tl = (body[0] << 8) | body[1], topic = td.decode(body.subarray(2, 2 + tl));
          let at = 2 + tl; if ((b[0] >> 1) & 3) at += 2;
          if (this.on.msg) { try { this.on.msg(topic, body.slice(at), this); } catch (e) {} }
        }
      }
    }
    sub(topic) { const id = this.pid++ & 0xffff || 1; return this.raw(packet(0x82, [new Uint8Array([id >> 8, id & 255]), str(topic), new Uint8Array([0])])); }
    pub(topic, bytes) { return this.ready && this.raw(packet(0x30, [str(topic), bytes])); }
    close() { try { this.raw(new Uint8Array([0xE0, 0])); if (this.ws) this.ws.close(); } catch (e) {} this.end(); }
    end() {
      if (this.closed) return;
      this.closed = true; this.ready = false; clearInterval(this.ping); clearTimeout(this.giveUp);
      if (this.ws) { this.ws.onclose = this.ws.onerror = this.ws.onmessage = null; try { this.ws.close(); } catch (e) {} }
      if (this.on.close) this.on.close(this);
    }
  }

  /* ---- the lock: a meeting place and a key, both made from the remote code ---- */
  async function lock(code) {
    code = String(code || '').toUpperCase();
    const base = await crypto.subtle.importKey('raw', te.encode(code), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: te.encode('mjn-karaok-remote-v1'), iterations: 60000 }, base, 384));
    const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
    const topic = 'mjnk/' + Array.from(bits.slice(32, 44), (b) => b.toString(16).padStart(2, '0')).join('');
    return {
      topic,
      async seal(obj) {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const box = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(obj))));
        const out = new Uint8Array(12 + box.length); out.set(iv); out.set(box, 12); return out;
      },
      async open(bytes) {
        try { return JSON.parse(td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12)))); }
        catch (e) { return null; }                                           // not ours, or damaged: ignore it
      },
    };
  }
  const ok = !!(window.WebSocket && window.crypto && crypto.subtle);
  window.EncoreRelay = { ok, Line, lock, urls: () => (Array.isArray(window.ENCORE_RELAY) ? window.ENCORE_RELAY : URLS) };
})();
