import test from 'node:test';
import assert from 'node:assert/strict';

// The web core reads localStorage when a Peer is constructed.
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const { Peer } = await import('../web/js/rtc.js');
const { Signaling } = await import('../web/js/signaling.js');

test('SDP descriptions are serialized as plain JSON objects', async () => {
  const signaling = new Signaling('ROOM', 'host', 'host');
  signaling.channel = {};
  let sent;
  signaling.send = async (kind, data, to) => {
    sent = { kind, data, to };
    return 'ok';
  };
  await signaling.sendOffer({ type: 'offer', sdp: 'v=0\r\n' }, 'controller');
  assert.equal(sent.kind, 'offer');
  assert.equal(sent.to, 'controller');
  assert.deepEqual(sent.data.sdp, { type: 'offer', sdp: 'v=0\r\n' });
});

test('host answers reach setRemoteDescription and flush early ICE', async () => {
  const host = new Peer({ role: 'host', room: 'ROOM', myId: 'host' });
  const remote = [];
  const candidates = [];
  host.pc = {
    remoteDescription: null,
    setRemoteDescription: async (description) => {
      remote.push(description);
      host.pc.remoteDescription = description;
    },
    addIceCandidate: async (candidate) => candidates.push(candidate),
  };
  host._targetId = 'controller';
  await host._handleCandidate({ from: 'controller', candidate: { candidate: 'early' } });
  assert.equal(candidates.length, 0);
  await host._handleAnswer({ from: 'controller', sdp: { type: 'answer', sdp: 'v=0\r\n' } });
  assert.equal(remote.length, 1);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].candidate, 'early');
});

test('host offers only to a present controller', async () => {
  const host = new Peer({ role: 'host', room: 'ROOM', myId: 'host' });
  const offers = [];
  host.pc = {
    createOffer: async () => ({ type: 'offer', sdp: 'offer' }),
    setLocalDescription: async function (description) { this.localDescription = description; },
  };
  host._signaling = { sendOffer: async (description, to) => offers.push({ description, to }) };
  await host._handlePeers([{ id: 'controller', role: 'controller' }]);
  assert.equal(offers.length, 1);
  assert.equal(offers[0].to, 'controller');
  await host._handlePeers([{ id: 'controller', role: 'controller' }]);
  assert.equal(offers.length, 1);
});
