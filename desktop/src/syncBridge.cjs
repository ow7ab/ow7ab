const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SYNC_PROTOCOL_VERSION = 'SYNC-V2';
const UNIFIED_CLUSTER_CODE = 'PMP-ERP-MAIN-CLUSTER';
const CLOUD_SYNC_ENDPOINT = 'https://firestore.googleapis.com/v1';
const PLATFORM = 'DESKTOP';
const ALLOWED_STATUSES = new Set(['ONLINE', 'SYNCING', 'DEGRADED', 'OFFLINE']);

function sanitizeString(value, maxLen, fallback = '') {
  const clean = String(value ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim();
  return clean ? clean.slice(0, maxLen) : fallback;
}

function isValidSyncNodeId(nodeId) {
  return /^SYNC-NODE-DESKTOP-[A-Z0-9_-]{6,48}$/.test(String(nodeId || ''));
}

function generateDesktopNodeId() {
  const randomHex = crypto.randomBytes(6).toString('hex').toUpperCase();
  return `SYNC-NODE-DESKTOP-${randomHex}`;
}

function readPersistedNodeId(stateFilePath) {
  if (!stateFilePath) return null;
  try {
    if (fs.existsSync(stateFilePath)) {
      const parsed = JSON.parse(fs.readFileSync(stateFilePath, 'utf8'));
      if (parsed && isValidSyncNodeId(parsed.nodeId)) {
        return parsed.nodeId;
      }
    }
  } catch {
    // Ignore unreadable or corrupted node state file
  }
  return null;
}

function persistNodeState(stateFilePath, state) {
  if (!stateFilePath) return;
  try {
    fs.mkdirSync(path.dirname(stateFilePath), { recursive: true });
    fs.writeFileSync(
      stateFilePath,
      JSON.stringify(
        {
          nodeId: state.nodeId,
          protocolVersion: SYNC_PROTOCOL_VERSION,
          clusterCode: UNIFIED_CLUSTER_CODE,
          platform: PLATFORM,
          lastHeartbeatAt: state.lastHeartbeatAt
        },
        null,
        2
      ),
      'utf8'
    );
  } catch {
    // Non-fatal persistence error
  }
}

/**
 * Creates the Desktop Unified Sync Server v2 bridge state holder.
 * Guarantees a stable SYNC-NODE-DESKTOP-* identity, strict SYNC-V2 protocol contract,
 * zero exposed secrets, and sanitized heartbeat telemetry.
 */
function createDesktopSyncBridge({ appVersion = '21.0.0', stateFilePath = null } = {}) {
  const persistedNodeId = readPersistedNodeId(stateFilePath);
  const initialNodeId = persistedNodeId || generateDesktopNodeId();
  const safeAppVersion = sanitizeString(appVersion, 40, '21.0.0');
  const deviceLabel = sanitizeString(`Desktop (${os.platform()} ${os.arch()})`, 96, 'Desktop');

  const state = {
    protocolVersion: SYNC_PROTOCOL_VERSION,
    platform: PLATFORM,
    clusterCode: UNIFIED_CLUSTER_CODE,
    endpoint: CLOUD_SYNC_ENDPOINT,
    nodeId: initialNodeId,
    deviceLabel,
    appVersion: safeAppVersion,
    lastHeartbeatAt: Date.now(),
    status: 'ONLINE',
    userCode: ''
  };

  persistNodeState(stateFilePath, state);

  function getSyncBridgeInfo() {
    return {
      protocolVersion: SYNC_PROTOCOL_VERSION,
      platform: PLATFORM,
      clusterCode: UNIFIED_CLUSTER_CODE,
      endpoint: CLOUD_SYNC_ENDPOINT,
      nodeId: state.nodeId,
      deviceLabel: state.deviceLabel,
      appVersion: state.appVersion,
      lastHeartbeatAt: state.lastHeartbeatAt,
      status: state.status
    };
  }

  function recordHeartbeat(payload = {}) {
    const rawStatus = sanitizeString(payload?.status, 16, 'ONLINE').toUpperCase();
    const nextStatus = ALLOWED_STATUSES.has(rawStatus) ? rawStatus : 'ONLINE';
    const requestedNodeId = sanitizeString(payload?.nodeId, 64, '');
    if (isValidSyncNodeId(requestedNodeId)) {
      state.nodeId = requestedNodeId;
    }
    const rawTs = Number(payload?.timestamp);
    state.lastHeartbeatAt = Number.isFinite(rawTs) && rawTs > 0 ? Math.floor(rawTs) : Date.now();
    state.status = nextStatus;
    state.userCode = sanitizeString(payload?.userCode, 64, state.userCode);

    persistNodeState(stateFilePath, state);
    return getSyncBridgeInfo();
  }

  return {
    getSyncBridgeInfo,
    recordHeartbeat
  };
}

module.exports = {
  SYNC_PROTOCOL_VERSION,
  UNIFIED_CLUSTER_CODE,
  CLOUD_SYNC_ENDPOINT,
  PLATFORM,
  ALLOWED_STATUSES,
  isValidSyncNodeId,
  createDesktopSyncBridge
};
