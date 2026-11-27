// Deskbeacon — team status board
// Back (admin console) + Front (fullscreen display) in one Electron app.
const { app, BrowserWindow, ipcMain, screen, Notification, Tray, Menu, desktopCapturer, globalShortcut, dialog, nativeImage } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { Remote } = require('./remote');
const { Push, validSubscription } = require('./push');
const { Pen } = require('./pen');
const eta = require('./eta');

const STATUSES = ['waiting', 'in_progress', 'blocked', 'done'];
const stateFile = () => path.join(app.getPath('userData'), 'state.json');

let state = {
  tasks: [], // array order == queue order
  nextNumber: 1,
  availability: 'available', // 'available' | 'dnd'
  message: '',
  displayId: null, // monitor chosen for the front
  displayOpen: true,
  teamName: 'Team', // shown on the board and on the phone page
  // Everything about requests (tasks, availability, phone access). When off,
  // the board only shows the logo, and screen mirroring still works.
  queueEnabled: false, // a fresh install starts as a plain logo board
  // 'tasks': requests with a title and a requester, managed one by one.
  // 'tickets': numbers only; people take a ticket, the team presses Next.
  queueMode: 'tasks',
  // Kinds of request people choose from when taking a ticket.
  types: [], // [{ id, name, minutes }]
  // Show how long each request should wait, from a duration per type.
  estimates: { enabled: false, defaultMinutes: 10 },
  served: 0, // tickets completed (ticket mode)
  // Colours picked in the console; the logo itself is stored next to state.json.
  brand: { colors: {}, logoVersion: 0 },
  // Public page where people scan a QR code to add a task (see chart/). Off until a server address is set.
  remote: { enabled: false, url: '', processed: [], rotateMinutes: 5 },
  notify: true, // desktop notification + chime when a phone adds a task
  // Live copy of another monitor shown on the board (never restored on start).
  mirror: { enabled: false, sourceId: null, displayId: null, label: '', error: '' },
  mirrorFull: false, // hide the board's left status panel while mirroring
  // Global shortcut that drops the console down from the top of the screen.
  dropdown: { enabled: true, shortcut: 'Control+Alt+Shift+Return', error: '' },
  draw: true, // hold Shift and move the mouse on the mirrored screen to draw on the board
};
let remote = null;
let push = null;
let pen = null;
let adminWin = null;
let displayWin = null;
let quitting = false;
let tray = null;
let unread = 0; // phone requests and buzzes not looked at yet (shown on the tray icon)
// Started at login by the service: stay in the tray until asked for.
const startHidden = process.argv.includes('--hidden');

// ---------- persistence ----------
function loadState() {
  try {
    const saved = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    state = { ...state, ...saved, remote: { ...state.remote, ...(saved.remote || {}) } };
    if (!Array.isArray(state.tasks)) state.tasks = [];
    if (!Array.isArray(state.remote.processed)) state.remote.processed = [];
    if (!Array.isArray(state.types)) state.types = [];
    state.estimates = { enabled: false, defaultMinutes: 10, ...(saved.estimates || {}) };
    state.brand = { colors: {}, logoVersion: 0, ...(saved.brand || {}) };
    state.dropdown = { enabled: true, shortcut: 'Control+Alt+Shift+Return', ...(saved.dropdown || {}), error: '' };
    // Showing a screen to the whole office must always be a deliberate act.
    state.mirror = { enabled: false, sourceId: null, displayId: null, label: '', error: '' };
  } catch {
    /* first run or unreadable file: keep defaults */
  }
}

let saveTimer = null;
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeState, 150);
}
function writeState() {
  clearTimeout(saveTimer);
  try {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    const tmp = stateFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, stateFile());
  } catch (err) {
    console.error('Could not save state:', err.message);
  }
}

// ---------- monitors ----------
function listDisplays() {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({
    id: d.id,
    index: i + 1,
    label: d.label || `Monitor ${i + 1}`,
    width: d.size.width,
    height: d.size.height,
    x: d.bounds.x,
    y: d.bounds.y,
    primary: d.id === primaryId,
    internal: !!d.internal,
  }));
}

function targetDisplay() {
  const all = screen.getAllDisplays();
  const chosen = all.find((d) => d.id === state.displayId);
  if (chosen) return chosen;
  // Default: first monitor that is not the primary one, else the primary.
  const primary = screen.getPrimaryDisplay();
  return all.find((d) => d.id !== primary.id) || primary;
}

// ---------- windows ----------
const webPreferences = () => ({
  preload: path.join(__dirname, 'preload.js'),
  autoplayPolicy: 'no-user-gesture-required', // the console chimes on new requests
  contextIsolation: true,
  nodeIntegration: false,
});

function createAdminWindow() {
  adminWin = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'Deskbeacon — Console',
    backgroundColor: '#121828',
    icon: path.join(__dirname, '..', 'assets', 'logo.png'),
    autoHideMenuBar: true,
    show: !startHidden,
    webPreferences: webPreferences(),
  });
  adminWin.loadFile(path.join(__dirname, 'admin.html'));
  // Closing the console only hides it: the app keeps running in the tray
  // (board, phone sync, notifications). "Quit" in the tray menu stops it.
  adminWin.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    adminWin.hide();
  });
  adminWin.on('closed', () => {
    adminWin = null;
  });
  const seen = () => {
    unread = 0;
    updateTray();
  };
  adminWin.on('focus', seen);
  adminWin.on('show', seen);
  // Keep the console's Full screen / Hide button and the tray menu in step.
  const fullScreenChanged = () => {
    if (adminWin && !adminWin.isDestroyed()) adminWin.webContents.send('console', consoleState(adminWin));
    updateTray();
  };
  adminWin.on('enter-full-screen', fullScreenChanged);
  adminWin.on('leave-full-screen', fullScreenChanged);
}

// Both console windows: the normal one and the drop-down panel.
const consoles = () => [adminWin, dropWin].filter((w) => w && !w.isDestroyed());
const isConsole = (sender) => consoles().some((w) => w.webContents === sender);
const consoleFocused = () => consoles().some((w) => w.isVisible() && w.isFocused());
const consoleState = (win = adminWin) => ({
  fullScreen: !!(win && win === adminWin && !adminWin.isDestroyed() && adminWin.isFullScreen()),
  dropped: !!win && win === dropWin, // this is the drop-down panel
});

// Bring the console back as a normal window (also the way out of full screen).
function showConsole() {
  if (!adminWin) return;
  if (dropWin && !dropWin.isDestroyed()) dropWin.hide();
  if (adminWin.isMinimized()) adminWin.restore();
  adminWin.show();
  if (adminWin.isFullScreen()) adminWin.setFullScreen(false);
  adminWin.focus();
}

// ---------- drop-down console (global shortcut) ----------
// A second, frameless copy of the console that the shortcut shows at the top
// of the screen the mouse is on, above every other window. It is created
// once and kept loaded while hidden, so showing it is a plain show().
let dropWin = null;
function dropBounds() {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  return { x: area.x, y: area.y, width: area.width, height: Math.round(area.height * 0.62) };
}
function createDropWindow() {
  dropWin = new BrowserWindow({
    ...dropBounds(),
    frame: false, // no title bar or window buttons
    show: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    title: 'Deskbeacon — Console (drop-down)',
    backgroundColor: '#121828',
    icon: path.join(__dirname, '..', 'assets', 'logo.png'),
    webPreferences: { ...webPreferences(), backgroundThrottling: false },
  });
  dropWin.setMenuBarVisibility(false);
  dropWin.loadFile(path.join(__dirname, 'admin.html'));
  dropWin.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    dropWin.hide();
  });
  dropWin.on('closed', () => {
    dropWin = null;
  });
  const seen = () => {
    unread = 0;
    updateTray();
  };
  dropWin.on('focus', seen);
  dropWin.on('show', seen);
}
function toggleDropdown() {
  if (!dropWin || dropWin.isDestroyed()) createDropWindow();
  if (dropWin.isVisible()) {
    if (dropWin.isFocused()) dropWin.hide();
    else dropWin.focus(); // lost the keyboard to another window: take it back first
    return;
  }
  // Move it (while still hidden) only when the mouse is on another screen.
  const want = dropBounds();
  const have = dropWin.getBounds();
  if (have.x !== want.x || have.y !== want.y || have.width !== want.width || have.height !== want.height) dropWin.setBounds(want);
  dropWin.show();
  dropWin.focus();
}
// Returns '' when the shortcut is registered (or disabled), else why not.
function applyShortcut() {
  globalShortcut.unregisterAll();
  const { enabled, shortcut } = state.dropdown;
  if (!enabled || !shortcut) {
    if (dropWin && !dropWin.isDestroyed()) dropWin.hide();
    return '';
  }
  if (!dropWin || dropWin.isDestroyed()) createDropWindow(); // loaded ahead of the first press
  try {
    if (globalShortcut.register(shortcut, toggleDropdown)) return '';
    return 'That shortcut is already used by another application';
  } catch {
    return 'That key combination is not valid';
  }
}
// ---------- drawing on the mirrored screen ----------
function sendInk(event) {
  if (displayWin && !displayWin.isDestroyed()) displayWin.webContents.send('ink', event);
}
// The pen only listens while a known monitor is mirrored and draw mode is on.
function syncPen() {
  if (!pen) pen = new Pen(sendInk);
  const m = state.mirror;
  const source = m.enabled && state.draw && m.displayId && screen.getAllDisplays().find((d) => d.id === m.displayId);
  if (source) pen.start(source.bounds);
  else pen.stop();
}

// ---------- screen mirroring ----------
// Monitor geometry in the X server's own order, which is also the order of
// the capture sources ("Screen 1", "Screen 2", …). Null when unavailable.
function xrandrMonitors() {
  return new Promise((resolve) => {
    execFile('xrandr', ['--listmonitors'], { timeout: 3000 }, (err, out) => {
      if (err) return resolve(null);
      const list = [];
      for (const line of String(out).split('\n')) {
        const m = /^\s*\d+:\s+\S+\s+(\d+)\/\d+x(\d+)\/\d+\+(\d+)\+(\d+)/.exec(line);
        if (m) list.push({ width: +m[1], height: +m[2], x: +m[3], y: +m[4] });
      }
      resolve(list.length ? list : null);
    });
  });
}
// Screens that can be mirrored, each with a small preview so the right one is
// easy to pick. Matched to monitors when possible, to name them and to leave
// out the one the board is on.
async function mirrorSources() {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 320, height: 200 } });
  const order = (s) => Number((/(\d+)\s*$/.exec(s.name) || [])[1] || 0);
  sources.sort((a, b) => order(a) - order(b));
  const monitors = await xrandrMonitors();
  const displays = screen.getAllDisplays();
  const boardId = targetDisplay().id;
  const mapped = monitors && monitors.length === sources.length;
  return sources.map((s, i) => {
    const mon = mapped ? monitors[i] : null;
    const d = mon && displays.find((x) => x.bounds.x === mon.x && x.bounds.y === mon.y);
    return {
      sourceId: s.id,
      displayId: d ? d.id : null,
      label: d ? d.label || s.name : s.name,
      size: mon ? `${mon.width}×${mon.height}` : '',
      isBoard: !!d && d.id === boardId && state.displayOpen,
      thumb: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL(),
    };
  });
}
ipcMain.handle('mirror:sources', (event) => {
  if (!isConsole(event.sender)) return [];
  return mirrorSources().catch(() => []);
});
// The board could not capture (or lost) the screen: stop and say why.
ipcMain.handle('mirror:failed', (event, message) => {
  if (!displayWin || event.sender !== displayWin.webContents || !state.mirror.enabled) return;
  state.mirror = { ...state.mirror, enabled: false, error: clean(message, 160) || 'Could not capture that screen' };
  broadcast();
  updateTray();
  syncPen();
});

ipcMain.handle('console:get', (event) => consoleState(BrowserWindow.fromWebContents(event.sender)));
ipcMain.handle('console:fullscreen', () => {
  if (adminWin) adminWin.setFullScreen(true);
});
ipcMain.handle('console:hide', (event) => {
  if (dropWin && !dropWin.isDestroyed() && event.sender === dropWin.webContents) return dropWin.hide();
  if (!adminWin) return;
  if (!adminWin.isFullScreen()) return adminWin.hide();
  // Leave full screen first so the tray brings it back as a normal window.
  let done = false;
  const hide = () => {
    if (done || !adminWin) return;
    done = true;
    adminWin.hide();
  };
  adminWin.once('leave-full-screen', hide);
  setTimeout(hide, 1500);
  adminWin.setFullScreen(false);
});

// ---------- look and feel (logo, colours) ----------
// A custom logo is stored as a PNG data URL next to state.json, together with
// the tray icons the console drew from it.
let brandLogo = '';
let brandTray = null; // { 'tray': dataURL, 'tray-3': …, 'tray-live': … }
const trayCache = new Map();
const logoFile = () => path.join(app.getPath('userData'), 'logo.json');
function loadBrandLogo() {
  try {
    const saved = JSON.parse(fs.readFileSync(logoFile(), 'utf8'));
    if (/^data:image\/png;base64,/.test(saved.logo)) {
      brandLogo = saved.logo;
      brandTray = saved.tray || null;
    }
  } catch { /* default logo */ }
}
const brandState = () => ({ colors: state.brand.colors, logo: brandLogo });
function broadcastBrand() {
  for (const w of [adminWin, dropWin, displayWin]) {
    if (w && !w.isDestroyed()) w.webContents.send('brand', brandState());
  }
}
const logoImage = () => (brandLogo ? nativeImage.createFromDataURL(brandLogo) : path.join(__dirname, '..', 'assets', 'logo.png'));
ipcMain.handle('brand:get', () => brandState());
// Let the console pick an image file; it comes back as a data URL for the
// console to resize, then returns through brand:setLogo.
ipcMain.handle('brand:pickLogo', async (event) => {
  if (!isConsole(event.sender)) return null;
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    title: 'Choose a logo',
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif'] }],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const file = result.filePaths[0];
  const ext = path.extname(file).slice(1).toLowerCase();
  const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml', gif: 'image/gif' }[ext];
  const data = fs.readFileSync(file);
  if (!mime || data.length > 8 * 1024 * 1024) return { error: 'Choose a PNG, JPEG, WebP, SVG or GIF image under 8 MB.' };
  return { dataUrl: `data:${mime};base64,${data.toString('base64')}` };
});
ipcMain.handle('brand:setLogo', (event, payload) => {
  if (!isConsole(event.sender)) return;
  const ok = (s) => typeof s === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s);
  if (payload && ok(payload.logo) && payload.logo.length < 1500000) {
    const tray = {};
    for (const [name, url] of Object.entries(payload.tray || {})) {
      if (/^tray(-\d|-many)?(-live)?$/.test(name) && ok(url) && url.length < 60000) tray[name] = url;
    }
    brandLogo = payload.logo;
    brandTray = Object.keys(tray).length ? tray : null;
    fs.writeFileSync(logoFile(), JSON.stringify({ logo: brandLogo, tray: brandTray }), { mode: 0o600 });
  } else {
    brandLogo = '';
    brandTray = null;
    fs.rmSync(logoFile(), { force: true });
  }
  trayCache.clear();
  state.brand.logoVersion = brandLogo ? Date.now() : 0;
  saveState();
  broadcast(); // the console's "Use the default" button follows logoVersion
  broadcastBrand();
  updateTray();
  if (remote) remote.poke();
});

// ---------- tray ----------
function trayIcon() {
  const name = unread <= 0 ? 'tray' : unread > 9 ? 'tray-many' : `tray-${unread}`;
  const live = state.mirror.enabled ? '-live' : ''; // a screen is being mirrored on the board
  const key = `${name}${live}`;
  if (brandTray && brandTray[key]) {
    if (!trayCache.has(key)) trayCache.set(key, nativeImage.createFromDataURL(brandTray[key]));
    return trayCache.get(key);
  }
  return path.join(__dirname, '..', 'assets', 'tray', `${key}.png`);
}
function updateTray() {
  if (!tray) return;
  tray.setImage(trayIcon());
  const waiting = state.tasks.filter((t) => t.status === 'waiting').length;
  tray.setToolTip(
    (state.mirror.enabled ? `MIRRORING ${state.mirror.label || 'a screen'} · ` : '') +
      (unread > 0
        ? `Deskbeacon — ${unread} new from phones`
        : `Deskbeacon — ${state.queueEnabled ? `${waiting} waiting, ${state.availability === 'dnd' ? 'do not disturb' : 'available'}` : 'queue off'}`)
  );
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: (consoleState().fullScreen ? 'Leave full screen' : 'Open console') + (unread > 0 ? ` (${unread} new)` : ''),
        sublabel: state.dropdown.enabled ? `Drop-down: ${state.dropdown.shortcut}` : undefined,
        click: showConsole,
      },
      { type: 'separator' },
      { label: 'Queue', type: 'checkbox', checked: !!state.queueEnabled, click: (item) => dispatch({ type: 'setQueueEnabled', on: item.checked }) },
      ...(state.queueEnabled
        ? [
            { label: 'Available', type: 'radio', checked: state.availability !== 'dnd', click: () => dispatch({ type: 'setAvailability', availability: 'available' }) },
            { label: 'Do not disturb', type: 'radio', checked: state.availability === 'dnd', click: () => dispatch({ type: 'setAvailability', availability: 'dnd' }) },
            { label: 'Phone access (QR code)', type: 'checkbox', checked: !!state.remote.enabled, enabled: !!state.remote.url, click: (item) => dispatch({ type: 'setRemote', enabled: item.checked }) },
            { label: 'Notifications', type: 'checkbox', checked: !!state.notify, click: (item) => dispatch({ type: 'setNotify', on: item.checked }) },
          ]
        : []),
      { type: 'separator' },
      { label: 'Show board', type: 'checkbox', checked: !!state.displayOpen, click: (item) => dispatch({ type: 'setDisplayOpen', open: item.checked }) },
      { type: 'separator' },
      ...(state.mirror.enabled
        ? [
            { label: `Stop mirroring ${state.mirror.label || 'screen'}`, click: () => dispatch({ type: 'setMirror', enabled: false }) },
            { label: 'Hide left panel', type: 'checkbox', checked: !!state.mirrorFull, click: (item) => dispatch({ type: 'setMirrorFull', on: item.checked }) },
            { label: 'Clear drawing', click: () => dispatch({ type: 'clearDrawing' }) },
            { type: 'separator' },
          ]
        : []),
      { label: 'Quit', click: () => { quitting = true; app.quit(); } },
    ])
  );
}
function createTray() {
  tray = new Tray(trayIcon());
  tray.on('click', showConsole);
  updateTray();
}

function closeDisplayWindow() {
  if (displayWin && !displayWin.isDestroyed()) {
    displayWin.removeAllListeners('closed');
    displayWin.destroy();
  }
  displayWin = null;
}

// The display window is recreated whenever the monitor changes: moving an
// already-fullscreen window between monitors is unreliable on Linux.
function openDisplayWindow() {
  closeDisplayWindow();
  const d = targetDisplay();
  displayWin = new BrowserWindow({
    ...d.bounds,
    frame: false,
    show: false,
    fullscreen: true,
    skipTaskbar: false,
    title: 'Deskbeacon — Board',
    backgroundColor: '#121828',
    icon: path.join(__dirname, '..', 'assets', 'logo.png'),
    webPreferences: webPreferences(),
  });
  displayWin.setMenuBarVisibility(false);
  displayWin.loadFile(path.join(__dirname, 'display.html'));
  displayWin.once('ready-to-show', () => {
    if (!displayWin) return;
    displayWin.setBounds(d.bounds);
    displayWin.showInactive();
    displayWin.setFullScreen(true);
  });
  // Closed by the user (Alt+F4): reflect it in the console.
  displayWin.on('closed', () => {
    displayWin = null;
    if (quitting) return;
    state.displayOpen = false;
    saveState();
    broadcast();
  });
}

function syncDisplayWindow() {
  if (state.displayOpen) openDisplayWindow();
  else closeDisplayWindow();
}

function broadcast() {
  for (const w of [adminWin, dropWin, displayWin]) {
    if (w && !w.isDestroyed()) w.webContents.send('state', state);
  }
}
function broadcastRemote() {
  if (!remote) return;
  const status = remote.status();
  for (const w of [adminWin, dropWin, displayWin]) {
    if (w && !w.isDestroyed()) w.webContents.send('remote', status);
  }
}
// What phones are allowed to see: no internal ids, nothing but the queue.
function publicState() {
  const times = eta.estimate(state.tasks, estimateConfig(), Date.now());
  return {
    team: state.teamName,
    mode: state.queueMode,
    types: state.types.map((t) => ({ id: t.id, name: t.name })),
    estimates: !!state.estimates.enabled,
    served: state.queueMode === 'tickets' ? state.servedRefs || [] : [],
    availability: state.availability,
    message: state.message,
    pushKey: push ? push.publicKey : '', // lets phones subscribe to notifications from this app
    tasks: state.tasks.slice(0, 300).map((t) => ({
      number: t.number,
      title: t.title,
      type: (typeOf(t) || {}).name,
      wait: (times[t.id] || {}).wait, // minutes before it starts, when estimates are on
      left: (times[t.id] || {}).left, // minutes left for the one in progress
      requester: t.requester,
      status: t.status,
      ref: t.ref,
      buzz: t.buzzAt, // last time the team buzzed this requester
    })),
  };
}
// A task submitted from the public page.
function addRemoteTask(item) {
  const before = snapshot();
  actions.addTask({ title: item.title, requester: item.requester, ref: item.id, typeId: item.type });
  state.remote.processed = [...state.remote.processed, item.id].slice(-300);
  const task = state.tasks.find((t) => t.ref === item.id);
  if (task && item.push && validSubscription(item.push)) task.push = item.push;
  saveState();
  broadcast();
  pushChanges(before);
  if (task) announce(task);
}

// ---------- push notifications to the requester's phone ----------
const num = (task) => '#' + String(task.number).padStart(3, '0');
const what = (task) => task.title || (typeOf(task) || {}).name || ''; // a ticket has no title
// The waiting task that will be picked next, when nobody is being served.
function nextUp() {
  if (state.tasks.some((t) => t.status === 'in_progress')) return null;
  return state.tasks.find((t) => t.status === 'waiting') || null;
}
function aheadOf(task) {
  const waiting = state.tasks.filter((t) => t.status === 'waiting');
  return waiting.indexOf(task) + (state.tasks.some((t) => t.status === 'in_progress') ? 1 : 0);
}
function snapshot() {
  const next = nextUp();
  return { tasks: new Map(state.tasks.map((t) => [t.id, { ...t }])), nextId: next && next.id };
}
async function pushTo(task, title, body, extra) {
  if (!push || !task.push) return;
  const result = await push.send(task.push, title, body, extra);
  if (result === 'gone') {
    const live = state.tasks.find((t) => t.id === task.id);
    if (live) {
      delete live.push;
      saveState();
      broadcast();
    }
  }
}
// Compare the queue with what it was before a change and tell the phones
// concerned. Titles match the page's own alerts so a phone never shows both.
function pushChanges(before) {
  const next = nextUp();
  for (const task of state.tasks) {
    if (!task.push) continue;
    const old = before.tasks.get(task.id);
    if (!old) {
      const ahead = aheadOf(task);
      const where = task.status !== 'waiting' ? '' : ahead === 0 ? 'You are next'
        : `${ahead} ${ahead === 1 ? 'request' : 'requests'} before yours`;
      pushTo(task, `Your request is ${num(task)}`, where);
    } else if (old.status !== task.status) {
      if (task.status === 'in_progress') pushTo(task, `${num(task)} — your turn`, 'The team is working on your request now.');
      else if (task.status === 'done') pushTo(task, `${num(task)} is done`, what(task));
      else if (task.status === 'blocked') pushTo(task, `${num(task)} is on hold`, what(task));
      else pushTo(task, `${num(task)} is back in the queue`, '');
    } else if (next && next.id === task.id && before.nextId !== task.id) {
      pushTo(task, `${num(task)} is next`, 'Stay close: your request is the next one.');
    }
  }
  for (const old of before.tasks.values()) {
    if (!old.push || old.status === 'done' || state.tasks.some((t) => t.id === old.id)) continue;
    if (state.queueMode === 'tickets' && old.status === 'in_progress') {
      pushTo(old, `${num(old)} is done`, 'Thank you.'); // served tickets leave the list
    } else {
      pushTo(old, `${num(old)} was removed`, 'The team took your request off the queue.');
    }
  }
}
// Something arrived from the public page: a new task, or a buzz on an existing one.
function onInboxItem(item) {
  if (item.kind !== 'buzz') return addRemoteTask(item);
  state.remote.processed = [...state.remote.processed, item.id].slice(-300);
  saveState();
  const task = state.tasks.find((t) => t.ref && t.ref === item.ref);
  if (!task || task.status === 'done' || state.availability === 'dnd') return;
  announce(task, 'buzz');
}
// Tell the team a request (or a buzz) just came in from a phone.
function announce(task, kind = 'new') {
  // Count it on the tray icon unless the console is in front of the user.
  if (!consoleFocused()) unread += 1;
  updateTray();
  if (!state.notify) return;
  for (const w of [adminWin, dropWin, displayWin]) {
    if (w && !w.isDestroyed()) w.webContents.send('incoming', task.id, kind);
  }
  if (adminWin && !adminWin.isDestroyed()) {
    adminWin.flashFrame(true);
    adminWin.once('focus', () => adminWin && adminWin.flashFrame(false));
  }
  if (!Notification.isSupported()) return;
  const note = new Notification({
    title: kind === 'buzz' ? `🔔 Buzz from ${num(task)}` : `New request ${num(task)}`,
    body: (task.requester ? `${task.requester}: ` : '') + (what(task) || 'New ticket'),
    icon: logoImage(),
  });
  note.on('click', showConsole);
  note.show();
}
function broadcastDisplays() {
  for (const w of consoles()) {
    w.webContents.send('displays', { displays: listDisplays(), activeId: targetDisplay().id });
  }
}

// ---------- actions (sent by the admin console) ----------
const clean = (s, max) => String(s ?? '').trim().slice(0, max);
const findTask = (id) => state.tasks.find((t) => t.id === id);

function setStatus(task, status) {
  if (!STATUSES.includes(status)) return;
  // Only one task can be "currently working on": the previous one goes back
  // to the front of the queue.
  if (status === 'in_progress') {
    for (const t of state.tasks) {
      if (t !== task && t.status === 'in_progress') t.status = 'waiting';
    }
  }
  if (status === 'in_progress' && task.status !== 'in_progress') task.startedAt = Date.now(); // for time estimates
  task.status = status;
  task.updatedAt = Date.now();
}
const typeOf = (task) => state.types.find((t) => t.id === task.type);
const estimateConfig = () => ({ ...state.estimates, types: state.types });

const actions = {
  // typeId: the request type ("type" itself is the name of the action).
  addTask({ title, requester, status, ref, typeId }) {
    title = clean(title, 140);
    const tickets = state.queueMode === 'tickets';
    if (!title && !tickets) return; // a ticket is just a number
    const task = {
      type: state.types.some((t) => t.id === typeId) ? typeId : undefined,
      id: `${Date.now()}-${state.nextNumber}`,
      number: state.nextNumber++,
      title,
      requester: clean(requester, 60),
      ref: typeof ref === 'string' ? ref : undefined, // set when it came from the public page
      status: 'waiting',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    state.tasks.push(task);
    setStatus(task, STATUSES.includes(status) ? status : 'waiting');
  },
  updateTask({ id, title, requester }) {
    const task = findTask(id);
    if (!task) return;
    if (title !== undefined && clean(title, 140)) task.title = clean(title, 140);
    if (requester !== undefined) task.requester = clean(requester, 60);
  },
  setStatus({ id, status }) {
    const task = findTask(id);
    if (task) setStatus(task, status);
  },
  // Finish the current task and start the next waiting one.
  next() {
    const current = state.tasks.find((t) => t.status === 'in_progress');
    if (current) setStatus(current, 'done');
    const upcoming = state.tasks.find((t) => t.status === 'waiting');
    if (upcoming) setStatus(upcoming, 'in_progress');
    if (state.queueMode === 'tickets') {
      // Served tickets are not kept: only the count.
      const done = state.tasks.filter((t) => t.status === 'done');
      state.served = (state.served || 0) + done.length;
      // Phones are told their ticket was served, not removed.
      state.servedRefs = [...(state.servedRefs || []), ...done.map((t) => t.ref).filter(Boolean)].slice(-40);
      state.tasks = state.tasks.filter((t) => t.status !== 'done');
    }
  },
  // Hand out the next number (ticket mode); the type is optional.
  addTicket({ typeId }) {
    if (state.queueMode !== 'tickets') return;
    actions.addTask({ title: '', typeId });
  },
  setQueueMode({ mode }) {
    state.queueMode = mode === 'tickets' ? 'tickets' : 'tasks';
  },
  // Replace the list of request types (name + estimated minutes).
  setTypes({ types }) {
    if (!Array.isArray(types)) return;
    const seen = new Set();
    state.types = types.slice(0, 12).map((t, i) => {
      let id = /^[a-z0-9]{4,12}$/.test(t.id || '') && !seen.has(t.id) ? t.id : `t${Date.now().toString(36)}${i}`.slice(-10);
      seen.add(id);
      return { id, name: clean(t.name, 30), minutes: Math.max(0, Math.min(480, Math.round(Number(t.minutes) || 0))) };
    }).filter((t) => t.name);
  },
  setEstimates({ enabled, defaultMinutes }) {
    if (enabled !== undefined) state.estimates.enabled = !!enabled;
    if (defaultMinutes !== undefined) state.estimates.defaultMinutes = Math.max(1, Math.min(480, Math.round(Number(defaultMinutes) || 10)));
  },
  setBrandColors({ colors }) {
    const next = {};
    for (const key of ['accent', 'available', 'busy', 'highlight', 'background']) {
      if (colors && /^#[0-9a-f]{6}$/i.test(colors[key] || '')) next[key] = colors[key].toLowerCase();
    }
    state.brand.colors = next;
    broadcastBrand();
  },
  setRotation({ minutes }) {
    state.remote.rotateMinutes = Math.max(1, Math.min(120, Math.round(Number(minutes) || 5)));
    if (remote) remote.refresh();
  },
  moveTask({ id, direction }) {
    const i = state.tasks.findIndex((t) => t.id === id);
    const j = i + (direction === 'up' ? -1 : 1);
    if (i < 0 || j < 0 || j >= state.tasks.length) return;
    [state.tasks[i], state.tasks[j]] = [state.tasks[j], state.tasks[i]];
  },
  // Drag and drop: put a task just before or after another one.
  placeTask({ id, targetId, after }) {
    const from = state.tasks.findIndex((t) => t.id === id);
    if (from < 0 || id === targetId) return;
    const [task] = state.tasks.splice(from, 1);
    let to = state.tasks.findIndex((t) => t.id === targetId);
    if (to < 0) to = state.tasks.length - 1;
    state.tasks.splice(to + (after ? 1 : 0), 0, task);
  },
  // Buzz the requester's phone: an alert on their page, and a push if they allowed it.
  buzzTask({ id }) {
    const task = findTask(id);
    if (!task || !task.ref) return;
    task.buzzAt = Date.now();
    pushTo(task, `${num(task)} — the team is buzzing you`, 'Please come to the desk.', {
      buzz: true,
      tag: `queue-buzz-${task.number}-${task.buzzAt}`,
    });
  },
  removeTask({ id }) {
    state.tasks = state.tasks.filter((t) => t.id !== id);
  },
  clearDone() {
    state.tasks = state.tasks.filter((t) => t.status !== 'done');
  },
  resetNumbers() {
    if (state.tasks.length === 0) {
      state.nextNumber = 1;
      state.served = 0;
    }
  },
  setAvailability({ availability }) {
    state.availability = availability === 'dnd' ? 'dnd' : 'available';
  },
  setMessage({ message }) {
    state.message = clean(message, 120);
  },
  // Mirror another monitor on the board. sourceId is the capture source the
  // console picked; displayId (when known) lets us refuse the board's own monitor.
  setMirror({ enabled, sourceId, displayId, label }) {
    if (!enabled) {
      state.mirror = { ...state.mirror, enabled: false, error: '' };
      return;
    }
    if (typeof sourceId !== 'string' || !/^screen:[\w:-]+$/.test(sourceId)) return;
    if (displayId && displayId === targetDisplay().id) return;
    state.mirror = { enabled: true, sourceId, displayId: displayId || null, label: clean(label, 60), error: '' };
    if (!state.displayOpen) {
      state.displayOpen = true;
      syncDisplayWindow();
    }
  },
  setMirrorFull({ on }) {
    state.mirrorFull = !!on;
  },
  setDraw({ on }) {
    state.draw = !!on;
    if (!state.draw) sendInk({ type: 'clear' });
  },
  clearDrawing() {
    sendInk({ type: 'clear' });
  },
  setDisplay({ displayId }) {
    // The board cannot mirror the monitor it is shown on.
    if (state.mirror.enabled && state.mirror.displayId === displayId) state.mirror.enabled = false;
    state.displayId = displayId;
    state.displayOpen = true;
    syncDisplayWindow();
    broadcastDisplays();
  },
  // Turn everything about requests on or off. Off: the board shows only the
  // logo (and a mirrored screen when asked), phones are refused.
  setQueueEnabled({ on }) {
    state.queueEnabled = !!on;
    if (remote) remote.poke();
    broadcastRemote();
  },
  setTeamName({ name }) {
    state.teamName = clean(name, 40) || 'Team';
  },
  setNotify({ on }) {
    state.notify = !!on;
  },
  setDropdown({ enabled, shortcut }) {
    const previous = { ...state.dropdown };
    if (enabled !== undefined) state.dropdown.enabled = !!enabled;
    if (typeof shortcut === 'string' && /^[\w+`\-=\[\];',./\\]{1,60}$/.test(shortcut)) state.dropdown.shortcut = shortcut;
    const error = applyShortcut();
    if (error) {
      // Keep the one that worked.
      state.dropdown = { ...previous, error: '' };
      applyShortcut();
      state.dropdown.error = `${error}: ${shortcut || previous.shortcut}`;
    } else {
      state.dropdown.error = '';
    }
  },
  setRemote({ enabled, url }) {
    if (url !== undefined) {
      const value = String(url).trim().replace(/\/+$/, '');
      if (value === '' || /^https?:\/\/[^\s/]+/.test(value)) {
        state.remote.url = value;
        if (!value) state.remote.enabled = false; // nothing to connect to
        if (remote) remote.refresh();
      }
    }
    if (enabled !== undefined) {
      state.remote.enabled = !!enabled && !!state.remote.url;
      if (remote) remote.poke(); // tell the server right away
    }
    broadcastRemote();
  },
  setDisplayOpen({ open }) {
    state.displayOpen = !!open;
    syncDisplayWindow();
  },
};

ipcMain.handle('state:get', () => state);
ipcMain.handle('displays:get', () => ({
  displays: listDisplays(),
  activeId: targetDisplay().id,
}));
ipcMain.handle('remote:get', () => (remote ? remote.status() : null));
ipcMain.handle('action', (event, action) => {
  // Only the admin console may change anything; the display is read-only.
  if (!isConsole(event.sender)) return state;
  return dispatch(action);
});
// Apply a change coming from the console or the tray menu.
function dispatch(action) {
  const handler = action && actions[action.type];
  if (handler) {
    const before = snapshot();
    handler(action);
    saveState();
    broadcast();
    pushChanges(before);
    if (remote) remote.poke();
    updateTray();
    syncPen();
  }
  return state;
}

// ---------- lifecycle ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Launched again while already running (e.g. from the app menu): show the console.
  app.on('second-instance', showConsole);

  app.whenReady().then(() => {
    loadState();
    loadBrandLogo();
    // Push services want an https contact URL for the sender.
    push = new Push(app.getPath('userData'), () =>
      /^https:\/\//.test(state.remote.url) ? state.remote.url : 'https://example.com');
    remote = new Remote({
      dir: app.getPath('userData'),
      // Phone access is part of the queue: off whenever the queue is off.
      getConfig: () => ({
        ...state.remote,
        enabled: state.remote.enabled && state.queueEnabled,
        brand: { team: state.teamName, colors: state.brand.colors, logoVersion: brandLogo ? state.brand.logoVersion : 0 },
        logo: brandLogo,
      }),
      getPublicState: publicState,
      isProcessed: (id) => state.remote.processed.includes(id),
      onInbox: onInboxItem,
      onChange: broadcastRemote,
    });
    createAdminWindow();
    syncDisplayWindow();
    remote.start();
    createTray();
    state.dropdown.error = applyShortcut();
    console.log(state.dropdown.error ? `Drop-down shortcut not registered: ${state.dropdown.error}` : `Drop-down shortcut ready: ${state.dropdown.enabled ? state.dropdown.shortcut : 'off'}`);

    // Monitors plugged/unplugged or rearranged: refresh the picker and make
    // sure the board is still on a monitor that exists.
    const onDisplaysChanged = () => {
      broadcastDisplays();
      if (!state.displayOpen) return;
      const target = targetDisplay().bounds;
      const now = displayWin && !displayWin.isDestroyed() && displayWin.getBounds();
      if (!now || now.x !== target.x || now.y !== target.y ||
          now.width !== target.width || now.height !== target.height) {
        openDisplayWindow();
      }
    };
    screen.on('display-added', onDisplaysChanged);
    screen.on('display-removed', onDisplaysChanged);
    screen.on('display-metrics-changed', onDisplaysChanged);
  });

  app.on('before-quit', () => {
    quitting = true;
    if (pen) pen.stop();
    globalShortcut.unregisterAll();
    writeState();
  });
  app.on('window-all-closed', () => {
    /* keep running in the tray */
  });
}
