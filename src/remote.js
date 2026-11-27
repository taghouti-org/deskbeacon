// Link between this desktop app and the public queue page (see chart/).
//
// The desktop stays the source of truth: every few seconds it pushes the
// public view of the queue plus the currently valid access codes, and pulls
// the tasks people submitted from their phones. Requests are signed with a
// private key that never leaves this machine; the server only has the public
// key.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_LOGO = 400000; // largest logo (as a data URL) sent to the phone page
const SYNC_MS = 3000;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
const CODE_LENGTH = 6;

function loadOrCreateKey(dir) {
  const file = path.join(dir, 'remote-key.json');
  try {
    const jwk = JSON.parse(fs.readFileSync(file, 'utf8')).private;
    return crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  } catch {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ private: privateKey.export({ format: 'jwk' }) }), { mode: 0o600 });
    return privateKey;
  }
}

function publicKeyOf(privateKey) {
  const { x, y } = crypto.createPublicKey(privateKey).export({ format: 'jwk' });
  return `${x}.${y}`; // the format the server's chart value expects
}

function newCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return code;
}

class Remote {
  // options: dir, getConfig() -> {enabled, url}, getPublicState(), onInbox(item) , isProcessed(id), onChange(status)
  constructor(options) {
    this.o = options;
    this.key = loadOrCreateKey(options.dir);
    this.publicKey = publicKeyOf(this.key);
    this.current = null; // {code, rotatesAt}
    this.online = false;
    this.error = '';
    this.ack = [];
    this.clockOffset = 0;
    this.lastTs = 0;
    this.busy = false;
    this.qr = '';
    this.timer = null;
    this.serverLogo = null; // logo version the server holds
  }

  start() {
    this.rotate();
    this.timer = setInterval(() => this.tick(), 1000);
    this.tick();
  }

  stop() {
    clearInterval(this.timer);
  }

  // How long an access code lives (set in the console).
  rotateMs() {
    const minutes = Number(this.o.getConfig().rotateMinutes) || 5;
    return Math.max(1, Math.min(120, minutes)) * 60 * 1000;
  }

  link() {
    const { url } = this.o.getConfig();
    return `${String(url || '').replace(/\/+$/, '')}/#${this.current.code}`;
  }

  rotate() {
    this.current = { code: newCode(), rotatesAt: Date.now() + this.rotateMs() };
    this.lastSync = 0; // push the new code right away
    this.qr = '';
    let QRCode;
    try {
      QRCode = require('qrcode');
    } catch {
      return this.emit();
    }
    const code = this.current.code;
    QRCode.toString(this.link(), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
      .then((svg) => {
        if (this.current.code !== code) return;
        this.qr = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
        this.emit();
      })
      .catch(() => {});
    this.emit();
  }

  // Called when the URL changes so the QR code points at the new address.
  refresh() {
    this.rotate();
  }

  status() {
    const { enabled, url } = this.o.getConfig();
    return {
      enabled: !!enabled,
      url,
      online: this.online, // the server heard from us (also while phone access is off)
      error: this.error,
      code: this.current.code,
      expiresAt: this.current.rotatesAt,
      rotateMs: this.rotateMs(),
      link: this.link(),
      qr: this.qr,
      publicKey: this.publicKey,
    };
  }

  emit() {
    this.o.onChange(this.status());
  }

  tick() {
    const now = Date.now();
    if (now >= this.current.rotatesAt) this.rotate();
    if (!this.o.getConfig().url) {
      // No server configured: nothing to talk to.
      if (this.online || this.error) {
        this.online = false;
        this.error = '';
        this.emit();
      }
      return;
    }
    // Keeps syncing while phone access is off, to tell the server it is closed.
    if (!this.busy && now - this.lastSync >= SYNC_MS) this.sync();
  }

  // Push now instead of waiting for the next tick (state just changed).
  poke() {
    this.lastSync = 0;
  }

  async sync() {
    this.busy = true;
    this.lastSync = Date.now();
    const before = `${this.online}|${this.error}`;
    try {
      const { url, enabled, brand, logo } = this.o.getConfig();
      // The logo travels only when the server does not have this version yet.
      const logoVersion = String((brand && brand.logoVersion) || '');
      const sendLogo = logoVersion && this.serverLogo !== logoVersion && logo && logo.length <= MAX_LOGO ? logo : undefined;
      const ts = Math.max(Date.now() + this.clockOffset, this.lastTs + 1);
      this.lastTs = ts;
      // Only the current code: once it rotates, everyone signed in with the
      // old one is refused by the server.
      const codes = [{ code: this.current.code, exp: this.current.rotatesAt + this.clockOffset }];
      const sentAck = this.ack;
      // Phone access turned off: publish nothing, no code is valid, and phones
      // are shown the "remote requests are denied" screen.
      const body = JSON.stringify(
        enabled
          ? { ts, brand, logo: sendLogo, state: this.o.getPublicState(), codes, ack: sentAck }
          : { ts, brand, logo: sendLogo, closed: true, state: {}, codes: [], ack: sentAck }
      );
      const signature = crypto
        .sign('sha256', Buffer.from(body), { key: this.key, dsaEncoding: 'ieee-p1363' })
        .toString('base64');

      const res = await fetch(`${String(url).replace(/\/+$/, '')}/queue/api/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Signature': signature },
        body,
        signal: AbortSignal.timeout(8000),
      });
      const data = await res.json().catch(() => ({}));
      if (typeof data.serverTime === 'number' && res.status === 401 && data.error === 'clock') {
        // This machine's clock is off: follow the server's and retry next tick.
        this.clockOffset = data.serverTime - Date.now();
        this.lastSync = 0;
        throw new Error('Adjusting to the server clock…');
      }
      if (res.status === 401) throw new Error('The server rejected this app’s key');
      if (!res.ok) throw new Error(`Server answered ${res.status}`);

      this.serverLogo = typeof data.logo === 'string' ? data.logo : '';
      const inbox = Array.isArray(data.inbox) ? data.inbox : [];
      for (const item of inbox) {
        if (item && typeof item.id === 'string' && !this.o.isProcessed(item.id)) this.o.onInbox(item);
      }
      // Acknowledge on the next push so the server can forget them.
      this.ack = inbox.map((i) => i.id).filter((id) => typeof id === 'string');
      if (this.ack.length) this.lastSync = 0;
      this.online = true;
      this.error = '';
    } catch (err) {
      this.online = false;
      this.error = err.name === 'TimeoutError' ? 'Server did not answer' : err.message || 'Connection failed';
    } finally {
      this.busy = false;
      if (before !== `${this.online}|${this.error}`) this.emit();
    }
  }
}

module.exports = { Remote, loadOrCreateKey, publicKeyOf };
