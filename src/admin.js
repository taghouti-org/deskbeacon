const $ = (id) => document.getElementById(id);
const act = (type, payload) => window.board.action({ type, ...payload });
const pad = (n) => '#' + String(n).padStart(3, '0');
const STATUS = { waiting: 'Waiting', in_progress: 'In progress', blocked: 'Blocked', done: 'Done' };

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
function statusSelect(value) {
  const select = el('select');
  for (const [key, label] of Object.entries(STATUS)) {
    select.append(el('option', { value: key, textContent: label, selected: key === value }));
  }
  return select;
}

$('newStatus').replaceWith(Object.assign(statusSelect('waiting'), { id: 'newStatus' }));

// ---------- tasks ----------
let dragId = null; // task being dragged
function renderTasks(state) {
  const count = (s) => state.tasks.filter((t) => t.status === s).length;
  $('stats').replaceChildren(
    el('b', { textContent: count('waiting') }), ' waiting · ',
    el('b', { textContent: count('in_progress') }), ' in progress · ',
    el('b', { textContent: count('blocked') }), ' blocked · ',
    el('b', { textContent: count('done') }), ' done',
  );
  $('clearDone').disabled = count('done') === 0;
  $('next').disabled = count('waiting') + count('in_progress') === 0;

  if (dragId) return; // rebuilt when the drag ends
  // Do not rebuild rows while the user is typing in one of them.
  const focused = document.activeElement;
  if (focused && focused.closest('.task') && focused.tagName === 'INPUT') return;

  const list = $('tasks');
  list.replaceChildren();
  if (state.tasks.length === 0) {
    list.append(el('div', { className: 'empty', textContent: 'No tasks yet — add the first one above.' }));
    return;
  }
  state.tasks.forEach((task, i) => {
    const title = el('input', { type: 'text', className: 'title', value: task.title, maxLength: 140 });
    const requester = el('input', { type: 'text', value: task.requester || '', maxLength: 60, placeholder: 'Requester' });
    title.onchange = () => act('updateTask', { id: task.id, title: title.value });
    requester.onchange = () => act('updateTask', { id: task.id, requester: requester.value });
    for (const input of [title, requester]) {
      input.onkeydown = (e) => { if (e.key === 'Enter') input.blur(); };
      input.onblur = () => setTimeout(() => last && renderTasks(last));
    }

    const select = statusSelect(task.status);
    select.onchange = () => act('setStatus', { id: task.id, status: select.value });

    const up = el('button', { textContent: '↑', title: 'Move up', disabled: i === 0 });
    const down = el('button', { textContent: '↓', title: 'Move down', disabled: i === state.tasks.length - 1 });
    const remove = el('button', { textContent: '✕', title: 'Delete', className: 'danger' });
    up.onclick = () => act('moveTask', { id: task.id, direction: 'up' });
    down.onclick = () => act('moveTask', { id: task.id, direction: 'down' });
    remove.onclick = () => act('removeTask', { id: task.id });

    const buzzed = task.buzzAt && Date.now() - task.buzzAt < 4000;
    const buzz = el('button', { textContent: buzzed ? '✓' : '🔔', title: 'Buzz this person’s phone', className: buzzed ? 'buzzed' : '' });
    buzz.onclick = () => act('buzzTask', { id: task.id });
    if (buzzed) setTimeout(() => last && renderTasks(last), 4100);

    // Drag by the handle to reorder.
    const handle = el('div', { className: 'handle', textContent: '⠿', title: 'Drag to reorder' });
    const row = el('div', { className: 'task status-' + task.status + (fresh.has(task.id) ? ' fresh' : '') },
      handle,
      el('div', {},
        el('div', { className: 'num', textContent: pad(task.number) }),
        ...(task.ref ? [el('span', { className: 'tag', textContent: task.push ? 'PHONE 🔔' : 'PHONE', title: task.push ? 'Added from a phone that receives push notifications' : 'Added from the public page' })] : []),
      ),
      el('div', { className: 'fields' }, title, requester),
      select,
      el('div', { className: 'ops' }, ...(task.ref && task.status !== 'done' ? [buzz] : []), up, down, remove),
    );
    handle.onmousedown = () => { row.draggable = true; };
    handle.onmouseup = () => { row.draggable = false; };
    row.ondragstart = (e) => {
      dragId = task.id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', task.id);
      setTimeout(() => row.classList.add('dragging'));
    };
    row.ondragend = () => { dragId = null; if (last) renderTasks(last); };
    row.ondragover = (e) => {
      if (!dragId || dragId === task.id) return;
      e.preventDefault();
      const box = row.getBoundingClientRect();
      const after = e.clientY > box.top + box.height / 2;
      row.classList.toggle('drop-before', !after);
      row.classList.toggle('drop-after', after);
    };
    row.ondragleave = () => row.classList.remove('drop-before', 'drop-after');
    row.ondrop = (e) => {
      e.preventDefault();
      const id = dragId, after = row.classList.contains('drop-after');
      dragId = null; // let the result of the move render
      if (id && id !== task.id) act('placeTask', { id, targetId: task.id, after });
    };
    list.append(row);
  });
}

$('addForm').onsubmit = (e) => {
  e.preventDefault();
  act('addTask', {
    title: $('newTitle').value,
    requester: $('newRequester').value,
    status: $('newStatus').value,
  });
  $('newTitle').value = '';
  $('newRequester').value = '';
  $('newStatus').value = 'waiting';
  $('newTitle').focus();
};
$('next').onclick = () => act('next');
$('clearDone').onclick = () => act('clearDone');

// ---------- availability ----------
for (const button of $('presence').children) {
  button.onclick = () => act('setAvailability', { availability: button.dataset.value });
}
$('message').oninput = () => act('setMessage', { message: $('message').value });

// ---------- monitors ----------
let displayInfo = { displays: [], activeId: null };
function renderMonitors() {
  const open = last && last.displayOpen;
  $('monitors').replaceChildren(...displayInfo.displays.map((d) => {
    const tags = [d.primary && 'primary', d.internal && 'built-in'].filter(Boolean).join(', ');
    const button = el('button', { className: 'monitor' + (open && d.id === displayInfo.activeId ? ' on' : '') },
      el('span', { className: 'idx', textContent: d.index }),
      el('span', {},
        d.label + (tags ? ` (${tags})` : ''),
        el('small', { textContent: `${d.width}×${d.height} at ${d.x},${d.y}` }),
      ),
    );
    button.onclick = () => act('setDisplay', { displayId: d.id });
    return button;
  }));
  $('toggleBoard').textContent = open ? 'Hide board' : 'Show board';
}
$('toggleBoard').onclick = () => act('setDisplayOpen', { open: !(last && last.displayOpen) });

// ---------- phone access ----------
let remote = null;
function renderRemote() {
  if (!remote) return;
  $('remoteDot').className = 'dot' + (!remote.url ? '' : !remote.online ? ' err' : remote.enabled ? ' on' : '');
  $('remoteText').textContent = !remote.url ? 'Not set up — enter the address of your queue server'
    : !remote.online ? remote.error || 'Connecting…'
    : remote.enabled ? 'Online' : 'Off — phones see “remote requests are denied”';
  $('remoteToggle').disabled = !remote.url;
  $('serverKey').value = remote.publicKey || '';
  const s = Math.max(0, Math.ceil((remote.expiresAt - Date.now()) / 1000));
  $('remoteCode').replaceChildren(
    remote.enabled ? remote.code.slice(0, 3) + ' ' + remote.code.slice(3) : '',
    ...(remote.enabled ? [el('small', { textContent: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` })] : []),
  );
  if (document.activeElement !== $('remoteUrl')) $('remoteUrl').value = remote.url;
  $('remoteToggle').textContent = remote.enabled ? 'Turn off phone access' : 'Turn on phone access';
}
$('notifyToggle').onclick = () => act('setNotify', { on: !(last && last.notify) });

// A phone just added a task: chime and point at it.
let audio = null;
function chime() {
  try {
    audio = audio || new AudioContext();
    [660, 880, 1320].forEach((freq, i) => {
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * 0.15;
      o.frequency.value = freq; o.connect(g); g.connect(audio.destination);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      o.start(t); o.stop(t + 0.4);
    });
  } catch { /* no sound device */ }
}
let fresh = new Set();
window.board.onIncoming((id, kind) => {
  chime();
  if (kind === 'buzz') setTimeout(chime, 600);
  fresh.add(id);
  if (last) renderTasks(last);
  setTimeout(() => { fresh.delete(id); if (last) renderTasks(last); }, 15000);
});

$('copyKey').onclick = () => {
  navigator.clipboard.writeText($('serverKey').value).then(() => {
    $('copyKey').textContent = 'Copied';
    setTimeout(() => { $('copyKey').textContent = 'Copy'; }, 1500);
  });
};
$('remoteToggle').onclick = () => act('setRemote', { enabled: !(remote && remote.enabled) });
$('remoteUrl').onchange = () => act('setRemote', { url: $('remoteUrl').value });
window.board.onRemote((status) => { remote = status; renderRemote(); });
window.board.getRemote().then((status) => { remote = status; renderRemote(); });
setInterval(renderRemote, 1000);

// ---------- mirror a screen on the board ----------
let mirrorSources = [];
function renderMirror() {
  const m = (last && last.mirror) || {};
  $('livePill').hidden = !m.enabled;
  $('mirrorLive').hidden = !m.enabled;
  $('mirrorLabel').textContent = m.label || 'A screen';
  $('mirrorStop').hidden = !m.enabled;
  $('mirrorTools').hidden = $('mirrorTools2').hidden = !m.enabled;
  $('mirrorFull').hidden = !(last && last.queueEnabled); // no side panel to hide when the queue is off
  $('mirrorFull').textContent = last && last.mirrorFull ? 'Show left panel' : 'Hide left panel';
  $('drawToggle').textContent = last && last.draw ? 'Draw mode: on' : 'Draw mode: off';
  $('drawClear').disabled = !(last && last.draw);
  $('drawHint').hidden = !(m.enabled && last && last.draw);
  $('drawHint').textContent = m.displayId
    ? 'Draw: hold Shift and move the mouse on the mirrored screen. Lines disappear after 5 seconds.'
    : 'Drawing is unavailable: this screen could not be matched to a monitor.';
  $('mirrorError').hidden = !m.error;
  $('mirrorError').textContent = m.error ? 'Mirroring stopped: ' + m.error : '';
  const choices = mirrorSources.filter((s) => !s.isBoard); // the board cannot show itself
  $('mirrorSources').replaceChildren(...choices.map((s) => {
    const on = m.enabled && m.sourceId === s.sourceId;
    const b = el('button', { className: 'thumb' + (on ? ' on' : ''), title: on ? 'Being mirrored — click to stop' : 'Show this screen on the board' },
      el('img', { src: s.thumb, alt: '' }),
      el('span', { textContent: s.label }),
      el('small', { textContent: on ? 'LIVE on the board' : s.size }),
    );
    b.onclick = () => act('setMirror', on ? { enabled: false } : { enabled: true, sourceId: s.sourceId, displayId: s.displayId, label: s.label });
    return b;
  }));
  if (!choices.length) $('mirrorSources').append(el('div', { className: 'hint', textContent: 'No other screen to mirror.' }));
}
function loadMirrorSources() {
  window.board.getMirrorSources().then((list) => { mirrorSources = list; renderMirror(); });
}
$('mirrorStop').onclick = () => act('setMirror', { enabled: false });
$('mirrorFull').onclick = () => act('setMirrorFull', { on: !(last && last.mirrorFull) });
$('drawToggle').onclick = () => act('setDraw', { on: !(last && last.draw) });
$('drawClear').onclick = () => act('clearDrawing');
$('mirrorRefresh').onclick = loadMirrorSources;
window.addEventListener('focus', loadMirrorSources);
loadMirrorSources();

// ---------- drop-down shortcut ----------
const KEY_NAMES = { Control: 'Ctrl', Super: 'Super', Return: 'Enter' };
let recording = false;
function renderDropdown(preview) {
  const d = (last && last.dropdown) || { enabled: false, shortcut: '' };
  const keys = (preview !== undefined ? preview : d.shortcut).split('+').filter(Boolean);
  $('dropKeys').className = 'keys' + (recording ? ' recording' : d.enabled ? '' : ' off');
  $('dropKeys').replaceChildren(...keys.map((k) => el('kbd', { textContent: KEY_NAMES[k] || k })));
  if (recording && !keys.length) $('dropKeys').append(el('span', { className: 'hint', textContent: 'Press the new shortcut… (Esc to cancel)' }));
  $('dropRecord').textContent = recording ? 'Cancel' : 'Change shortcut';
  $('dropToggle').textContent = d.enabled ? 'Shortcut: on' : 'Shortcut: off';
  $('dropError').hidden = !d.error;
  $('dropError').textContent = d.error || '';
}
// Electron accelerator for a key press, or '' while only modifiers are held.
function accelerator(e) {
  const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
  const c = e.code;
  let key = '';
  if (/^Key[A-Z]$/.test(c)) key = c.slice(3);
  else if (/^Digit\d$/.test(c)) key = c.slice(5);
  else if (/^F\d{1,2}$/.test(c)) key = c;
  else key = { Space: 'Space', Enter: 'Return', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End',
    PageUp: 'PageUp', PageDown: 'PageDown', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\' }[c] || '';
  return { mods, key, full: key && (mods.length || /^F\d/.test(key)) ? [...mods, key].join('+') : '' };
}
$('dropRecord').onclick = () => { recording = !recording; $('dropRecord').blur(); renderDropdown(recording ? '' : undefined); };
$('dropToggle').onclick = () => act('setDropdown', { enabled: !(last && last.dropdown && last.dropdown.enabled) });
window.addEventListener('keydown', (e) => {
  if (recording) {
    e.preventDefault();
    e.stopPropagation();
    if (e.code === 'Escape') { recording = false; return renderDropdown(); }
    const a = accelerator(e);
    if (!a.full) return renderDropdown(a.mods.join('+')); // still choosing: show the modifiers held
    recording = false;
    act('setDropdown', { shortcut: a.full, enabled: true });
    return;
  }
  // Esc hides the drop-down panel.
  if (e.code === 'Escape' && droppedDown) window.board.consoleHide();
}, true);

// ---------- tabs ----------
for (const tab of $('tabs').children) {
  tab.onclick = () => {
    for (const other of $('tabs').children) {
      other.classList.toggle('on', other === tab);
      $('tab-' + other.dataset.tab).hidden = other !== tab;
    }
  };
}

// ---------- tickets: numbers only, the team presses Next ----------
const typeName = (task) => (((last && last.types) || []).find((t) => t.id === task.type) || {}).name || '';
function renderTickets(state) {
  const tickets = state.queueMode === 'tickets';
  $('tasksView').hidden = tickets;
  $('ticketsView').hidden = !tickets;
  if (!tickets) return;
  const times = window.queueEta.estimate(state.tasks, { ...state.estimates, types: state.types }, Date.now());
  const estimating = state.estimates.enabled;
  const current = state.tasks.find((t) => t.status === 'in_progress');
  const waiting = state.tasks.filter((t) => t.status === 'waiting');

  $('tkNow').textContent = current ? pad(current.number) : '—';
  $('tkNowType').textContent = current ? typeName(current) : 'Nobody is being served';
  const left = current && estimating && times[current.id] ? window.queueEta.label(times[current.id].left) : '';
  $('tkNowTime').textContent = left ? (left === 'any moment' ? 'Over the estimated time' : left + ' left') : '';
  $('tkNext').disabled = !current && !waiting.length;
  $('tkNext').textContent = current && !waiting.length ? 'Finish ▸' : 'Next ▸';
  $('tkStats').replaceChildren(el('b', { textContent: waiting.length }), ' waiting · ', el('b', { textContent: state.served || 0 }), ' served');
  $('tkReset').disabled = state.tasks.length > 0;

  // One button per type, or a single one when there are none.
  const kinds = state.types.length ? state.types : [{ id: undefined, name: 'New ticket' }];
  $('tkIssue').replaceChildren(...kinds.map((type) => {
    const b = el('button', { textContent: '+ ' + type.name });
    b.onclick = () => act('addTicket', { typeId: type.id });
    return b;
  }));

  $('tkList').replaceChildren(...waiting.map((task) => {
    const buzzed = task.buzzAt && Date.now() - task.buzzAt < 4000;
    const buzz = el('button', { textContent: buzzed ? '✓' : '🔔', title: 'Buzz this person’s phone', className: buzzed ? 'buzzed' : '' });
    buzz.onclick = () => act('buzzTask', { id: task.id });
    const remove = el('button', { textContent: '✕', title: 'Remove this ticket (no-show)', className: 'danger' });
    remove.onclick = () => act('removeTask', { id: task.id });
    const wait = estimating && times[task.id] ? window.queueEta.label(times[task.id].wait) : '';
    return el('div', { className: 'ticket' + (fresh.has(task.id) ? ' fresh' : '') },
      el('div', { className: 'num', textContent: pad(task.number) }),
      el('div', {}, typeName(task) || 'Ticket', ...(task.ref ? [' ', el('span', { className: 'tag', textContent: task.push ? 'PHONE 🔔' : 'PHONE' })] : [])),
      el('div', { className: 'eta', textContent: wait }),
      el('div', { className: 'ops' }, ...(task.ref ? [buzz] : []), remove),
    );
  }));
  if (!waiting.length) $('tkList').append(el('div', { className: 'empty', textContent: 'No ticket waiting.' }));
}
$('tkNext').onclick = () => act('next');
$('tkReset').onclick = () => act('resetNumbers');
setInterval(() => { if (last && last.queueMode === 'tickets' && last.estimates.enabled) renderTickets(last); }, 20000);

// ---------- settings: appearance ----------
const COLORS = [
  ['accent', 'Accent', '#3fd8c6'],
  ['available', 'Available', '#4fd69c'],
  ['busy', 'Do not disturb', '#f0506e'],
  ['highlight', 'Highlights', '#f1ead9'],
  ['background', 'Background', '#121828'],
];
$('colors').replaceChildren(...COLORS.map(([key, label]) => {
  const input = el('input', { type: 'color', id: 'color-' + key });
  input.oninput = () => {
    const colors = {};
    for (const [k, , def] of COLORS) {
      const v = $('color-' + k).value.toLowerCase();
      if (v !== def) colors[k] = v;
    }
    act('setBrandColors', { colors });
  };
  return el('label', {}, input, label);
}));
$('colorsReset').onclick = () => act('setBrandColors', { colors: {} });
function renderAppearance(state) {
  for (const [key, , def] of COLORS) {
    const input = $('color-' + key);
    if (document.activeElement !== input) input.value = (state.brand.colors || {})[key] || def;
  }
  $('logoReset').disabled = !state.brand.logoVersion;
}

// A chosen picture becomes a square PNG, plus the small tray icons (plain,
// with an unread count, and with the red "mirroring" dot).
async function useLogo(dataUrl) {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const square = (size) => {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    const w = img.naturalWidth || size, h = img.naturalHeight || size;
    const k = Math.min(size / w, size / h);
    g.drawImage(img, (size - w * k) / 2, (size - h * k) / 2, w * k, h * k);
    return [c, g];
  };
  const tray = {};
  for (const live of [false, true]) {
    for (const label of ['', '1', '2', '3', '4', '5', '6', '7', '8', '9', '9+']) {
      const S = 64, [c, g] = square(S);
      if (label) {
        const r = 17, cx = S - r - 1, cy = r + 1;
        g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fillStyle = '#f0506e'; g.fill();
        g.lineWidth = 3; g.strokeStyle = '#0d1220'; g.stroke();
        g.fillStyle = '#fff'; g.font = `bold ${label.length > 1 ? 19 : 25}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(label, cx, cy + 1);
      }
      if (live) {
        g.beginPath(); g.arc(13, S - 13, 11, 0, Math.PI * 2); g.fillStyle = '#ff2d2d'; g.fill();
        g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke();
      }
      tray[(label === '' ? 'tray' : label === '9+' ? 'tray-many' : 'tray-' + label) + (live ? '-live' : '')] = c.toDataURL('image/png');
    }
  }
  return window.board.setLogo({ logo: square(512)[0].toDataURL('image/png'), tray });
}
$('logoPick').onclick = async () => {
  const picked = await window.board.pickLogo();
  if (!picked) return;
  $('logoHint').className = 'hint' + (picked.error ? ' error' : '');
  if (picked.error) { $('logoHint').textContent = picked.error; return; }
  try {
    await useLogo(picked.dataUrl);
    $('logoHint').textContent = 'Logo updated.';
  } catch {
    $('logoHint').className = 'hint error';
    $('logoHint').textContent = 'That file could not be read as an image.';
  }
};
$('logoReset').onclick = () => window.board.setLogo(null);

// ---------- settings: kind of queue, types, waiting time, phone access ----------
for (const b of $('modeChoice').children) b.onclick = () => act('setQueueMode', { mode: b.dataset.mode });
function saveTypes() {
  act('setTypes', { types: [...$('types').children].filter((row) => row.dataset.type !== undefined).map((row) => ({
    id: row.dataset.type, name: row.querySelector('.name').value, minutes: row.querySelector('.minutes').value,
  })) });
}
function renderSettings(state) {
  for (const b of $('modeChoice').children) b.classList.toggle('on', b.dataset.mode === state.queueMode);
  $('estToggle').textContent = state.estimates.enabled ? 'Estimates: on' : 'Estimates: off';
  $('estToggle').className = state.estimates.enabled ? 'primary' : '';
  if (document.activeElement !== $('estDefault')) $('estDefault').value = state.estimates.defaultMinutes;
  if (document.activeElement !== $('rotateMinutes')) $('rotateMinutes').value = state.remote.rotateMinutes || 5;
  // Do not rebuild the rows while one of them is being edited.
  if ($('types').contains(document.activeElement)) return;
  $('types').replaceChildren(...state.types.map((type) => {
    const name = el('input', { type: 'text', className: 'name', value: type.name, maxLength: 30, placeholder: 'Name' });
    const minutes = el('input', { type: 'number', className: 'minutes', value: type.minutes || '', min: 0, max: 480, placeholder: String(state.estimates.defaultMinutes) });
    const remove = el('button', { textContent: '✕', className: 'danger', title: 'Remove this type' });
    const row = el('div', { className: 'type' }, name, el('label', { className: 'mins' }, minutes, 'min'), remove);
    row.dataset.type = type.id;
    name.onchange = minutes.onchange = saveTypes;
    remove.onclick = () => { row.remove(); saveTypes(); };
    return row;
  }));
  if (!state.types.length) $('types').append(el('div', { className: 'hint', textContent: 'No type yet: people simply take a ticket.' }));
}
$('typeAdd').onclick = () => act('setTypes', { types: [...((last && last.types) || []), { name: 'Service ' + String.fromCharCode(65 + ((last && last.types.length) || 0) % 26), minutes: 0 }] });
$('estToggle').onclick = () => act('setEstimates', { enabled: !(last && last.estimates.enabled) });
$('estDefault').onchange = () => act('setEstimates', { defaultMinutes: $('estDefault').value });
$('rotateMinutes').onchange = () => act('setRotation', { minutes: $('rotateMinutes').value });

// ---------- full screen / hide to tray ----------
let fullScreen = false;
let droppedDown = false;
function renderScreenButton(s) {
  fullScreen = !!(s && s.fullScreen);
  droppedDown = !!(s && s.dropped);
  document.body.classList.toggle('dropped', droppedDown);
  $('screenBtn').textContent = fullScreen || droppedDown ? 'Hide' : '⛶ Full screen';
  $('screenBtn').title = droppedDown ? 'Hide this panel (or press the shortcut again, or Esc)' : fullScreen
    ? 'Hide the console to the tray (use the tray icon to bring it back as a window)'
    : 'Show the console in full screen';
}
$('screenBtn').onclick = () => (fullScreen || droppedDown ? window.board.consoleHide() : window.board.consoleFullScreen());
window.board.onConsole(renderScreenButton);
window.board.getConsole().then(renderScreenButton);

// ---------- wiring ----------
let last = null;
$('queueToggle').onclick = () => act('setQueueEnabled', { on: !(last && last.queueEnabled) });
$('teamName').onchange = () => act('setTeamName', { name: $('teamName').value });
function update(state) {
  last = state;
  document.body.classList.toggle('no-queue', !state.queueEnabled);
  $('queueOff').hidden = !!state.queueEnabled;
  $('queueToggle').textContent = state.queueEnabled ? 'Queue: on' : 'Queue: off';
  $('queueToggle').className = state.queueEnabled ? 'primary' : '';
  $('queueHint').textContent = state.queueEnabled
    ? 'Turn the queue off to show only the logo on the board.'
    : 'Turn it on to manage requests, availability and phone access.';
  if (document.activeElement !== $('teamName')) $('teamName').value = state.teamName || '';
  for (const button of $('presence').children) {
    button.classList.toggle('on', button.dataset.value === state.availability);
  }
  if (document.activeElement !== $('message')) $('message').value = state.message || '';
  renderTasks(state);
  renderTickets(state);
  renderAppearance(state);
  renderSettings(state);
  renderMonitors();
  renderMirror();
  if (!recording) renderDropdown();
  $('notifyToggle').textContent = state.notify ? 'Notifications: on' : 'Notifications: off';
}
window.board.onState(update);
window.board.onDisplays((info) => { displayInfo = info; renderMonitors(); loadMirrorSources(); });
window.board.getState().then(update);
window.board.getDisplays().then((info) => { displayInfo = info; renderMonitors(); });
