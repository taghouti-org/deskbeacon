const $ = (id) => document.getElementById(id);
const pad = (n) => '#' + String(n).padStart(3, '0');
const LABELS = { waiting: 'Waiting', blocked: 'Blocked' };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Rows to flash because a phone just buzzed about them.
const flashing = new Set();
window.board.onIncoming((id, kind) => {
  if (kind !== 'buzz') return;
  flashing.add(id);
  if (last) render(last);
  setTimeout(() => flashing.delete(id), 4000);
});
let known = null; // task ids already shown, to highlight the ones that just arrived
function render(state) {
  $('teamTitle').textContent = `${String(state.teamName || 'Team').toUpperCase()} · QUEUE`;
  const dnd = state.availability === 'dnd';
  $('presence').classList.toggle('dnd', dnd);
  $('presenceText').textContent = dnd ? 'Do not disturb' : 'Available';
  $('message').textContent = state.message || '';

  // Tickets are numbers only; their "title" is the kind of request, if any.
  const tickets = state.queueMode === 'tickets';
  const typeName = (task) => ((state.types || []).find((t) => t.id === task.type) || {}).name || '';
  const what = (task) => task.title || typeName(task) || (tickets ? 'Ticket' : '');
  const estimating = !!(state.estimates && state.estimates.enabled);
  const times = window.queueEta.estimate(state.tasks, { ...(state.estimates || {}), types: state.types || [] }, Date.now());

  const current = state.tasks.find((t) => t.status === 'in_progress');
  $('now').classList.toggle('idle', !current);
  $('nowEyebrow').textContent = tickets ? 'Now serving' : 'Now working on';
  $('joinTitle').textContent = tickets ? 'Scan to take a ticket' : 'Scan to add a task';
  $('nowNumber').textContent = current ? pad(current.number) : '—';
  $('miniNow').textContent = current ? pad(current.number) : '—';
  $('nowTitle').textContent = current ? what(current) : tickets ? 'No ticket being served' : 'No task in progress';
  const left = current && estimating && times[current.id] ? window.queueEta.label(times[current.id].left) : '';
  $('nowWho').textContent = [
    current && current.requester ? 'For ' + current.requester : '',
    left ? (left === 'any moment' ? 'Finishing any moment' : left + ' left') : '',
  ].filter(Boolean).join(' · ');

  const pending = state.tasks.filter((t) => t.status === 'waiting' || t.status === 'blocked');
  $('count').textContent = pending.filter((t) => t.status === 'waiting').length;
  $('miniCount').textContent = $('count').textContent;

  const list = $('queue');
  list.replaceChildren();
  if (pending.length === 0) {
    list.append(el('li', 'empty', 'The queue is empty'));
  }
  for (const task of pending) {
    const li = el('li', 'status-' + task.status + ((known && !known.has(task.id)) || flashing.has(task.id) ? ' fresh' : ''));
    const text = el('div');
    text.style.minWidth = '0';
    text.append(el('div', 'title', what(task)));
    if (task.requester) text.append(el('div', 'who', task.requester));
    const wait = estimating && task.status === 'waiting' && times[task.id];
    li.append(el('div', 'num', pad(task.number)), text,
      wait ? el('div', 'eta', window.queueEta.label(wait.wait)) : el('div', 'badge', LABELS[task.status]));
    list.append(li);
  }
  known = new Set(state.tasks.map((t) => t.id));
  // Hide the rows that do not fit and say how many are left.
  const more = $('more');
  more.hidden = true;
  let hidden = 0;
  if (list.scrollHeight > list.clientHeight + 1) {
    more.hidden = false; // reserve its room before measuring
    more.textContent = '+ 0 more';
    const limit = list.getBoundingClientRect().bottom;
    while (list.lastElementChild && list.children.length > 1 &&
           list.lastElementChild.getBoundingClientRect().bottom > limit + 1) {
      list.lastElementChild.remove();
      hidden++;
    }
    more.textContent = `+ ${hidden} more`;
    more.hidden = hidden === 0;
  }
}

// ---------- QR code + rotating access code ----------
let remote = null;
function renderRemote() {
  const show = !!(remote && remote.enabled && remote.online && remote.qr);
  $('join').hidden = !show;
  $('presence').classList.toggle('joinable', show);
  if (!show) return;
  if ($('qr').src !== remote.qr) $('qr').src = remote.qr;
  $('joinUrl').textContent = remote.url.replace(/^https?:\/\//, '');
  $('joinCode').textContent = remote.code.slice(0, 3) + ' ' + remote.code.slice(3);
  const left = Math.max(0, remote.expiresAt - Date.now());
  const s = Math.ceil(left / 1000);
  $('joinLeft').textContent = `New code in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  $('joinBar').style.transform = `scaleX(${Math.min(1, left / remote.rotateMs)})`;
}
window.board.onRemote((status) => { remote = status; renderRemote(); });
window.board.getRemote().then((status) => { remote = status; renderRemote(); });

function tick() {
  $('clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  renderRemote();
}
tick();
setInterval(tick, 1000);

let last = null;
// ---------- mirroring another monitor ----------
let mirrorKey = '';
let mirrorStream = null;
function stopMirror() {
  if (mirrorStream) mirrorStream.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  mirrorStream = null;
  $('mirrorVideo').srcObject = null;
  document.body.classList.remove('mirroring');
  strokes = []; // drawings belong to the mirroring session
  current = null;
  redrawInk();
}
async function syncMirror(state) {
  const m = state.mirror || {};
  const key = m.enabled && m.sourceId ? m.sourceId : '';
  if (key === mirrorKey) return;
  mirrorKey = key;
  stopMirror();
  if (!key) return render(state); // back to the queue, laid out again
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: key, maxWidth: 4096, maxHeight: 2304, maxFrameRate: 30 } },
    });
    if (mirrorKey !== key) return stream.getTracks().forEach((t) => t.stop()); // changed meanwhile
    mirrorStream = stream;
    stream.getVideoTracks()[0].onended = () => window.board.mirrorFailed('The mirrored screen is no longer available');
    $('mirrorVideo').srcObject = stream;
    document.body.classList.add('mirroring');
  } catch (err) {
    mirrorKey = '';
    window.board.mirrorFailed(String((err && err.message) || err));
  }
}

// ---------- pen strokes drawn over the mirrored screen ----------
// Points are kept as 0..1 of the mirrored monitor, so they stay in place when
// the layout changes (left panel hidden, window resized). A stroke disappears
// 5 seconds after its last point, fading out at the end.
const INK_LIFE = 5000;
const INK_FADE = 600;
let current = null; // stroke being drawn
let strokes = []; // [{ points: [{x, y}], at: time of the last point }]
const ink = $('ink');
// Where the picture really is inside the video element (it is letterboxed).
function pictureBox() {
  const v = $('mirrorVideo');
  const W = v.clientWidth, H = v.clientHeight;
  if (!v.videoWidth || !W) return null;
  const k = Math.min(W / v.videoWidth, H / v.videoHeight);
  const w = v.videoWidth * k, h = v.videoHeight * k;
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}
function inkStyle(g) {
  const dpr = window.devicePixelRatio || 1;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.lineWidth = Math.max(3, ink.clientHeight / 220);
  g.lineCap = g.lineJoin = 'round';
  g.strokeStyle = '#ff2d7a';
  g.shadowColor = 'rgba(0, 0, 0, 0.55)';
  g.shadowBlur = 4;
}
function segment(g, box, a, b) {
  g.beginPath();
  g.moveTo(box.x + a.x * box.w, box.y + a.y * box.h);
  g.lineTo(box.x + b.x * box.w, box.y + b.y * box.h);
  g.stroke();
}
function redrawInk() {
  const dpr = window.devicePixelRatio || 1;
  ink.width = Math.round(ink.clientWidth * dpr);
  ink.height = Math.round(ink.clientHeight * dpr);
  const box = pictureBox();
  if (!box) return;
  const g = ink.getContext('2d');
  inkStyle(g);
  const now = Date.now();
  for (const s of strokes) {
    g.globalAlpha = Math.max(0, Math.min(1, (INK_LIFE - (now - s.at)) / INK_FADE));
    for (let i = 1; i < s.points.length; i++) segment(g, box, s.points[i - 1], s.points[i]);
  }
  g.globalAlpha = 1;
}
// Drop strokes that are older than 5 seconds; repaint while one is fading.
setInterval(() => {
  if (!strokes.length) return;
  const now = Date.now();
  const fading = strokes.some((s) => now - s.at > INK_LIFE - INK_FADE);
  strokes = strokes.filter((s) => now - s.at < INK_LIFE);
  if (fading) redrawInk();
}, 60);
window.board.onInk((e) => {
  if (e.type === 'clear') { strokes = []; current = null; return redrawInk(); }
  if (!document.body.classList.contains('mirroring')) return;
  if (e.type === 'start') { current = { points: [{ x: e.x, y: e.y }], at: Date.now() }; strokes.push(current); return; }
  if (e.type === 'end') { current = null; return; }
  const s = current;
  if (e.type !== 'point' || !s) return;
  const p = { x: e.x, y: e.y };
  const box = pictureBox();
  if (box) {
    if (ink.width === 0) redrawInk();
    const g = ink.getContext('2d');
    inkStyle(g);
    segment(g, box, s.points[s.points.length - 1], p);
  }
  s.points.push(p);
  s.at = Date.now();
});
window.addEventListener('resize', redrawInk);
$('mirrorVideo').addEventListener('loadedmetadata', redrawInk);

// Estimated times move on even when nothing else changes.
setInterval(() => { if (last && last.estimates && last.estimates.enabled && !document.body.classList.contains('no-queue')) render(last); }, 20000);

const update = (state) => {
  last = state;
  render(state);
  const noQueue = state.queueEnabled === false;
  if (document.body.classList.contains('no-queue') !== noQueue) {
    document.body.classList.toggle('no-queue', noQueue);
    if (!noQueue) render(state); // lay the queue out again now that it is visible
    redrawInk();
  }
  const full = !!state.mirrorFull;
  if (document.body.classList.contains('full') !== full) {
    document.body.classList.toggle('full', full);
    redrawInk();
  }
  syncMirror(state);
};
window.board.onState(update);
window.board.getState().then(update);
window.addEventListener('resize', () => last && render(last));
