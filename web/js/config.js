// Local configuration and room helpers. The Supabase anon key is public by design;
// never put a service-role key in this app or in the extension.
const KEY = 'quickai.config.v1';
const EMBEDDED = globalThis.QUICKAI_DEFAULT_CONFIG || {};

const DEFAULTS = {
  url: EMBEDDED.url || '',
  anonKey: EMBEDDED.anonKey || '',
  ice: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

function cloneDefaults() {
  return { ...DEFAULTS, ice: DEFAULTS.ice.map((server) => ({ ...server })) };
}

function withFallback(value, fallback = '') {
  const cleaned = String(value ?? '').trim();
  return cleaned || fallback;
}

export function getConfig() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return cloneDefaults();
    const parsed = JSON.parse(raw);
    return {
      ...cloneDefaults(),
      ...parsed,
      url: withFallback(parsed.url, DEFAULTS.url).replace(/\/$/, ''),
      anonKey: withFallback(parsed.anonKey, DEFAULTS.anonKey),
      ice: Array.isArray(parsed.ice) && parsed.ice.length ? parsed.ice : cloneDefaults().ice,
    };
  } catch {
    return cloneDefaults();
  }
}

export function setConfig(cfg) {
  const next = { ...getConfig(), ...cfg };
  next.url = withFallback(next.url, DEFAULTS.url).replace(/\/$/, '');
  next.anonKey = withFallback(next.anonKey, DEFAULTS.anonKey);
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}

export function isConfigured() {
  const c = getConfig();
  return !!(c.url && c.anonKey);
}

// Short, human-friendly room codes (no ambiguous characters).
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function makeRoomCode(len = 6) {
  let s = '';
  const arr = new Uint32Array(len);
  crypto.getRandomValues(arr);
  for (let i = 0; i < len; i++) s += ALPHABET[arr[i] % ALPHABET.length];
  return s;
}

export function normalizeRoom(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

export function makeInviteUrl(room, role = 'controller') {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', normalizeRoom(room));
  url.searchParams.set('role', role);
  return url.toString();
}
