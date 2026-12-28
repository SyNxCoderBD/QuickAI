const $ = (id) => document.getElementById(id);
const EMBEDDED = globalThis.QUICKAI_DEFAULT_CONFIG || {};

let session = null;
let targetTabId = null;
let attached = false;
let stopping = false;
let starting = false;
let viewport = { width: 1280, height: 720 };
let pressedMouse = 0;
let pressedKeys = new Set();
let targetFocused = false;
let inputQueue = Promise.resolve();

function normalizeRoom(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

function setStatus(text, tone = '') {
  $('status').textContent = text;
  $('status').className = 'pill ' + tone;
}

function setMessage(text, tone = '') {
  $('message').textContent = text;
  $('message').className = 'message ' + tone;
}

async function loadModules() {
  const stored = await chrome.storage.local.get('quickai');
  const settings = stored.quickai || {};
  const config = await import('./js/config.js');
  const configValues = {
    url: settings.url || EMBEDDED.url || '',
    anonKey: settings.anonKey || EMBEDDED.anonKey || '',
  };
  if (Array.isArray(settings.ice) && settings.ice.length) configValues.ice = settings.ice;
  config.setConfig(configValues);
  const [{ Peer }, { Signaling }, { resetSupabase }] = await Promise.all([
    import('./js/rtc.js'),
    import('./js/signaling.js'),
    import('./js/supabase.js'),
  ]);
  resetSupabase();
  return { Peer, Signaling };
}

async function loadTabs(preferredId) {
  const allTabs = await chrome.tabs.query({});
  const select = $('targetTab');
  select.innerHTML = '';
  const hostUrl = chrome.runtime.getURL('host.html');
  for (const tab of allTabs) {
    if (!tab.id || tab.url === hostUrl || tab.url?.startsWith('chrome-extension://')) continue;
    const option = document.createElement('option');
    option.value = String(tab.id);
    option.textContent = `${tab.title || 'Untitled tab'} (#${tab.id})`;
    select.appendChild(option);
  }
  if (!select.options.length) {
    select.innerHTML = '<option value="">Open a Chrome tab first</option>';
    select.disabled = true;
  } else {
    select.disabled = false;
    if (preferredId && allTabs.some((tab) => tab.id === preferredId)) select.value = String(preferredId);
  }
}

async function init() {
  const stored = await chrome.storage.local.get('quickai');
  const settings = stored.quickai || {};
  const supabaseConfigured = Boolean(
    (settings.url || EMBEDDED.url) && (settings.anonKey || EMBEDDED.anonKey),
  );
  const supabaseStatus = $('supabaseStatus');
  if (supabaseStatus) {
    supabaseStatus.textContent = supabaseConfigured
      ? 'Supabase: preconfigured with public client key'
      : 'Supabase: configuration missing';
  }
  const queryRoom = new URLSearchParams(location.search).get('room');
  $('room').value = normalizeRoom(queryRoom || settings.room || '');
  await loadTabs(settings.targetTabId);
  $('room').addEventListener('input', () => { $('room').value = normalizeRoom($('room').value); });
}
init().catch((error) => setMessage(error.message, 'error'));

function chooseSource() {
  return new Promise((resolve, reject) => {
    chrome.desktopCapture.chooseDesktopMedia(['screen', 'window', 'tab'], null, (sourceId) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else if (!sourceId) reject(new Error('Screen selection was cancelled.'));
      else resolve(sourceId);
    });
  });
}

function debuggerCommand(method, params = {}) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId: targetTabId }, method, params, (result) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(result);
    });
  });
}

async function attachTarget(tabId) {
  targetTabId = tabId;
  await new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, '1.3', () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve();
    });
  });
  attached = true;
  try {
    await debuggerCommand('Runtime.enable');
    await debuggerCommand('Page.enable');
    const result = await debuggerCommand('Runtime.evaluate', {
      expression: '({ width: innerWidth, height: innerHeight })',
      returnByValue: true,
    });
    if (result?.result?.value?.width && result?.result?.value?.height) {
      viewport = result.result.value;
    }
  } catch (error) {
    await detachTarget();
    throw error;
  }
}

async function detachTarget() {
  if (!attached || !targetTabId) return;
  attached = false;
  await new Promise((resolve) => {
    chrome.debugger.detach({ tabId: targetTabId }, () => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

async function focusTarget() {
  if (targetFocused || !targetTabId) return;
  await new Promise((resolve) => {
    chrome.tabs.update(targetTabId, { active: true }, () => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
  targetFocused = true;
}

function virtualKey(code, key) {
  const named = {
    Backspace: 8, Tab: 9, Enter: 13, Shift: 16, Control: 17, Alt: 18,
    CapsLock: 20, Escape: 27, Space: 32, PageUp: 33, PageDown: 34, End: 35, Home: 36,
    ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
    Meta: 91, ContextMenu: 93,
  };
  if (named[key]) return named[key];
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return 111 + Number(key.slice(1));
  if (/^[a-z]$/i.test(key)) return key.toUpperCase().charCodeAt(0);
  if (/^[0-9]$/.test(key)) return key.charCodeAt(0);
  const codeMatch = /^Key([A-Z])$/.exec(code);
  if (codeMatch) return codeMatch[1].charCodeAt(0);
  const digitMatch = /^Digit([0-9])$/.exec(code);
  if (digitMatch) return digitMatch[1].charCodeAt(0);
  return 0;
}

function point(message) {
  const x = Number.isFinite(message.x) ? Math.max(0, Math.min(1, message.x)) : 0.5;
  const y = Number.isFinite(message.y) ? Math.max(0, Math.min(1, message.y)) : 0.5;
  return { x: x * viewport.width, y: y * viewport.height };
}

async function dispatchInput(message) {
  if (!session || !attached) return;
  if (message.t === 'text') {
    await focusTarget();
    await debuggerCommand('Input.insertText', { text: String(message.s || '') });
    return;
  }
  if (['mmove', 'mdown', 'mup', 'wheel'].includes(message.t)) {
    await focusTarget();
    const p = point(message);
    const button = ['left', 'middle', 'right'][message.b] || 'left';
    const bit = [1, 4, 2][message.b] || 1;
    if (message.t === 'mmove') {
      await debuggerCommand('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: p.x, y: p.y, button: 'none', buttons: pressedMouse,
      });
    } else if (message.t === 'mdown') {
      pressedMouse |= bit;
      await debuggerCommand('Input.dispatchMouseEvent', {
        type: 'mousePressed', x: p.x, y: p.y, button, buttons: pressedMouse, clickCount: 1,
      });
    } else if (message.t === 'mup') {
      pressedMouse &= ~bit;
      await debuggerCommand('Input.dispatchMouseEvent', {
        type: 'mouseReleased', x: p.x, y: p.y, button, buttons: pressedMouse, clickCount: 1,
      });
    } else {
      await debuggerCommand('Input.dispatchMouseEvent', {
        type: 'mouseWheel', x: p.x, y: p.y, deltaX: Number(message.dx) || 0,
        deltaY: Number(message.dy) || 0, button: 'none', buttons: pressedMouse,
      });
    }
    return;
  }
  if (message.t === 'key') {
    await focusTarget();
    const code = String(message.code || '');
    const key = String(message.key || '');
    const vk = virtualKey(code, key);
    const params = {
      type: message.kd ? 'keyDown' : 'keyUp',
      code,
      key,
      modifiers: Number(message.mods) || 0,
    };
    if (vk) {
      params.windowsVirtualKeyCode = vk;
      params.nativeVirtualKeyCode = vk;
    }
    if (message.kd && message.text) params.text = String(message.text);
    else if (message.kd && key === 'Enter') params.text = '\r';
    if (message.kd) pressedKeys.add(code || key);
    else pressedKeys.delete(code || key);
    await debuggerCommand('Input.dispatchKeyEvent', params);
  }
}

function enqueueInput(message) {
  // CDP events must retain their order, especially key down/up and click down/up.
  inputQueue = inputQueue.then(() => dispatchInput(message)).catch((error) => {
    console.warn('QuickAI input:', error);
    setMessage('Input could not be delivered: ' + error.message, 'error');
  });
}

async function releaseInputs() {
  if (!attached) return;
  const releases = [];
  for (const code of pressedKeys) {
    releases.push(debuggerCommand('Input.dispatchKeyEvent', { type: 'keyUp', code, key: code, modifiers: 0 }));
  }
  pressedKeys.clear();
  if (pressedMouse) {
    for (const [bit, button] of [[1, 'left'], [2, 'right'], [4, 'middle']]) {
      if (pressedMouse & bit) {
        pressedMouse &= ~bit;
        releases.push(debuggerCommand('Input.dispatchMouseEvent', {
          type: 'mouseReleased', x: 0, y: 0, button, buttons: pressedMouse, clickCount: 1,
        }));
      }
    }
  }
  await Promise.allSettled(releases);
}

async function stopHost() {
  if (stopping) return;
  stopping = true;
  try {
    await releaseInputs();
    if (session?.peer) await session.peer.destroy();
    else session?.stream?.getTracks().forEach((track) => track.stop());
  } finally {
    try { await detachTarget(); } catch {}
    session = null;
    targetTabId = null;
    targetFocused = false;
    pressedMouse = 0;
    pressedKeys.clear();
    $('preview').srcObject = null;
    $('empty').style.display = 'grid';
    $('start').disabled = false;
    $('stop').disabled = true;
    setStatus('Not hosting');
    setMessage('Host stopped.');
    stopping = false;
  }
}

async function startHost() {
  if (session || starting) return;
  starting = true;
  $('start').disabled = true;
  setMessage('');
  try {
    const room = normalizeRoom($('room').value);
    const tabId = Number($('targetTab').value);
    if (room.length < 4) throw new Error('Enter a room code with at least 4 characters.');
    if (!tabId) throw new Error('Select a Chrome tab for input injection.');
    const stored = await chrome.storage.local.get('quickai');
    const supabaseUrl = stored.quickai?.url || EMBEDDED.url;
    const supabaseAnonKey = stored.quickai?.anonKey || EMBEDDED.anonKey;
    if (!supabaseUrl || !supabaseAnonKey) {
      throw new Error('Supabase settings are missing.');
    }
    // Reload settings at start time in case the popup was changed after this
    // host tab was opened. Dynamic imports are cached by the browser.
    const { Peer, Signaling } = await loadModules();
    setStatus('Choose a screen…', 'warn');
    const sourceId = await chooseSource();
    setMessage('Requesting screen capture…');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: sourceId,
          maxWidth: 3840,
          maxHeight: 2160,
          maxFrameRate: 30,
        },
      },
    });
    try {
      await attachTarget(tabId);
      const myId = crypto.randomUUID();
      const signaling = new Signaling(room, myId, 'host');
      const peer = new Peer({
        role: 'host', room, myId,
        onData: enqueueInput,
        onState: (state) => {
          const labels = { connected: 'Controller connected', datachannel: 'Controller connected', connecting: 'Connecting…', disconnected: 'Controller disconnected', failed: 'Connection failed', closed: 'Controller disconnected', error: 'Connection error' };
          setStatus(labels[state] || 'Waiting for controller', ['connected', 'datachannel'].includes(state) ? 'on' : ['failed', 'error'].includes(state) ? 'off' : 'warn');
        },
        onLatency: (ms) => { $('latency').textContent = Math.round(ms) + ' ms'; },
      });
      peer.bindSignaling(signaling);
      await peer.initAsHost();
      await peer.addStream(stream);
      const videoSettings = stream.getVideoTracks()[0]?.getSettings() || {};
      peer.setScreenSize(videoSettings.width || window.screen.width, videoSettings.height || window.screen.height);
      $('preview').srcObject = stream;
      $('preview').play().catch(() => {});
      $('empty').style.display = 'none';
      session = { peer, signaling, stream, room, targetTabId: tabId };
      await signaling.connect();
      peer.startPing();
      if (peer.dc?.readyState !== 'open') setStatus('Waiting for controller', 'warn');
      setMessage('Hosting room ' + room + '. Open the controller invite on your phone.', 'ok');
      $('stop').disabled = false;
      await focusTarget();
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      if (session?.peer) await session.peer.destroy();
      session = null;
      // Clear the session first so debugger detach events cannot recursively
      // trigger stopHost while this failed start is being cleaned up.
      try { await detachTarget(); } catch {}
      throw error;
    }
  } catch (error) {
    console.error(error);
    setStatus('Not hosting', 'off');
    setMessage(error.message || 'Could not start hosting.', 'error');
    $('start').disabled = false;
    $('stop').disabled = true;
  } finally {
    starting = false;
    if (!session) $('start').disabled = false;
  }
}

$('start').addEventListener('click', startHost);
$('stop').addEventListener('click', () => stopHost().catch((error) => setMessage(error.message, 'error')));

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId === targetTabId && !stopping && session) {
    setMessage('The input target detached. Stop and start hosting again.', 'error');
    stopHost();
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === targetTabId && session && !stopping) {
    setMessage('The input target tab was closed.', 'error');
    stopHost();
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'QUICKAI_STOP_HOST') return;
  stopHost().then(() => sendResponse({ ok: true })).catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});
