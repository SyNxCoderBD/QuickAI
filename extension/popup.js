const $ = (id) => document.getElementById(id);
const DEFAULT_ICE = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];
let tabs = [];
const EMBEDDED = globalThis.QUICKAI_DEFAULT_CONFIG || {};

function message(text, tone = '') {
  $('message').textContent = text;
  $('message').className = 'message ' + tone;
}

function normalizeRoom(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

async function readSettings() {
  const stored = await chrome.storage.local.get('quickai');
  return stored.quickai || {};
}

async function loadTabs() {
  tabs = await chrome.tabs.query({});
  const select = $('targetTab');
  select.innerHTML = '';
  for (const tab of tabs) {
    if (!tab.id || tab.url?.startsWith('chrome-extension://')) continue;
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
  }
}

async function init() {
  const settings = await readSettings();
  $('room').value = normalizeRoom(settings.room || '');
  $('url').value = settings.url || EMBEDDED.url || '';
  $('anonKey').value = settings.anonKey || EMBEDDED.anonKey || '';
  $('ice').value = JSON.stringify(settings.ice || DEFAULT_ICE, null, 2);
  await loadTabs();
  if (settings.targetTabId && tabs.some((tab) => tab.id === settings.targetTabId)) {
    $('targetTab').value = String(settings.targetTabId);
  }
  $('room').addEventListener('input', () => { $('room').value = normalizeRoom($('room').value); });
}

function settingsFromForm() {
  let ice;
  try {
    ice = JSON.parse($('ice').value || '[]');
    if (!Array.isArray(ice)) throw new Error('ICE servers must be a JSON array.');
  } catch (error) {
    throw new Error(error.message);
  }
  const url = ($('url').value.trim() || EMBEDDED.url || '').replace(/\/$/, '');
  const anonKey = $('anonKey').value.trim() || EMBEDDED.anonKey || '';
  if (!url || !anonKey) throw new Error('Add your Supabase project URL and anon key.');
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
  } catch {
    throw new Error('Enter a valid http(s) Supabase project URL.');
  }
  return {
    url,
    anonKey,
    ice,
    room: normalizeRoom($('room').value),
    targetTabId: Number($('targetTab').value) || null,
  };
}

async function saveSettings(requireRoom = false) {
  const settings = settingsFromForm();
  if (requireRoom && settings.room.length < 4) throw new Error('Enter a room code with at least 4 characters.');
  await chrome.storage.local.set({ quickai: settings });
  return settings;
}

$('save').addEventListener('click', async () => {
  try {
    await saveSettings();
    message('Settings saved.', 'ok');
  } catch (error) { message(error.message, 'error'); }
});

$('host').addEventListener('click', async () => {
  try {
    const settings = await saveSettings(true);
    await chrome.tabs.create({ url: chrome.runtime.getURL('host.html') + '?room=' + encodeURIComponent(settings.room) });
    window.close();
  } catch (error) { message(error.message, 'error'); }
});

$('stop').addEventListener('click', async () => {
  try {
    const hostUrl = chrome.runtime.getURL('host.html');
    const hostTabs = (await chrome.tabs.query({})).filter((tab) => tab.url?.startsWith(hostUrl));
    if (!hostTabs.length) {
      message('No running QuickAI host tab found.');
      return;
    }
    // Runtime messaging reaches extension pages (unlike tabs.sendMessage,
    // which is intended for content scripts). All open host tabs may stop.
    await chrome.runtime.sendMessage({ type: 'QUICKAI_STOP_HOST' });
    message('Stop requested.', 'ok');
  } catch {
    message('No running QuickAI host tab found.');
  }
});

init().catch((error) => message(error.message, 'error'));
