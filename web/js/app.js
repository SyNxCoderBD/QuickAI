import { getConfig, setConfig, isConfigured, makeRoomCode, normalizeRoom, makeInviteUrl } from './config.js';
import { resetSupabase, testConnection } from './supabase.js';
import { startHost } from './host.js';
import { Controller } from './controller.js';

const $ = (id) => document.getElementById(id);
let room = '';
let hostSession = null;
let controller = null;
let toastTimer = null;

function showView(name) {
  document.querySelectorAll('.view').forEach((view) => view.classList.toggle('active', view.id === 'view-' + name));
  if (name === 'host') updateHostSupabaseStatus();
  if (name !== 'controller') $('connPill').classList.remove('pill-on');
}

function toast(message, isError = false) {
  const element = $('toast');
  element.textContent = message;
  element.classList.toggle('toast-error', isError);
  element.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.add('hidden'), 4500);
}

function setPill(element, text, tone = 'off') {
  if (!element) return;
  element.textContent = text;
  element.classList.remove('pill-off', 'pill-on', 'pill-warn');
  element.classList.add('pill-' + tone);
}

function requireConfig() {
  if (isConfigured()) return true;
  openSettings();
  toast('Add your Supabase project URL and anon key first.', true);
  return false;
}

function openSettings() {
  const config = getConfig();
  $('cfgUrl').value = config.url;
  $('cfgKey').value = config.anonKey;
  $('cfgIce').value = JSON.stringify(config.ice, null, 2);
  $('cfgMsg').textContent = '';
  $('settingsModal').classList.remove('hidden');
}

function closeSettings() { $('settingsModal').classList.add('hidden'); }

function saveSettings(showMessage = true) {
  let ice;
  try {
    ice = JSON.parse($('cfgIce').value || '[]');
    if (!Array.isArray(ice)) throw new Error('ICE must be a JSON array.');
  } catch (error) {
    $('cfgMsg').textContent = error.message;
    $('cfgMsg').className = 'tiny toast-error-text';
    return false;
  }
  const url = $('cfgUrl').value.trim().replace(/\/$/, '');
  const anonKey = $('cfgKey').value.trim();
  if (!url || !anonKey) {
    $('cfgMsg').textContent = 'Project URL and anon key are required.';
    $('cfgMsg').className = 'tiny toast-error-text';
    return false;
  }
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
  } catch {
    $('cfgMsg').textContent = 'Enter a valid http(s) Supabase project URL.';
    $('cfgMsg').className = 'tiny toast-error-text';
    return false;
  }
  setConfig({ url, anonKey, ice });
  resetSupabase();
  updateHostSupabaseStatus();
  $('cfgMsg').textContent = 'Saved on this device.';
  $('cfgMsg').className = 'tiny muted';
  if (showMessage) toast('Supabase settings saved.');
  return true;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  }
}

function setRoom(code) {
  room = normalizeRoom(code);
  $('roleRoom').textContent = room;
  $('hostRoom').textContent = room;
  $('ctrlRoom').textContent = 'Room ' + room;
}

function chooseRoom(code) {
  if (!requireConfig()) return;
  setRoom(code);
  if (room.length < 4) {
    toast('Enter a room code with at least 4 characters.', true);
    return;
  }
  showView('role');
}

function controllerState(state) {
  const labels = {
    new: 'Connecting…', connecting: 'Connecting…', connected: 'Connected',
    datachannel: 'Live', disconnected: 'Disconnected', failed: 'Connection failed',
    closed: 'Disconnected', error: 'Connection error', ended: 'Disconnected',
  };
  const tone = ['connected', 'datachannel'].includes(state) ? 'on' : ['failed', 'error', 'closed'].includes(state) ? 'off' : 'warn';
  setPill($('ctrlState'), labels[state] || state, tone);
  setPill($('connPill'), labels[state] || state, tone);
}

async function startController() {
  if (controller || !room) return;
  if (!requireConfig()) return;
  showView('controller');
  controllerState('connecting');
  $('ctrlLatency').textContent = '-- ms';
  const next = new Controller({
    room,
    onState: controllerState,
    onLatency: (ms) => { $('ctrlLatency').textContent = Math.round(ms) + ' ms'; },
  });
  controller = next;
  try {
    await next.start();
    // Connection events may already have arrived while subscribing; do not
    // overwrite a Live state with the initial connecting label.
  } catch (error) {
    console.error(error);
    controllerState('error');
    toast(error.message || 'Could not join the room.', true);
    await next.destroy();
    if (controller === next) controller = null;
  }
}

async function leaveController() {
  const next = controller;
  controller = null;
  if (next) await next.destroy();
  $('remoteVideo').srcObject = null;
  $('ctrlHint').classList.remove('hidden');
  showView('home');
}

function updateHostSupabaseStatus() {
  const element = $('hostSupabase');
  if (!element) return;
  const configured = isConfigured();
  element.textContent = configured
    ? 'Supabase: preconfigured with public client key'
    : 'Supabase: settings required';
  element.classList.toggle('toast-error-text', !configured);
}

function hostState(state) {
  const labels = {
    new: 'Waiting for controller…', connecting: 'Connecting…', connected: 'Controller connected',
    datachannel: 'Controller connected', disconnected: 'Controller disconnected',
    failed: 'Connection failed', closed: 'Controller disconnected', error: 'Connection error', ended: 'Screen share ended',
  };
  const tone = ['connected', 'datachannel'].includes(state) ? 'on' : ['failed', 'error'].includes(state) ? 'off' : 'warn';
  setPill($('hostConn'), labels[state] || state, tone);
  if (state === 'ended') toast('The shared screen stopped. Start sharing again to reconnect.', true);
}

function hostData(message) {
  if (!['mmove', 'mdown', 'mup'].includes(message.t)) return;
  const overlay = $('hostOverlay');
  overlay.classList.remove('hidden');
  let dot = overlay.querySelector('.dot');
  if (!dot) {
    dot = document.createElement('div');
    dot.className = 'dot';
    overlay.appendChild(dot);
  }
  dot.style.left = (message.x * 100) + '%';
  dot.style.top = (message.y * 100) + '%';
}

async function startWebHost() {
  if (hostSession || !room || !requireConfig()) return;
  setPill($('hostConn'), 'Requesting screen…', 'warn');
  try {
    const session = await startHost({
      room,
      onState: hostState,
      onData: hostData,
      onTrack: (stream) => {
        $('hostVideo').srcObject = stream;
        $('hostVideo').play().catch(() => {});
      },
    });
    hostSession = session;
    if (session.peer.dc?.readyState !== 'open') hostState('new');
  } catch (error) {
    console.error(error);
    hostState('error');
    toast(error.message || 'Could not start screen sharing.', true);
  }
}

async function leaveHost() {
  const session = hostSession;
  hostSession = null;
  if (session) await session.stop();
  $('hostVideo').srcObject = null;
  $('hostOverlay').classList.add('hidden');
  showView('home');
}

// Home and room selection
$('btnCreate').addEventListener('click', () => {
  if (!requireConfig()) return;
  setRoom(makeRoomCode());
  showView('role');
});
$('btnJoin').addEventListener('click', () => chooseRoom($('joinCode').value));
$('joinCode').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') chooseRoom(event.target.value);
});
$('joinCode').addEventListener('input', (event) => {
  event.target.value = normalizeRoom(event.target.value);
});
$('btnRoleBack').addEventListener('click', () => showView('home'));
$('btnPickHost').addEventListener('click', () => {
  $('hostRoom').textContent = room;
  hostState('new');
  showView('host');
});
$('btnPickController').addEventListener('click', startController);

// Host actions
$('btnWebShare').addEventListener('click', startWebHost);
$('btnHostLeave').addEventListener('click', leaveHost);
$('btnCopyLink').addEventListener('click', async () => {
  const copied = await copyText(makeInviteUrl(room));
  toast(copied ? 'Controller invite link copied.' : 'Could not copy the invite link.', !copied);
});
$('btnExtHost').addEventListener('click', async () => {
  const copied = await copyText(room);
  toast(copied
    ? `Room ${room} copied. Open the QuickAI extension popup and choose Host this PC.`
    : `Open the QuickAI extension popup and enter room ${room}.`, !copied);
});

// Controller actions
$('btnCtrlLeave').addEventListener('click', leaveController);
$('btnCtrlFull').addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await $('view-controller').requestFullscreen();
  } catch {
    toast('Fullscreen is not available in this browser.', true);
  }
});

// Settings
$('btnSettings').addEventListener('click', openSettings);
$('btnSettingsClose').addEventListener('click', closeSettings);
$('settingsModal').addEventListener('click', (event) => {
  if (event.target === $('settingsModal')) closeSettings();
});
$('btnCfgSave').addEventListener('click', () => saveSettings());
$('btnCfgTest').addEventListener('click', async () => {
  if (!saveSettings(false)) return;
  $('cfgMsg').textContent = 'Testing Realtime…';
  $('cfgMsg').className = 'tiny muted';
  try {
    await testConnection();
    $('cfgMsg').textContent = 'Realtime connection successful.';
    $('cfgMsg').className = 'tiny ok-text';
  } catch (error) {
    $('cfgMsg').textContent = error.message;
    $('cfgMsg').className = 'tiny toast-error-text';
  }
});

window.addEventListener('beforeunload', () => {
  hostSession?.stop();
  controller?.destroy();
});

// Invite links can open directly into the controller experience. Credentials
// always remain in local settings and are never embedded in the link.
async function init() {
  const params = new URLSearchParams(location.search);
  const invitedRoom = normalizeRoom(params.get('room'));
  if (invitedRoom) {
    setRoom(invitedRoom);
    $('joinCode').value = invitedRoom;
    if (params.get('role') === 'controller' && isConfigured()) {
      await startController();
    } else {
      showView('role');
      if (invitedRoom) toast('Choose how to join room ' + invitedRoom + '.');
    }
  }
}

init();
