// WebRTC peer manager. The host owns the media and data channel and offers
// when a controller appears; the controller answers. Control events use JSON
// messages on the ordered 'control' data channel.
import { getConfig } from './config.js';

export const PROTO = `QuickAI control protocol v1
controller -> host:
  {t:'mmove', x, y}          normalized screen coordinates 0..1
  {t:'mdown', x, y, b}       b: 0 left, 1 middle, 2 right
  {t:'mup', x, y, b}
  {t:'wheel', dx, dy, x?, y?}
  {t:'key', code, key, kd, mods, text?}
  {t:'text', s}
  {t:'ping', ts}
host -> controller:
  {t:'pong', ts}
  {t:'screen', w, h}
`;

const noop = () => {};

export class Peer {
  constructor({ role, room, myId, onTrack, onData, onState, onLatency }) {
    this.role = role;
    this.room = room;
    this.myId = myId || crypto.randomUUID();
    this.pc = null;
    this.dc = null;
    this.stream = null;
    this.screenSize = null;
    this.onTrack = onTrack || noop;
    this.onData = onData || noop;
    this.onState = onState || noop;
    this.onLatency = onLatency || noop;
    this._signaling = null;
    this._targetId = null;
    this._pendingCandidates = [];
    this._offerInFlight = false;
    this._destroyed = false;
    this._ice = getConfig().ice;
  }

  bindSignaling(signaling) {
    this._signaling = signaling;
    const report = (error) => {
      console.warn('QuickAI WebRTC:', error);
      this.onState('error');
    };
    signaling.on('offer', (p) => {
      if (this.role === 'controller') this._handleOffer(p).catch(report);
    });
    signaling.on('answer', (p) => {
      if (this.role === 'host') this._handleAnswer(p).catch(report);
    });
    signaling.on('candidate', (p) => this._handleCandidate(p).catch(report));
    signaling.on('peers', (peers) => {
      if (this.role === 'host') this._handlePeers(peers).catch(report);
    });
    return this;
  }

  async initAsHost() {
    if (this.pc) return;
    this.pc = this._newPC();
    this.dc = this.pc.createDataChannel('control', { ordered: true });
    this._wireData(this.dc);
  }

  async initAsController() {
    if (this.pc) return;
    this.pc = this._newPC();
    this.pc.ondatachannel = (event) => {
      this.dc = event.channel;
      this._wireData(this.dc);
    };
  }

  _newPC() {
    const pc = new RTCPeerConnection({ iceServers: this._ice });
    pc.onicecandidate = (event) => {
      if (!event.candidate || !this._signaling) return;
      this._signaling.sendCandidate(event.candidate.toJSON(), this._targetId).catch((error) => {
        console.warn('Could not send ICE candidate:', error);
      });
    };
    pc.onconnectionstatechange = () => this.onState(pc.connectionState);
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed') this.onState('failed');
    };
    pc.ontrack = (event) => {
      const stream = event.streams[0] || new MediaStream([event.track]);
      this.onTrack(stream);
    };
    pc.onicecandidateerror = (event) => console.warn('ICE candidate error:', event.errorText || event);
    return pc;
  }

  async addStream(stream) {
    if (!this.pc) throw new Error('Initialize the host peer before adding media.');
    this.stream = stream;
    for (const track of stream.getTracks()) this.pc.addTrack(track, stream);
  }

  setScreenSize(w, h) {
    this.screenSize = { w, h };
    if (this.dc?.readyState === 'open') this.send({ t: 'screen', ...this.screenSize });
  }

  async _handlePeers(peers) {
    if (this.role !== 'host' || this._destroyed) return;
    const controllers = peers.filter((p) => p.role === 'controller' && p.id);
    if (!controllers.length) {
      this._targetId = null;
      return;
    }
    if (this._targetId && controllers.some((p) => p.id === this._targetId)) return;
    if (this._offerInFlight) return;
    const controller = controllers[0];
    this._targetId = controller.id;
    await this._createOffer(controller.id);
  }

  async _createOffer(toId) {
    if (!this.pc || this._offerInFlight) return;
    this._offerInFlight = true;
    try {
      const offer = await this.pc.createOffer();
      await this.pc.setLocalDescription(offer);
      await this._signaling.sendOffer(this.pc.localDescription, toId);
    } finally {
      this._offerInFlight = false;
    }
  }

  async _handleOffer(p) {
    if (!this.pc || !p.sdp) return;
    this._targetId = p.from;
    await this.pc.setRemoteDescription(p.sdp);
    await this._flushCandidates();
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    await this._signaling.sendAnswer(this.pc.localDescription, p.from);
  }

  async _handleAnswer(p) {
    if (!this.pc || !p.sdp || (this._targetId && p.from !== this._targetId)) return;
    this._targetId = p.from;
    await this.pc.setRemoteDescription(p.sdp);
    await this._flushCandidates();
  }

  async _handleCandidate(p) {
    if (!p.candidate) return;
    if (this._targetId && p.from !== this._targetId) return;
    if (!this.pc || !this.pc.remoteDescription) {
      this._pendingCandidates.push(p);
      return;
    }
    await this.pc.addIceCandidate(p.candidate);
  }

  async _flushCandidates() {
    const pending = this._pendingCandidates;
    this._pendingCandidates = [];
    for (const p of pending) {
      if (this._targetId && p.from !== this._targetId) continue;
      try { await this.pc.addIceCandidate(p.candidate); }
      catch (error) { console.warn('Queued ICE candidate failed:', error); }
    }
  }

  _wireData(dc) {
    dc.onopen = () => {
      this.onState('datachannel');
      if (this.role === 'host' && this.screenSize) this.send({ t: 'screen', ...this.screenSize });
    };
    dc.onclose = () => this.onState('closed');
    dc.onerror = () => this.onState('error');
    dc.onmessage = (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.t === 'ping') {
        this.send({ t: 'pong', ts: msg.ts });
        return;
      }
      if (msg.t === 'pong') {
        this.onLatency(Math.max(0, Date.now() - msg.ts));
        return;
      }
      this.onData(msg);
    };
  }

  send(obj) {
    if (!this.dc || this.dc.readyState !== 'open') return false;
    try {
      this.dc.send(JSON.stringify(obj));
      return true;
    } catch (error) {
      console.warn('Data channel send failed:', error);
      return false;
    }
  }

  startPing(intervalMs = 1000) {
    this.stopPing();
    this._pingTimer = setInterval(() => this.send({ t: 'ping', ts: Date.now() }), intervalMs);
  }

  stopPing() {
    clearInterval(this._pingTimer);
    this._pingTimer = null;
  }

  async destroy() {
    this._destroyed = true;
    this.stopPing();
    try { this.dc?.close(); } catch {}
    try { this.stream?.getTracks().forEach((track) => track.stop()); } catch {}
    try { this.pc?.close(); } catch {}
    this.dc = null;
    this.pc = null;
    this.stream = null;
    if (this._signaling) await this._signaling.disconnect();
  }
}
