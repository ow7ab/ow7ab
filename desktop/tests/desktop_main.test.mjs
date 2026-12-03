import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_ROOT = path.resolve(__dirname, '..');

const security = require(path.join(DESKTOP_ROOT, 'src', 'security.cjs'));
const { startLoopbackRendererServer } = require(path.join(DESKTOP_ROOT, 'src', 'loopbackServer.cjs'));
const {
  createDesktopSyncBridge,
  SYNC_PROTOCOL_VERSION,
  UNIFIED_CLUSTER_CODE
} = require(path.join(DESKTOP_ROOT, 'src', 'syncBridge.cjs'));

function rawHttpGet(port, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method: 'GET' }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks)
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('Desktop Security: blocks path traversal while allowing clean renderer assets', () => {
  const root = path.join(DESKTOP_ROOT, 'renderer-dist');
  const home = security.resolveSafeRendererPath(root, '/');
  assert.equal(home, path.join(root, 'index.html'));

  const asset = security.resolveSafeRendererPath(root, '/assets/ic_pmp_emblem.png?v=1');
  assert.equal(asset, path.join(root, 'assets', 'ic_pmp_emblem.png'));

  assert.equal(security.resolveSafeRendererPath(root, '/../../etc/passwd'), null);
  assert.equal(security.resolveSafeRendererPath(root, '/..\\..\\Windows\\win.ini'), null);
  assert.equal(security.resolveSafeRendererPath(root, '/%2e%2e/%2e%2e/secret'), null);
  assert.equal(security.resolveSafeRendererPath(root, '/assets/test\0.png'), null);
});

test('Desktop Security: enforces strict loopback origin, Firebase Auth popups, and external URLs', () => {
  const origin = 'http://localhost:47821';
  assert.equal(security.isTrustedLoopbackOrigin('http://localhost:47821/dashboard', origin), true);
  assert.equal(security.isTrustedLoopbackOrigin('http://localhost:47822/dashboard', origin), false);
  assert.equal(security.isTrustedLoopbackOrigin('https://evil.example.com', origin), false);

  assert.equal(security.isAllowedAuthPopupUrl('https://accounts.google.com/o/oauth2/v2/auth'), true);
  assert.equal(security.isAllowedAuthPopupUrl('https://gen-lang-client-0220128746.firebaseapp.com/__/auth/handler'), true);
  assert.equal(security.isAllowedAuthPopupUrl('http://accounts.google.com/'), false);
  assert.equal(security.isAllowedAuthPopupUrl('https://phishing.invalid/login'), false);

  assert.equal(security.isAllowedExternalUrl('https://github.com/ow7ab/ow7ab/releases'), true);
  assert.equal(security.isAllowedExternalUrl('javascript:alert(1)'), false);
  assert.equal(security.isAllowedExternalUrl('file:///C:/Windows/System32/cmd.exe'), false);
});

test('Desktop Window Bounds: clamps off-screen or undersized windows inside active display workArea', () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
  const valid = security.clampWindowBounds({ x: 100, y: 80, width: 1400, height: 900, isMaximized: false }, workArea);
  assert.deepEqual(valid, { x: 100, y: 80, width: 1400, height: 900, isMaximized: false });

  const offscreen = security.clampWindowBounds({ x: -5000, y: 5000, width: 400, height: 300, isMaximized: true }, workArea);
  assert.equal(offscreen.width, 1024);
  assert.equal(offscreen.height, 680);
  assert.equal(offscreen.isMaximized, true);
  assert.ok(offscreen.x >= 0 && offscreen.y >= 0);
});

test('Desktop Print & Update Isolation: strips scripts/iframes/handlers and rejects Android .apk assets', () => {
  const rawHtml =
    '<html><head><meta http-equiv="refresh" content="0;url=https://evil.test"><base href="https://evil.test/"></head><body onload="alert(1)"><iframe src="https://evil.test"></iframe><a href="javascript:alert(2)">x</a><a href="vbscript:msgbox(1)">y</a><h1>Report</h1><script type="text/javascript">window.onload = function() { window.print(); };</script></body></html>';
  const cleaned = security.sanitizePrintHtmlDocument(rawHtml);
  assert.equal(cleaned.includes('window.print()'), false);
  assert.equal(cleaned.includes('<iframe'), false);
  assert.equal(cleaned.includes('http-equiv="refresh"'), false);
  assert.equal(cleaned.includes('<base'), false);
  assert.equal(cleaned.includes('onload='), false);
  assert.equal(cleaned.includes('javascript:'), false);
  assert.equal(cleaned.includes('vbscript:'), false);
  assert.equal(cleaned.includes('<h1>Report</h1>'), true);

  assert.equal(security.isSafeLocalFilePath(path.join(DESKTOP_ROOT, 'renderer-dist', 'index.html')), true);
  assert.equal(security.isSafeLocalFilePath('\\\\evil-server\\share\\payload.exe'), false);
  assert.equal(security.isSafeLocalFilePath('smb://evil/share'), false);
  assert.equal(security.isSafeLocalFilePath('../secret.txt'), false);

  assert.equal(security.isValidDesktopReleaseAssetName('pmp-paints-desktop-setup-21.0.0-x64.exe'), true);
  assert.equal(security.isValidDesktopReleaseAssetName('latest.yml'), true);
  assert.equal(security.isValidDesktopReleaseAssetName('pmp-paints-latest.apk'), false);
});

test('Desktop Assets & Hardening: verifies official icons and secure BrowserWindow flags', () => {
  const icoPath = path.join(DESKTOP_ROOT, 'build', 'icon.ico');
  assert.ok(fs.existsSync(icoPath));
  assert.ok(fs.existsSync(path.join(DESKTOP_ROOT, 'build', 'icon.png')));
  assert.ok(fs.existsSync(path.join(DESKTOP_ROOT, 'build', 'tray-icon.png')));
  const icoBytes = fs.readFileSync(icoPath);
  assert.ok(icoBytes.length > 22);
  assert.equal(icoBytes.readUInt16LE(0), 0);
  assert.equal(icoBytes.readUInt16LE(2), 1);

  const mainSource = fs.readFileSync(path.join(DESKTOP_ROOT, 'src', 'main.cjs'), 'utf8');
  assert.ok(mainSource.includes('contextIsolation: true'));
  assert.ok(mainSource.includes('nodeIntegration: false'));
  assert.ok(mainSource.includes('sandbox: true'));
  assert.ok(mainSource.includes('requestSingleInstanceLock'));
  assert.ok(mainSource.includes("session.on('will-download'"));
  assert.ok(mainSource.includes('AbortController'));
  assert.ok(mainSource.includes("on('did-fail-load'"));
  assert.ok(mainSource.includes('prefs.confirmBeforeExit'));
  assert.ok(mainSource.includes('isSafeLocalFilePath('));
  assert.ok(mainSource.includes('createSandboxedPrintWindow'));
  assert.ok(mainSource.includes("on('will-navigate'"));
  assert.ok(mainSource.includes("on('web-contents-created'"));
  assert.ok(mainSource.includes("on('will-attach-webview'"));

  const preloadSource = fs.readFileSync(path.join(DESKTOP_ROOT, 'src', 'preload.cjs'), 'utf8');
  assert.ok(preloadSource.includes("contextBridge.exposeInMainWorld('pmpDesktop'"));
});

test('Desktop Loopback Server: serves ERP SPA routes, official PNG asset, CSP headers, and blocks traversal', async () => {
  const rendererDistDir = path.join(DESKTOP_ROOT, 'renderer-dist');
  const { server, port, origin } = await startLoopbackRendererServer({ rendererDistDir, preferredPort: 0 });
  try {
    assert.ok(origin.startsWith('http://localhost:'));

    const homeRes = await rawHttpGet(port, '/');
    assert.equal(homeRes.status, 200);
    assert.ok(String(homeRes.headers['content-type']).includes('text/html'));
    assert.ok(String(homeRes.headers['content-security-policy']).includes(`default-src 'self' ${origin}`));
    assert.ok(homeRes.body.toString('utf8').includes('PMP PAINTS'));

    const spaRouteRes = await rawHttpGet(port, '/dashboard');
    assert.equal(spaRouteRes.status, 200);
    assert.ok(String(spaRouteRes.headers['content-type']).includes('text/html'));

    const assetRes = await rawHttpGet(port, '/assets/ic_pmp_emblem.png');
    assert.equal(assetRes.status, 200);
    assert.equal(assetRes.headers['content-type'], 'image/png');
    assert.ok(assetRes.body.length > 1000);

    const traversalRes = await rawHttpGet(port, '/../../etc/passwd');
    assert.equal(traversalRes.status, 403);

    const missingAssetRes = await rawHttpGet(port, '/assets/does-not-exist-123.js');
    assert.equal(missingAssetRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Desktop Unified Sync Bridge v2: stable node identity, status clamping, loopback /api/sync/status, and IPC wiring', async () => {
  const os = require('os');
  const tmpStateFile = path.join(os.tmpdir(), `pmp-sync-bridge-test-${Date.now()}.json`);
  try {
    const bridgeA = createDesktopSyncBridge({ appVersion: '21.0.0', stateFilePath: tmpStateFile });
    const infoA = bridgeA.getSyncBridgeInfo();
    assert.equal(infoA.protocolVersion, SYNC_PROTOCOL_VERSION);
    assert.equal(infoA.protocolVersion, 'SYNC-V2');
    assert.equal(infoA.platform, 'DESKTOP');
    assert.equal(infoA.clusterCode, UNIFIED_CLUSTER_CODE);
    assert.equal(infoA.clusterCode, 'PMP-ERP-MAIN-CLUSTER');
    assert.equal(infoA.endpoint, 'https://firestore.googleapis.com/v1');
    assert.match(infoA.nodeId, /^SYNC-NODE-DESKTOP-[A-F0-9]{12}$/);

    // Second instance reading same state file reuses identical nodeId
    const bridgeB = createDesktopSyncBridge({ appVersion: '21.0.0', stateFilePath: tmpStateFile });
    assert.equal(bridgeB.getSyncBridgeInfo().nodeId, infoA.nodeId);

    // Heartbeat updates status and clamps invalid statuses safely to ONLINE
    const hbSyncing = bridgeA.recordHeartbeat({
      nodeId: infoA.nodeId,
      clusterCode: 'PMP-ERP-MAIN-CLUSTER',
      protocolVersion: 'SYNC-V2',
      status: 'SYNCING',
      userCode: 'ADMIN-01',
      timestamp: 1730000000000
    });
    assert.equal(hbSyncing.status, 'SYNCING');
    assert.equal(hbSyncing.lastHeartbeatAt, 1730000000000);

    const hbInvalid = bridgeA.recordHeartbeat({
      status: 'INJECTED_INVALID',
      nodeId: '../../bad-id'
    });
    assert.equal(hbInvalid.status, 'ONLINE');
    assert.equal(hbInvalid.nodeId, infoA.nodeId);

    // Loopback server exposes /api/sync/status with strict headers and SYNC-V2 payload
    const rendererDistDir = path.join(DESKTOP_ROOT, 'renderer-dist');
    const { server, port } = await startLoopbackRendererServer({
      rendererDistDir,
      preferredPort: 0,
      syncBridge: bridgeA
    });
    try {
      const syncStatusRes = await rawHttpGet(port, '/api/sync/status');
      assert.equal(syncStatusRes.status, 200);
      assert.ok(String(syncStatusRes.headers['content-type']).includes('application/json'));
      assert.ok(String(syncStatusRes.headers['cache-control']).includes('no-store'));
      assert.equal(syncStatusRes.headers['x-content-type-options'], 'nosniff');
      const json = JSON.parse(syncStatusRes.body.toString('utf8'));
      assert.equal(json.ok, true);
      assert.equal(json.active, true);
      assert.equal(json.protocolVersion, 'SYNC-V2');
      assert.equal(json.platform, 'DESKTOP');
      assert.equal(json.clusterCode, 'PMP-ERP-MAIN-CLUSTER');
      assert.equal(json.nodeId, infoA.nodeId);

      // Traversal must still be blocked with 403
      const traversalRes = await rawHttpGet(port, '/../../etc/passwd');
      assert.equal(traversalRes.status, 403);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    // IPC wiring verification in main.cjs and preload.cjs
    const mainSource = fs.readFileSync(path.join(DESKTOP_ROOT, 'src', 'main.cjs'), 'utf8');
    assert.ok(mainSource.includes("ipcMain.handle('desktop:sync-bridge-info'"));
    assert.ok(mainSource.includes("ipcMain.handle('desktop:sync-heartbeat'"));
    assert.ok(mainSource.includes('createDesktopSyncBridge'));

    const preloadSource = fs.readFileSync(path.join(DESKTOP_ROOT, 'src', 'preload.cjs'), 'utf8');
    assert.ok(preloadSource.includes("ipcRenderer.invoke('desktop:sync-bridge-info')"));
    assert.ok(preloadSource.includes("ipcRenderer.invoke('desktop:sync-heartbeat', payload)"));
  } finally {
    if (fs.existsSync(tmpStateFile)) {
      fs.unlinkSync(tmpStateFile);
    }
  }
});

