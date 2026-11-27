// Deskbeacon — public queue API, run by nginx's njs module.
//
// The Deskbeacon desktop app is the source of truth. It pushes the public
// queue state and the currently valid access codes here (signed with its
// private key; nginx only holds the public key), and collects the tasks people
// submitted from the web page. Everything is kept in memory in a shared dict:
// a pod restart only loses submissions the desktop has not collected yet.
import cr from 'crypto';

const MAX_INBOX = 100;
const MAX_LOGO = 400000; // custom logo, as a PNG data URL
const ONLINE_MS = 20000; // desktop considered offline after this much silence
const CLOCK_SKEW_MS = 120000;

function store() {
  return ngx.shared.queue;
}

function send(r, status, body) {
  r.headersOut['Content-Type'] = 'application/json';
  r.headersOut['Cache-Control'] = 'no-store';
  r.return(status, JSON.stringify(body));
}

function readJson(r) {
  try {
    const value = JSON.parse(r.requestText || '');
    return value && typeof value === 'object' ? value : null;
  } catch (e) {
    return null;
  }
}

function randomHex(bytes) {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('hex');
}

function text(value, max) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, max);
}

// ---------- access ----------
// Access codes pushed by the desktop that have not expired yet.
function validCodes() {
  let codes = [];
  try {
    codes = JSON.parse(store().get('codes') || '[]');
  } catch (e) { /* none */ }
  const now = Date.now();
  return codes.filter(function (c) {
    return c && typeof c.code === 'string' && c.code.length >= 6 && c.exp > now;
  });
}

function sessionKey() {
  const d = store();
  let key = d.get('session_key');
  if (!key) {
    d.add('session_key', randomHex(32));
    key = d.get('session_key');
  }
  return key;
}

// A session is tied to the access code it was opened with: as soon as that
// code rotates out, every phone signed in with it is refused.
function tokenFor(code) {
  return cr.createHmac('sha256', sessionKey()).update('session:' + code).digest('hex');
}

function sessionOk(r) {
  const m = /^Bearer ([0-9a-f]{64})$/.exec(r.headersIn['Authorization'] || '');
  if (!m) return false;
  const codes = validCodes();
  for (let i = 0; i < codes.length; i++) {
    if (tokenFor(codes[i].code) === m[1]) return true;
  }
  return false;
}

// The team turned phone access off from the desktop app.
function closed() {
  return store().get('closed') === '1';
}

// The only thing anyone can read without a valid code: is the queue open?
// Name, colours and logo version chosen in the desktop app.
function brandInfo() {
  const d = store();
  let colors = {};
  try {
    colors = JSON.parse(d.get('colors') || '{}');
  } catch (e) { /* defaults */ }
  return {
    team: d.get('team') || '',
    colors: colors,
    logo: d.get('logo') ? d.get('logo_version') || '' : '', // '' means: use the built-in logo
  };
}

function status(r) {
  const info = brandInfo();
  info.closed = closed();
  send(r, 200, info);
}

// The custom logo, when the desktop app sent one.
function logo(r) {
  const data = store().get('logo');
  if (!data) return r.return(404);
  r.headersOut['Content-Type'] = 'image/png';
  r.headersOut['Cache-Control'] = 'public, max-age=300';
  r.return(200, Buffer.from(data, 'base64'));
}

function desktopOnline() {
  return Date.now() - Number(store().get('seen') || 0) < ONLINE_MS;
}

// ---------- desktop -> server ----------
async function verifyDesktop(r, body) {
  const parts = String(r.variables.queue_public_key || '').split('.');
  const x = parts[0];
  const y = parts[1];
  const sig = r.headersIn['X-Signature'];
  if (!x || !y || !sig) return false;
  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', x: x, y: y },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      Buffer.from(sig, 'base64'),
      Buffer.from(body)
    );
  } catch (e) {
    r.error('queue: signature check failed: ' + e);
    return false;
  }
}

function inboxItems() {
  const out = [];
  const items = store().items(MAX_INBOX + 50);
  for (let i = 0; i < items.length; i++) {
    if (items[i][0].indexOf('inbox:') === 0) {
      try {
        out.push(JSON.parse(items[i][1]));
      } catch (e) { /* skip */ }
    }
  }
  out.sort(function (a, b) { return a.createdAt - b.createdAt; });
  return out;
}

async function sync(r) {
  if (r.method !== 'POST') return send(r, 405, { error: 'method' });
  const body = r.requestText || '';
  if (!(await verifyDesktop(r, body))) return send(r, 401, { error: 'signature' });
  const p = readJson(r);
  if (!p || typeof p.ts !== 'number') return send(r, 400, { error: 'body' });

  const now = Date.now();
  const d = store();
  if (Math.abs(now - p.ts) > CLOCK_SKEW_MS) return send(r, 401, { error: 'clock', serverTime: now });
  if (p.ts <= Number(d.get('last_ts') || 0)) return send(r, 409, { error: 'replay' });
  d.set('last_ts', String(p.ts));
  d.set('seen', String(now));
  d.set('closed', p.closed ? '1' : '0');
  // Name, colours and logo chosen in the desktop app.
  const brand = p.brand && typeof p.brand === 'object' ? p.brand : {};
  const colors = {};
  const given = brand.colors && typeof brand.colors === 'object' ? brand.colors : {};
  ['accent', 'available', 'busy', 'highlight', 'background'].forEach(function (key) {
    if (/^#[0-9a-f]{6}$/i.test(String(given[key] || ''))) colors[key] = String(given[key]);
  });
  d.set('team', text(brand.team, 40));
  d.set('colors', JSON.stringify(colors));
  const version = /^\d{1,16}$/.test(String(brand.logoVersion || '')) && Number(brand.logoVersion) > 0 ? String(brand.logoVersion) : '';
  if (!version) {
    d.delete('logo');
    d.set('logo_version', '');
  } else if (typeof p.logo === 'string' && /^data:image\/png;base64,[A-Za-z0-9+\/=]+$/.test(p.logo) && p.logo.length <= MAX_LOGO) {
    try {
      d.set('logo', p.logo.slice(22));
      d.set('logo_version', version);
    } catch (e) { /* too big for the zone: keep the default logo */ }
  }
  d.set('state', JSON.stringify(p.state || {}));
  d.set('codes', JSON.stringify(Array.isArray(p.codes) ? p.codes.slice(0, 4) : []));

  const ack = Array.isArray(p.ack) ? p.ack : [];
  for (let i = 0; i < ack.length && i < 500; i++) {
    if (/^[0-9a-f]{16}$/.test(ack[i])) d.delete('inbox:' + ack[i]);
  }
  // The app sends the logo again when this is not the version it has.
  send(r, 200, { inbox: inboxItems(), serverTime: now, logo: d.get('logo') ? d.get('logo_version') || '' : '' });
}

// ---------- visitors ----------
function login(r) {
  if (r.method !== 'POST') return send(r, 405, { error: 'method' });
  const p = readJson(r) || {};
  const code = String(p.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (closed()) return send(r, 403, { error: 'closed' });
  if (!desktopOnline()) return send(r, 503, { error: 'offline' });

  const codes = validCodes();
  for (let i = 0; i < codes.length; i++) {
    if (codes[i].code === code) return send(r, 200, { token: tokenFor(code) });
  }
  send(r, 401, { error: 'code' });
}

function state(r) {
  if (closed()) return send(r, 403, { error: 'closed' });
  if (!sessionOk(r)) return send(r, 401, { error: 'session' });
  let current = {};
  try {
    current = JSON.parse(store().get('state') || '{}');
  } catch (e) { /* empty */ }
  send(r, 200, { online: desktopOnline(), state: current, brand: brandInfo() });
}

// A browser push subscription sent along with a task, so the desktop can
// notify that phone later. Only real push services are accepted: the desktop
// will call this URL.
function pushSubscription(p) {
  if (!p || typeof p !== 'object' || !p.keys || typeof p.keys !== 'object') return undefined;
  const endpoint = String(p.endpoint || '');
  const auth = String(p.keys.auth || '');
  const p256dh = String(p.keys.p256dh || '');
  if (endpoint.length > 1000) return undefined;
  if (!/^https:\/\/([a-z0-9-]+\.)*(googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)\/[\x21-\x7e]+$/.test(endpoint)) return undefined;
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(auth) || !/^[A-Za-z0-9_-]{80,100}$/.test(p256dh)) return undefined;
  return { endpoint: endpoint, keys: { auth: auth, p256dh: p256dh } };
}

function addTask(r) {
  if (r.method !== 'POST') return send(r, 405, { error: 'method' });
  if (closed()) return send(r, 403, { error: 'closed' });
  if (!sessionOk(r)) return send(r, 401, { error: 'session' });
  if (!desktopOnline()) return send(r, 503, { error: 'offline' });
  const p = readJson(r) || {};
  let current = {};
  try {
    current = JSON.parse(store().get('state') || '{}');
  } catch (e) { /* empty */ }
  // Ticket mode: a number only, with one of the published types (if any).
  const tickets = current.mode === 'tickets';
  const title = tickets ? '' : text(p.title, 140);
  if (!title && !tickets) return send(r, 400, { error: 'title' });
  let type;
  const types = Array.isArray(current.types) ? current.types : [];
  for (let i = 0; i < types.length; i++) {
    if (types[i].id === p.type) type = types[i].id;
  }
  if (tickets && types.length && !type) return send(r, 400, { error: 'type' });
  if (inboxItems().length >= MAX_INBOX) return send(r, 429, { error: 'full' });

  const item = {
    id: randomHex(8),
    title: title,
    requester: tickets ? '' : text(p.requester, 60),
    type: type,
    push: pushSubscription(p.push),
    createdAt: Date.now(),
  };
  try {
    store().set('inbox:' + item.id, JSON.stringify(item));
  } catch (e) {
    return send(r, 507, { error: 'full' });
  }
  send(r, 201, { id: item.id });
}

// A visitor nudges the team about a request already in the queue. It reaches
// the desktop like a submitted task; at most one per request per minute, and
// none while the team is on "do not disturb".
function buzz(r) {
  if (r.method !== 'POST') return send(r, 405, { error: 'method' });
  if (closed()) return send(r, 403, { error: 'closed' });
  if (!sessionOk(r)) return send(r, 401, { error: 'session' });
  if (!desktopOnline()) return send(r, 503, { error: 'offline' });
  const p = readJson(r) || {};
  const ref = String(p.ref || '');
  if (!/^[0-9a-f]{16}$/.test(ref)) return send(r, 400, { error: 'ref' });

  const d = store();
  let current = {};
  try {
    current = JSON.parse(d.get('state') || '{}');
  } catch (e) { /* empty */ }
  if (current.availability === 'dnd') return send(r, 409, { error: 'dnd' });
  const tasks = Array.isArray(current.tasks) ? current.tasks : [];
  let known = false;
  for (let i = 0; i < tasks.length; i++) {
    if (tasks[i].ref === ref && tasks[i].status !== 'done') known = true;
  }
  if (!known) return send(r, 404, { error: 'task' });

  const now = Date.now();
  if (now - Number(d.get('buzzed:' + ref) || 0) < 60000) return send(r, 429, { error: 'wait' });
  if (inboxItems().length >= MAX_INBOX) return send(r, 429, { error: 'full' });
  d.set('buzzed:' + ref, String(now));
  const item = { id: randomHex(8), kind: 'buzz', ref: ref, createdAt: now };
  d.set('inbox:' + item.id, JSON.stringify(item));
  send(r, 201, { ok: true });
}

export default { sync, login, state, addTask, status, buzz, logo };
