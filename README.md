# QuickAI

QuickAI is a cloud-signaled screen-sharing and remote-control prototype. A phone or computer opens a website as the controller; a Chrome PC hosts the screen over WebRTC. Supabase Realtime provides ephemeral broadcast + presence signaling, so no database tables or separate signaling server are needed.

## What is included

- **`web/`** — responsive controller and browser-host website.
  - Trackpad with tap, drag, two-finger scroll, and long-press right click.
  - Mouse buttons, scrolling, modifier keys, and a full on-screen keyboard.
  - Invite links, fullscreen, connection/latency status, and Supabase settings.
  - A `getDisplayMedia` browser-share fallback for tab/window preview.
- **`extension/`** — Manifest V3 Chrome PC host.
  - Real desktop/tab/window capture through `chrome.desktopCapture`.
  - WebRTC host and control data channel.
  - Input injection through `chrome.debugger` into a selected Chrome tab.
- **Vendored Supabase clients** — `web/vendor/supabase.js` and `extension/vendor/supabase.js`; no runtime CDN is required.
- **`server.js`** — zero-dependency local static server.

## Important control boundary

The controller itself needs **no download**. The PC host extension is needed for real input injection. The website's browser-share mode is a view/preview fallback; a normal web page cannot inject OS input into another device.

Chrome debugger input is scoped to the **selected tab's viewport**, not the entire operating system. Tab capture plus selecting that same tab as the input target gives the most accurate coordinates. Screen/window capture can be shared, but debugger mouse coordinates are still mapped to the selected tab. OS-wide mouse/keyboard control, secure-attention shortcuts such as a real Ctrl+Alt+Del, and phone-OS control require a native companion/accessibility implementation and are not claimed by this extension-only version.

## 1. Supabase configuration

The provided website and Brave ZIPs are preconfigured with the connected **Sayon Chat** project's public URL and publishable client key (the current client-side equivalent of an anon key). You do not need to enter them manually. The defaults are in `js/default-config.js`; the website settings and extension popup can override them.

At packaging time, Supabase reported the project as **INACTIVE / no active services**. Activate or resume the project before testing Realtime; I have not changed its state.

For another project, replace the Project URL and public client key in the website settings and extension popup, or edit `js/default-config.js`. No SQL tables are required. Broadcast and presence are ephemeral channel state. The default configuration includes public Google STUN servers. For reliable connections across restrictive NATs, add your own TURN server as an ICE server in both settings screens; STUN alone cannot guarantee a connection on every network.

Do **not** use a Supabase service-role or secret key in either client. The publishable/anon key is public by design, and room codes are not a substitute for authentication.

## 2. Run or deploy the website

For local desktop testing:

```bash
npm start
# open http://localhost:8080
```

The server binds to `0.0.0.0`; set `PORT` to use another port. For a phone, deploy the contents of `web/` to an HTTPS static host (or use an HTTPS tunnel). WebRTC and capture APIs should be used in a secure context; do not rely on a phone opening a plain-HTTP LAN address.

## 3. Host the PC

1. Open `chrome://extensions`, enable **Developer mode**, and choose **Load unpacked**.
2. Select this repository's **`extension/`** directory.
3. Open the QuickAI extension popup. Enter a room code (for example, `K7M2Q9`), select the Chrome tab that should receive input, and confirm the preconfigured Supabase settings (or replace them with another project).
4. Click **Host this PC**. In the host tab, choose **Tab**, **Window**, or **Screen**, then allow capture.
5. For accurate input, choose **Tab** capture and select that same tab as the input target. The host tab focuses the input target when control begins; use the extension popup or host tab to stop.

The host page must remain open while the session is active. Use **Stop host** in the extension popup or **Stop** in the host tab to end it cleanly.

## 4. Connect from a phone or computer

1. In the website, choose **Create session**, or enter the host's room code and choose **Join**.
2. Choose **Control a device** (an invite link with `?room=CODE&role=controller` can open this flow directly).
3. Wait for the host's video and the Live status. The controller sends input over the WebRTC data channel; Supabase is used only for signaling.

A room currently supports one active controller at a time. Use a fresh room code for another session.

### Controller gestures

- **Drag:** move the remote cursor.
- **Tap:** left click (or the selected mouse button).
- **Two fingers:** scroll.
- **Long press:** right click.
- **Keyboard mode:** letters, numbers, function keys, navigation, Enter, Backspace, Space, and toggleable Ctrl/Alt/Shift/Meta modifiers.
- A physical keyboard can also be used while the controller view is active.

## How it works

1. Both sides join the same ephemeral Supabase Realtime channel named from the room code.
2. Presence announces host/controller peer IDs.
3. The host creates an offer when it sees a controller; the controller answers.
4. ICE candidates are routed to the peer and queued until the remote description is ready.
5. Media travels over WebRTC. Mouse, wheel, and keyboard messages travel over the ordered `control` data channel.
6. Ping/pong messages provide round-trip latency display.

## Project layout

```text
web/
  index.html          views, settings, controller and host markup
  css/styles.css      responsive dark UI
  js/app.js           view and session wiring
  js/controller.js    trackpad and on-screen keyboard
  js/host.js          browser getDisplayMedia host fallback
  js/rtc.js           WebRTC peer and control protocol
  js/signaling.js     Supabase broadcast + presence signaling
  js/config.js        local settings and room helpers
  js/default-config.js preconfigured public Supabase client settings
  js/supabase.js      vendored-client wrapper and connection test
extension/
  manifest.json       MV3 permissions and extension entry points
  popup.*             extension settings and host launcher
  host.html/host.js   capture, WebRTC host, and debugger input
  js/                 copies of the shared web core modules
  vendor/supabase.js  vendored Supabase client
server.js             local static server
```

After changing `web/js/{config,supabase,signaling,rtc}.js`, copy those files to `extension/js/` so the extension host uses the same protocol implementation.

## Checks

```bash
npm run check
npm test
```

The check validates the server and the main browser/extension JavaScript files. The tests cover SDP serialization, host-answer routing, early ICE queuing, and host offer routing. A real end-to-end test still requires Chrome, a Supabase project, and two devices or browser contexts.
