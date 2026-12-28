// Thin wrapper around the vendored Supabase browser client.
import { getConfig } from './config.js';

let _client = null;
let _clientKey = '';

export function isConfigured() {
  const c = getConfig();
  return !!(c.url && c.anonKey);
}

// Call after changing settings so a session never keeps old credentials.
export function resetSupabase() {
  _client = null;
  _clientKey = '';
}

export function getSupabase() {
  const c = getConfig();
  if (!c.url || !c.anonKey) {
    throw new Error('Supabase is not configured. Open Settings (⚙) and add your project URL + anon key.');
  }
  const key = c.url + '|' + c.anonKey;
  if (_client && _clientKey === key) return _client;
  const supabase = globalThis.Supabase;
  if (!supabase || typeof supabase.createClient !== 'function') {
    throw new Error('Supabase client failed to load. Check web/vendor/supabase.js.');
  }
  _client = supabase.createClient(c.url, c.anonKey, {
    realtime: { params: { eventsPerSecond: 40 } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  _clientKey = key;
  return _client;
}

// Validate that we can reach Realtime without creating a database table.
export async function testConnection() {
  const sb = getSupabase();
  const name = 'qai:test:' + Math.random().toString(36).slice(2);
  const ch = sb.channel(name, { config: { broadcast: { self: true, ack: false } } });
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sb.removeChannel(ch).catch(() => {}).finally(() => fn(value));
    };
    timer = setTimeout(() => finish(reject, new Error('Timed out connecting to Supabase Realtime.')), 8000);
    ch.subscribe((status) => {
      if (status === 'SUBSCRIBED') finish(resolve, true);
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        finish(reject, new Error('Could not subscribe to Supabase Realtime: ' + status));
      }
    });
  });
}
