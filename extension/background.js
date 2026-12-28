// The host tab owns the MediaStream and RTCPeerConnection. The service worker
// only handles extension lifecycle and optional popup-to-host navigation.
chrome.runtime.onInstalled.addListener(() => {
  console.log('QuickAI PC Host installed');
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'QUICKAI_OPEN_HOST') return;
  chrome.tabs.create({ url: chrome.runtime.getURL('host.html') }).then(() => {
    sendResponse({ ok: true });
  }).catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});
