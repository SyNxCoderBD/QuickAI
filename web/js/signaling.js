// Supabase Realtime signaling: ephemeral broadcast messages + presence.
// No database tables or separate signaling server are required.
import { getSupabase } from './supabase.js';

export class Signaling {
  constructor(room, myId, role) {
    this.room = room;
    this.myId = myId;
    this.role = role;
    this.channel = null;
    this.handlers = { offer: () => {}, answer: () => {}, candidate: () => {}, peers: () => {} };
  }

  on(event, cb) {
    if (event in this.handlers) this.handlers[event] = cb;
    return this;
  }

  async connect() {
    if (this.channel) return;
    const sb = getSupabase();
    this.channel = sb.channel('quickai:' + this.room, {
      config: {
        broadcast: { self: false, ack: true },
        // Use Supabase's default presence key; peer ids live in the tracked payload.
        presence: {},
      },
    });

    this.channel.on('broadcast', { event: 'signal' }, ({ payload }) => {
      if (!payload || payload.from === this.myId) return;
      if (payload.to && payload.to !== this.myId && payload.to !== this.role) return;
      if (!Object.prototype.hasOwnProperty.call(this.handlers, payload.kind)) return;
      this.handlers[payload.kind](payload);
    });

    this.channel.on('presence', { event: 'sync' }, () => this._emitPeers());

    await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) reject(new Error('Signaling subscribe timed out.'));
        settled = true;
      }, 10000);
      this.channel.subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          try {
            await this.channel.track({ id: this.myId, role: this.role, ts: Date.now() });
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              this._emitPeers();
              resolve();
            }
          } catch (error) {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(error);
            }
          }
        } else if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') && !settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('Signaling channel error: ' + status));
        }
      });
    });
  }

  _emitPeers() {
    if (!this.channel) return;
    const state = this.channel.presenceState();
    const seen = new Set();
    const peers = [];
    for (const entries of Object.values(state)) {
      for (const peer of entries || []) {
        if (!peer || peer.id === this.myId || seen.has(peer.id)) continue;
        seen.add(peer.id);
        peers.push(peer);
      }
    }
    this.handlers.peers(peers);
  }

  async send(kind, data = {}, to = null) {
    if (!this.channel) throw new Error('Signaling is not connected.');
    const result = await this.channel.send({
      type: 'broadcast',
      event: 'signal',
      payload: { from: this.myId, role: this.role, to, kind, ...data },
    });
    if (result && result !== 'ok') throw new Error('Supabase broadcast failed: ' + result);
    return result;
  }

  sendOffer(description, to) {
    // RTCSessionDescription properties can be prototype getters; always send
    // a plain object so Supabase's JSON serializer preserves type and SDP.
    const sdp = { type: description.type, sdp: description.sdp };
    return this.send('offer', { sdp }, to);
  }
  sendAnswer(description, to) {
    const sdp = { type: description.type, sdp: description.sdp };
    return this.send('answer', { sdp }, to);
  }
  sendCandidate(candidate, to) { return this.send('candidate', { candidate }, to); }

  async disconnect() {
    if (!this.channel) return;
    const channel = this.channel;
    this.channel = null;
    try {
      const sb = getSupabase();
      await sb.removeChannel(channel);
    } catch {
      // The channel may already have been removed by the browser.
    }
  }
}
