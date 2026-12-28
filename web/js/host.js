// Website host: share a tab/window with getDisplayMedia. This fallback previews
// control events; the Chrome extension host performs input injection.
import { Peer } from './rtc.js';
import { Signaling } from './signaling.js';

export async function startHost({ room, onState = () => {}, onTrack = () => {}, onData = () => {} }) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 30, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
  } catch (error) {
    throw new Error(error.name === 'NotAllowedError' ? 'Screen share was cancelled or blocked.' : error.message);
  }

  const myId = crypto.randomUUID();
  const signaling = new Signaling(room, myId, 'host');
  const peer = new Peer({
    role: 'host',
    room,
    myId,
    onTrack,
    onData,
    onState,
  });
  peer.bindSignaling(signaling);

  try {
    await peer.initAsHost();
    await peer.addStream(stream);
    onTrack(stream); // local preview; the controller does not send media back
    peer.setScreenSize(window.screen.width, window.screen.height);
    await signaling.connect();
    peer.startPing();
  } catch (error) {
    await peer.destroy();
    throw error;
  }

  const track = stream.getVideoTracks()[0];
  track?.addEventListener('ended', () => onState('ended'));

  return {
    peer,
    signaling,
    stream,
    stop: () => peer.destroy(),
  };
}
