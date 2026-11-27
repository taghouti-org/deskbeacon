// Draw on the mirrored screen: while Shift is held, the mouse path on the
// mirrored monitor is sent to the board as a pen stroke.
//
// Electron cannot see keys pressed in other applications, so the Shift state
// comes from the X server's raw input stream (`xinput test-xi2 --root`). It is
// only read while mirroring with draw mode on, and only the two Shift keys
// are looked at.
const { spawn } = require('child_process');
const { screen } = require('electron');

const SHIFT_KEYCODES = new Set([50, 62]); // Shift_L, Shift_R on X11
const RAW_KEY_PRESS = 13;
const RAW_KEY_RELEASE = 14;
const START_DISTANCE = 6; // px the mouse must travel before a stroke starts

class Pen {
  // onEvent({type: 'start' | 'point' | 'end', x, y}) with x, y in 0..1 of the mirrored monitor
  constructor(onEvent) {
    this.onEvent = onEvent;
    this.proc = null;
    this.bounds = null;
    this.down = new Set();
    this.timer = null;
    this.anchor = null;
    this.drawing = false;
    this.last = null;
    this.available = true;
  }

  start(bounds) {
    this.bounds = bounds;
    if (this.proc) return;
    let eventType = 0;
    let rest = '';
    try {
      this.proc = spawn('stdbuf', ['-oL', 'xinput', 'test-xi2', '--root'], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      this.available = false;
      return;
    }
    this.proc.on('error', () => {
      this.available = false;
      this.proc = null;
    });
    this.proc.on('exit', () => {
      this.proc = null;
      this.release();
    });
    this.proc.stdout.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        const event = /^EVENT type (\d+)/.exec(line);
        if (event) {
          eventType = Number(event[1]);
          continue;
        }
        if (eventType !== RAW_KEY_PRESS && eventType !== RAW_KEY_RELEASE) continue;
        const detail = /^\s+detail: (\d+)/.exec(line);
        if (!detail) continue;
        const code = Number(detail[1]);
        if (SHIFT_KEYCODES.has(code)) this.key(code, eventType === RAW_KEY_PRESS);
        eventType = 0;
      }
    });
  }

  stop() {
    if (this.proc) this.proc.kill();
    this.proc = null;
    this.release();
  }

  key(code, pressed) {
    if (pressed) this.down.add(code);
    else this.down.delete(code);
    if (this.down.size > 0 && !this.timer) {
      this.anchor = screen.getCursorScreenPoint();
      this.drawing = false;
      this.last = null;
      this.timer = setInterval(() => this.sample(), 16);
    } else if (this.down.size === 0) {
      this.release();
    }
  }

  release() {
    clearInterval(this.timer);
    this.timer = null;
    this.down.clear();
    if (this.drawing) this.onEvent({ type: 'end' });
    this.drawing = false;
  }

  // Position inside the mirrored monitor as 0..1, or null when the mouse is elsewhere.
  normalise(p) {
    const b = this.bounds;
    if (!b || p.x < b.x || p.y < b.y || p.x >= b.x + b.width || p.y >= b.y + b.height) return null;
    return { x: (p.x - b.x) / b.width, y: (p.y - b.y) / b.height };
  }

  sample() {
    const p = screen.getCursorScreenPoint();
    if (!this.drawing) {
      if (Math.hypot(p.x - this.anchor.x, p.y - this.anchor.y) < START_DISTANCE) return;
      const from = this.normalise(this.anchor);
      if (!from) {
        this.anchor = p; // not on the mirrored monitor yet: keep following
        return;
      }
      this.drawing = true;
      this.onEvent({ type: 'start', ...from });
    }
    if (this.last && this.last.x === p.x && this.last.y === p.y) return;
    this.last = p;
    const at = this.normalise(p);
    if (!at) {
      // Left the mirrored monitor: finish this stroke, a new one starts on return.
      this.onEvent({ type: 'end' });
      this.drawing = false;
      this.anchor = p;
      return;
    }
    this.onEvent({ type: 'point', ...at });
  }
}

module.exports = { Pen };
