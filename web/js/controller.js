// Phone/PC controller: render the host stream and send mouse, scroll and
// keyboard events over the WebRTC data channel.
import { Peer } from './rtc.js';
import { Signaling } from './signaling.js';

// CDP modifier bitmask (must match the extension host).
const MOD = { ctrl: 2, alt: 1, shift: 8, meta: 4 };
const MODKEYS = {
  shift: { code: 'ShiftLeft', key: 'Shift' },
  ctrl: { code: 'ControlLeft', key: 'Control' },
  alt: { code: 'AltLeft', key: 'Alt' },
  meta: { code: 'MetaLeft', key: 'Meta' },
};
const SHIFTED = {
  '`': '~', '1': '!', '2': '@', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&', '8': '*', '9': '(', '0': ')',
  '-': '_', '=': '+', '[': '{', ']': '}', '\\': '|', ';': ':', "'": '"', ',': '<', '.': '>', '/': '?',
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class Controller {
  constructor({ room, onState = () => {}, onLatency = () => {} }) {
    this.room = room;
    this.onState = onState;
    this.onLatency = onLatency;
    this.cursor = { x: 0.5, y: 0.5 };
    this.gain = 1.7;
    this.button = 0;
    this.mods = { shift: false, ctrl: false, alt: false, meta: false };
    this.pointers = new Map();
    this.video = document.getElementById('remoteVideo');
    this.ctrlHint = document.getElementById('ctrlHint');
    this.pad = document.getElementById('padSurface');
    this.kbdEl = document.getElementById('kbd');
    this._abort = new AbortController();
    this._padCleanup = null;
  }

  _on(target, type, fn, options = {}) {
    if (!target) return;
    target.addEventListener(type, fn, { ...options, signal: this._abort.signal });
  }

  async start() {
    this._buildKeyboard();
    this._bindPad();
    this._bindDock();
    this._bindPhysicalKeyboard();

    const myId = crypto.randomUUID();
    this.signaling = new Signaling(this.room, myId, 'controller');
    this.peer = new Peer({
      role: 'controller',
      room: this.room,
      myId,
      onTrack: (stream) => this._setVideo(stream),
      onData: (message) => this._onData(message),
      onState: this.onState,
      onLatency: this.onLatency,
    });
    this.peer.bindSignaling(this.signaling);
    await this.peer.initAsController();
    await this.signaling.connect();
    this.peer.startPing();
  }

  _setVideo(stream) {
    if (!this.video) return;
    this.video.srcObject = stream;
    this.ctrlHint?.classList.add('hidden');
    this.video.play().catch(() => {});
  }

  _onData(message) {
    if (message.t === 'screen') this.hostSize = { w: message.w, h: message.h };
  }

  _send(message) { return this.peer?.send(message) || false; }

  // ---- Trackpad ----
  _bindPad() {
    const pad = this.pad;
    if (!pad) return;
    let lastCentroid = null;
    let dragging = false;
    let longPressed = false;
    let hadMultiple = false;
    let longPressTimer = null;

    const clearLongPress = () => {
      if (longPressTimer) clearTimeout(longPressTimer);
      longPressTimer = null;
    };
    const centroid = () => {
      const points = [...this.pointers.values()];
      return {
        x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
        y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
      };
    };
    const release = (button) => this._send({ t: 'mup', x: this.cursor.x, y: this.cursor.y, b: button });

    this._on(pad, 'contextmenu', (event) => event.preventDefault());
    this._on(pad, 'pointerdown', (event) => {
      pad.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, moved: false });
      if (this.pointers.size === 1) {
        dragging = false;
        longPressed = false;
        hadMultiple = false;
        longPressTimer = setTimeout(() => {
          if (this.pointers.size === 1 && !dragging) {
            longPressed = true;
            this._send({ t: 'mdown', x: this.cursor.x, y: this.cursor.y, b: 2 });
          }
        }, 550);
      } else {
        hadMultiple = true;
        clearLongPress();
        if (dragging || longPressed) release(longPressed ? 2 : this.button);
        dragging = false;
        longPressed = false;
        lastCentroid = centroid();
      }
    });

    this._on(pad, 'pointermove', (event) => {
      const point = this.pointers.get(event.pointerId);
      if (!point) return;
      const dx = event.clientX - point.x;
      const dy = event.clientY - point.y;
      point.x = event.clientX;
      point.y = event.clientY;
      if (Math.abs(dx) + Math.abs(dy) > 3) point.moved = true;

      if (this.pointers.size >= 2) {
        clearLongPress();
        if (dragging || longPressed) release(longPressed ? 2 : this.button);
        dragging = false;
        longPressed = false;
        const next = centroid();
        if (lastCentroid) {
          this._send({
            t: 'wheel', x: this.cursor.x, y: this.cursor.y,
            dx: -(next.x - lastCentroid.x) * 2, dy: -(next.y - lastCentroid.y) * 2,
          });
        }
        lastCentroid = next;
        return;
      }

      if (!point.moved && !dragging && !longPressed) return;
      if (!dragging && !longPressed) {
        dragging = true;
        clearLongPress();
        this._send({ t: 'mdown', x: this.cursor.x, y: this.cursor.y, b: this.button });
      }
      const rect = pad.getBoundingClientRect();
      this.cursor.x = clamp(this.cursor.x + (dx / rect.width) * this.gain, 0, 1);
      this.cursor.y = clamp(this.cursor.y + (dy / rect.height) * this.gain, 0, 1);
      this._send({ t: 'mmove', x: this.cursor.x, y: this.cursor.y });
    });

    const finish = (event, cancelled = false) => {
      const point = this.pointers.get(event.pointerId);
      if (!point) return;
      clearLongPress();
      const wasLast = this.pointers.size === 1;
      this.pointers.delete(event.pointerId);
      if (!wasLast) {
        lastCentroid = this.pointers.size ? centroid() : null;
        return;
      }
      if (longPressed) release(2);
      else if (dragging) release(this.button);
      else if (!cancelled && !hadMultiple && !point.moved) {
        this._send({ t: 'mdown', x: this.cursor.x, y: this.cursor.y, b: this.button });
        release(this.button);
      }
      dragging = false;
      longPressed = false;
      hadMultiple = false;
      lastCentroid = null;
    };
    this._on(pad, 'pointerup', (event) => finish(event));
    this._on(pad, 'pointercancel', (event) => finish(event, true));

    this._padCleanup = () => {
      clearLongPress();
      if (dragging || longPressed) release(longPressed ? 2 : this.button);
      this.pointers.clear();
    };
  }

  // ---- Dock buttons ----
  _bindDock() {
    const clickAtCursor = (button) => {
      this.button = button;
      ['btnLeft', 'btnRight', 'btnMiddle'].forEach((id) => document.getElementById(id)?.classList.remove('btn-primary'));
      document.getElementById(button === 0 ? 'btnLeft' : button === 2 ? 'btnRight' : 'btnMiddle')?.classList.add('btn-primary');
      this._send({ t: 'mdown', x: this.cursor.x, y: this.cursor.y, b: button });
      this._send({ t: 'mup', x: this.cursor.x, y: this.cursor.y, b: button });
    };
    this._on(document.getElementById('btnLeft'), 'click', () => clickAtCursor(0));
    this._on(document.getElementById('btnRight'), 'click', () => clickAtCursor(2));
    this._on(document.getElementById('btnMiddle'), 'click', () => clickAtCursor(1));
    this._on(document.getElementById('btnWin'), 'click', () => this._tapKey('MetaLeft', 'Meta'));
    this._on(document.getElementById('btnCtrlAltDel'), 'click', () => this._combo([
      ['ControlLeft', 'Control'], ['AltLeft', 'Alt'], ['Delete', 'Delete'],
    ]));

    const mouseMode = document.getElementById('modeMouse');
    const keyMode = document.getElementById('modeKeys');
    this._on(mouseMode, 'click', () => {
      mouseMode.classList.add('active');
      keyMode?.classList.remove('active');
      this.pad?.classList.remove('hidden');
      this.kbdEl?.classList.add('hidden');
    });
    this._on(keyMode, 'click', () => {
      keyMode.classList.add('active');
      mouseMode?.classList.remove('active');
      this.kbdEl?.classList.remove('hidden');
      this.pad?.classList.add('hidden');
      this.kbdEl?.focus({ preventScroll: true });
    });
  }

  // ---- Keyboard ----
  _modBits() {
    let bits = 0;
    if (this.mods.ctrl) bits |= MOD.ctrl;
    if (this.mods.alt) bits |= MOD.alt;
    if (this.mods.shift) bits |= MOD.shift;
    if (this.mods.meta) bits |= MOD.meta;
    return bits;
  }

  _printable(key) {
    if (key.length !== 1) return { key, text: undefined };
    let output = key;
    if (this.mods.shift) {
      output = /[a-z]/.test(key) ? key.toUpperCase() : (SHIFTED[key] || key);
    }
    return { key: output, text: output };
  }

  _pressKey(code, key) {
    const printable = this._printable(key);
    const mods = this._modBits();
    this._send({ t: 'key', code, key: printable.key, text: printable.text, kd: true, mods });
    this._send({ t: 'key', code, key: printable.key, kd: false, mods });
  }

  _tapKey(code, key) {
    this._send({ t: 'key', code, key, kd: true, mods: 0 });
    this._send({ t: 'key', code, key, kd: false, mods: 0 });
  }

  _combo(pairs) {
    let mods = 0;
    const modifierBits = (code) => {
      if (code.includes('Control')) return MOD.ctrl;
      if (code.includes('Alt')) return MOD.alt;
      if (code.includes('Shift')) return MOD.shift;
      if (code.includes('Meta')) return MOD.meta;
      return 0;
    };
    for (const [code, key] of pairs) {
      mods |= modifierBits(code);
      this._send({ t: 'key', code, key, kd: true, mods });
    }
    for (const [code, key] of pairs.slice().reverse()) {
      this._send({ t: 'key', code, key, kd: false, mods });
      mods &= ~modifierBits(code);
    }
  }

  _toggleMod(name, element) {
    const definition = MODKEYS[name];
    if (this.mods[name]) {
      this.mods[name] = false;
      this._send({ t: 'key', code: definition.code, key: definition.key, kd: false, mods: this._modBits() });
      element.classList.remove('on');
    } else {
      this.mods[name] = true;
      this._send({ t: 'key', code: definition.code, key: definition.key, kd: true, mods: this._modBits() });
      element.classList.add('on');
    }
  }

  _buildKeyboard() {
    const keyboard = this.kbdEl;
    if (!keyboard) return;
    keyboard.innerHTML = '';
    keyboard.tabIndex = 0;
    const addRow = (keys) => {
      const row = document.createElement('div');
      row.className = 'kbd-row';
      for (const key of keys) {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'kbd-key' + (key.w ? ' ' + key.w : '');
        element.textContent = key.l;
        element.setAttribute('aria-label', key.l);
        if (key.mod) this._on(element, 'click', () => this._toggleMod(key.mod, element));
        else this._on(element, 'click', () => this._pressKey(key.c, key.k));
        row.appendChild(element);
      }
      keyboard.appendChild(row);
    };

    addRow([
      { l: 'Esc', c: 'Escape', k: 'Escape' },
      ...Array.from({ length: 12 }, (_, i) => ({ l: `F${i + 1}`, c: `F${i + 1}`, k: `F${i + 1}` })),
    ]);
    addRow([
      { l: '`', c: 'Backquote', k: '`' }, { l: '1', c: 'Digit1', k: '1' }, { l: '2', c: 'Digit2', k: '2' },
      { l: '3', c: 'Digit3', k: '3' }, { l: '4', c: 'Digit4', k: '4' }, { l: '5', c: 'Digit5', k: '5' },
      { l: '6', c: 'Digit6', k: '6' }, { l: '7', c: 'Digit7', k: '7' }, { l: '8', c: 'Digit8', k: '8' },
      { l: '9', c: 'Digit9', k: '9' }, { l: '0', c: 'Digit0', k: '0' }, { l: '-', c: 'Minus', k: '-' },
      { l: '=', c: 'Equal', k: '=' }, { l: '⌫', c: 'Backspace', k: 'Backspace', w: 'wide' },
    ]);
    addRow([
      { l: 'Tab', c: 'Tab', k: 'Tab', w: 'wide' },
      ...'QWERTYUIOP'.split('').map((letter) => ({ l: letter, c: 'Key' + letter, k: letter.toLowerCase() })),
      { l: '[', c: 'BracketLeft', k: '[' }, { l: ']', c: 'BracketRight', k: ']' }, { l: '\\', c: 'Backslash', k: '\\' },
    ]);
    addRow([
      { l: 'Caps', c: 'CapsLock', k: 'CapsLock', w: 'wide' },
      ...'ASDFGHJKL'.split('').map((letter) => ({ l: letter, c: 'Key' + letter, k: letter.toLowerCase() })),
      { l: ';', c: 'Semicolon', k: ';' }, { l: "'", c: 'Quote', k: "'" }, { l: 'Enter', c: 'Enter', k: 'Enter', w: 'xwide' },
    ]);
    addRow([
      { l: 'Shift', c: 'ShiftLeft', k: 'Shift', mod: 'shift', w: 'xwide' },
      ...'ZXCVBNM'.split('').map((letter) => ({ l: letter, c: 'Key' + letter, k: letter.toLowerCase() })),
      { l: ',', c: 'Comma', k: ',' }, { l: '.', c: 'Period', k: '.' }, { l: '/', c: 'Slash', k: '/' },
      { l: 'Shift', c: 'ShiftRight', k: 'Shift', mod: 'shift', w: 'xwide' },
    ]);
    addRow([
      { l: 'Ctrl', c: 'ControlLeft', k: 'Control', mod: 'ctrl' }, { l: 'Alt', c: 'AltLeft', k: 'Alt', mod: 'alt' },
      { l: '⊞', c: 'MetaLeft', k: 'Meta', mod: 'meta' }, { l: 'Space', c: 'Space', k: ' ', w: 'xwide' },
      { l: 'Alt', c: 'AltRight', k: 'Alt', mod: 'alt' }, { l: 'Ctrl', c: 'ControlRight', k: 'Control', mod: 'ctrl' },
      { l: '⌦', c: 'Delete', k: 'Delete' }, { l: '←', c: 'ArrowLeft', k: 'ArrowLeft' },
      { l: '↑', c: 'ArrowUp', k: 'ArrowUp' }, { l: '↓', c: 'ArrowDown', k: 'ArrowDown' }, { l: '→', c: 'ArrowRight', k: 'ArrowRight' },
    ]);
  }

  _bindPhysicalKeyboard() {
    const handler = (event) => {
      const view = document.getElementById('view-controller');
      if (!view?.classList.contains('active')) return;
      if (event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      const mods = (event.ctrlKey ? MOD.ctrl : 0) | (event.altKey ? MOD.alt : 0) |
        (event.shiftKey ? MOD.shift : 0) | (event.metaKey ? MOD.meta : 0);
      const message = { t: 'key', code: event.code, key: event.key, kd: event.type === 'keydown', mods };
      if (event.type === 'keydown' && event.key.length === 1) message.text = event.key;
      this._send(message);
      event.preventDefault();
    };
    this._on(window, 'keydown', handler);
    this._on(window, 'keyup', handler);
  }

  async destroy() {
    this._abort.abort();
    this._padCleanup?.();
    this._padCleanup = null;
    if (this.peer) await this.peer.destroy();
  }
}
