/**
 * PMP PAINTS Unified Cross-Platform Sync Server v2 (SYNC-V2)
 *
 * 1:1 mirror of Android `UnifiedSyncServerEngine.kt` and Desktop `syncBridge.cjs`.
 * Connects Android, Web, and Windows Desktop over a single hardened Firestore cluster:
 * `/erp_clusters/PMP-ERP-MAIN-CLUSTER/{sync_nodes | sync_events | sync_checkpoints}`
 */

import {
  collection,
  doc,
  getDocsFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Unsubscribe
} from 'firebase/firestore';
import {
  auth,
  CLOUD_SYNC_ENDPOINT,
  DEFAULT_CLUSTER_CODE,
  DEFAULT_DATABASE_ID,
  firestore,
  SYNC_PROTOCOL_VERSION
} from '../config/firebaseConfig';
import { getDesktopBridge, isDesktopApp } from '../utils/desktopBridge';
import { safeStorageGet, safeStorageSet } from '../utils/safeStorage';
import { CloudErrorLogger } from './CloudErrorLogger';

export type SyncPlatform = 'ANDROID' | 'WEB' | 'DESKTOP';
export type SyncNodeStatus = 'ONLINE' | 'SYNCING' | 'DEGRADED' | 'OFFLINE';
export type SyncEventAction = 'UPSERT' | 'DELETE' | 'REVERSE' | 'FULL_SYNC' | 'HEARTBEAT';

export const UNIFIED_CLUSTER_CODE = DEFAULT_CLUSTER_CODE;
export const UNIFIED_PROTOCOL_VERSION = SYNC_PROTOCOL_VERSION;
export const UNIFIED_SYNC_ENDPOINT = CLOUD_SYNC_ENDPOINT;
export const SUPPORTED_SYNC_PLATFORMS: readonly SyncPlatform[] = ['ANDROID', 'WEB', 'DESKTOP'] as const;

export const SYNC_V2_COLLECTIONS = {
  NODES: 'sync_nodes',
  EVENTS: 'sync_events',
  CHECKPOINTS: 'sync_checkpoints'
} as const;

export interface SyncPlatformNode {
  id: string;
  nodeId: string;
  uid: string;
  platform: SyncPlatform;
  protocolVersion: 'SYNC-V2';
  userCode: string;
  username: string;
  branch: string;
  appVersion: string;
  deviceLabel: string;
  status: SyncNodeStatus;
  active: boolean;
  lastHeartbeatAt: number;
  updatedAt: number;
}

export interface CrossPlatformSyncEvent {
  id: string;
  eventId: string;
  actorUid: string;
  nodeId: string;
  platform: SyncPlatform;
  protocolVersion: 'SYNC-V2';
  collection: string;
  docId: string;
  action: SyncEventAction;
  summary: string;
  createdAt: number;
}

export interface UnifiedSyncHealthReport {
  ok: boolean;
  protocolVersion: 'SYNC-V2';
  clusterCode: string;
  databaseId: string;
  endpoint: string;
  localPlatform: SyncPlatform;
  localNodeId: string;
  activeNodeCount: number;
  activePlatforms: SyncPlatform[];
  latencyMs: number;
  message: string;
}

const NODE_ID_STORAGE_KEY = 'pmp_sync_v2_node_id';

function sanitizeSyncId(raw: string, fallback: string): string {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/^-+|-+$/g, '');
  return (clean || fallback).slice(0, 120);
}

function normalizeTimestampMillis(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (val && typeof val === 'object' && typeof (val as any).seconds === 'number') {
    return (val as any).seconds * 1000;
  }
  return 0;
}

export function detectSyncPlatform(): SyncPlatform {
  return isDesktopApp() ? 'DESKTOP' : 'WEB';
}

export function resolveCanonicalCluster(clusterCode?: string | null): string {
  const trimmed = String(clusterCode || '').trim();
  return trimmed === UNIFIED_CLUSTER_CODE ? trimmed : UNIFIED_CLUSTER_CODE;
}

export function getOrCreateSyncNodeId(): string {
  const platform = detectSyncPlatform();
  const saved = safeStorageGet(NODE_ID_STORAGE_KEY);
  if (saved && saved.startsWith(`SYNC-NODE-${platform}-`)) {
    return sanitizeSyncId(saved, `SYNC-NODE-${platform}`);
  }
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()
      : `${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const generated = sanitizeSyncId(`SYNC-NODE-${platform}-${rand}`, `SYNC-NODE-${platform}`);
  safeStorageSet(NODE_ID_STORAGE_KEY, generated);
  return generated;
}

async function resolveNodeIdentity(): Promise<{ nodeId: string; platform: SyncPlatform; deviceLabel: string; appVersion: string }> {
  const platform = detectSyncPlatform();
  const bridge = getDesktopBridge();
  if (bridge && typeof bridge.getSyncBridgeInfo === 'function') {
    try {
      const info = await bridge.getSyncBridgeInfo();
      return {
        nodeId: sanitizeSyncId(info.nodeId, getOrCreateSyncNodeId()),
        platform: 'DESKTOP',
        deviceLabel: String(info.deviceLabel || `Desktop ${bridge.platform}`).slice(0, 140),
        appVersion: String(info.appVersion || '16.0.0').slice(0, 60)
      };
    } catch {
      // Fallback to renderer node ID
    }
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const deviceLabel =
    platform === 'DESKTOP'
      ? `Desktop (${bridge?.platform || 'win32'} ${bridge?.arch || 'x64'})`
      : ua.includes('Mobile')
      ? 'Web Mobile Browser'
      : 'Web Browser Client';

  return {
    nodeId: getOrCreateSyncNodeId(),
    platform,
    deviceLabel: deviceLabel.slice(0, 140),
    appVersion: '16.0.0'
  };
}

class UnifiedSyncServerImpl {
  get protocolVersion(): 'SYNC-V2' {
    return UNIFIED_PROTOCOL_VERSION;
  }

  get clusterCode(): string {
    return UNIFIED_CLUSTER_CODE;
  }

  get endpoint(): string {
    return UNIFIED_SYNC_ENDPOINT;
  }

  /**
   * Registers or refreshes this Web/Desktop client's live node presence in SYNC-V2.
   */
  async registerOrHeartbeatNode(params?: {
    userCode?: string;
    username?: string;
    branch?: string;
    status?: SyncNodeStatus;
  }): Promise<string | null> {
    const fbUser = auth.currentUser;
    if (!fbUser || fbUser.isAnonymous) {
      return null;
    }

    const identity = await resolveNodeIdentity();
    const status: SyncNodeStatus = params?.status || 'ONLINE';
    const path = `erp_clusters/${UNIFIED_CLUSTER_CODE}/${SYNC_V2_COLLECTIONS.NODES}/${identity.nodeId}`;

    try {
      await setDoc(
        doc(firestore, `erp_clusters/${UNIFIED_CLUSTER_CODE}/${SYNC_V2_COLLECTIONS.NODES}`, identity.nodeId),
        {
          nodeId: identity.nodeId,
          uid: fbUser.uid,
          platform: identity.platform,
          protocolVersion: UNIFIED_PROTOCOL_VERSION,
          userCode: String(params?.userCode || '').trim().slice(0, 120),
          username: String(params?.username || fbUser.email || '').trim().slice(0, 110),
          branch: String(params?.branch || '').trim().slice(0, 110),
          appVersion: identity.appVersion,
          deviceLabel: identity.deviceLabel,
          status,
          active: true,
          lastHeartbeatAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        },
        { merge: true }
      );

      const bridge = getDesktopBridge();
      if (bridge && typeof bridge.recordSyncHeartbeat === 'function') {
        void bridge
          .recordSyncHeartbeat({
            nodeId: identity.nodeId,
            clusterCode: UNIFIED_CLUSTER_CODE,
            protocolVersion: UNIFIED_PROTOCOL_VERSION,
            status,
            userCode: params?.userCode || '',
            timestamp: Date.now()
          })
          .catch(() => {});
      }

      return identity.nodeId;
    } catch (err) {
      CloudErrorLogger.recordError('SYNC_V2_NODE_HEARTBEAT', path, err);
      return null;
    }
  }

  /**
   * Subscribes in real time to all connected Android, Web, and Desktop nodes.
   */
  subscribeConnectedNodes(
    onData: (nodes: SyncPlatformNode[]) => void,
    onError?: (err: unknown) => void
  ): Unsubscribe {
    const colPath = `erp_clusters/${UNIFIED_CLUSTER_CODE}/${SYNC_V2_COLLECTIONS.NODES}`;
    const colRef = collection(firestore, colPath);

    return onSnapshot(
      colRef,
      (snap) => {
        const nodes: SyncPlatformNode[] = snap.docs
          .map((d) => {
            const raw = d.data() || {};
            const plat = String(raw.platform || 'WEB').toUpperCase();
            const normalizedPlatform: SyncPlatform =
              plat === 'ANDROID' || plat === 'DESKTOP' ? plat : 'WEB';
            return {
              id: d.id,
              nodeId: String(raw.nodeId || d.id),
              uid: String(raw.uid || ''),
              platform: normalizedPlatform,
              protocolVersion: 'SYNC-V2' as const,
              userCode: String(raw.userCode || ''),
              username: String(raw.username || ''),
              branch: String(raw.branch || ''),
              appVersion: String(raw.appVersion || ''),
              deviceLabel: String(raw.deviceLabel || ''),
              status: (raw.status as SyncNodeStatus) || 'ONLINE',
              active: raw.active !== false,
              lastHeartbeatAt: normalizeTimestampMillis(raw.lastHeartbeatAt),
              updatedAt: normalizeTimestampMillis(raw.updatedAt)
            };
          })
          .sort((a, b) => (b.lastHeartbeatAt || b.updatedAt) - (a.lastHeartbeatAt || a.updatedAt));
        onData(nodes);
      },
      (err) => {
        CloudErrorLogger.recordError('SYNC_V2_NODES_LISTEN', colPath, err);
        onError?.(err);
      }
    );
  }

  /**
   * Appends an immutable cross-platform synchronization event visible to Android, Web, and Desktop.
   */
  async publishSyncEvent(params: {
    collection: string;
    action: SyncEventAction;
    docId?: string;
    summary?: string;
  }): Promise<string | null> {
    const fbUser = auth.currentUser;
    if (!fbUser || fbUser.isAnonymous) {
      return null;
    }

    const identity = await resolveNodeIdentity();
    const prefix = identity.platform === 'DESKTOP' ? 'EVT-DSK' : 'EVT-WEB';
    const eventId = sanitizeSyncId(
      `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
      `${prefix}-${Date.now()}`
    );
    const path = `erp_clusters/${UNIFIED_CLUSTER_CODE}/${SYNC_V2_COLLECTIONS.EVENTS}/${eventId}`;

    try {
      await setDoc(doc(firestore, `erp_clusters/${UNIFIED_CLUSTER_CODE}/${SYNC_V2_COLLECTIONS.EVENTS}`, eventId), {
        eventId,
        actorUid: fbUser.uid,
        nodeId: identity.nodeId,
        platform: identity.platform,
        protocolVersion: UNIFIED_PROTOCOL_VERSION,
        collection: String(params.collection || 'erp_cluster').trim().slice(0, 80),
        docId: String(params.docId || '').trim().slice(0, 150),
        action: params.action,
        summary: String(params.summary || '').trim().slice(0, 380),
        createdAt: serverTimestamp()
      });
      return eventId;
    } catch (err) {
      CloudErrorLogger.recordError('SYNC_V2_PUBLISH_EVENT', path, err);
      return null;
    }
  }

  /**
   * Streams recent immutable cross-platform sync events across all three versions.
   */
  subscribeRecentSyncEvents(
    onData: (events: CrossPlatformSyncEvent[]) => void,
    maxItems = 25,
    onError?: (err: unknown) => void
  ): Unsubscribe {
    const colPath = `erp_clusters/${UNIFIED_CLUSTER_CODE}/${SYNC_V2_COLLECTIONS.EVENTS}`;
    const q = query(
      collection(firestore, colPath),
      orderBy('createdAt', 'desc'),
      limit(Math.max(1, Math.min(100, maxItems)))
    );

    return onSnapshot(
      q,
      (snap) => {
        const events: CrossPlatformSyncEvent[] = snap.docs.map((d) => {
          const raw = d.data() || {};
          const plat = String(raw.platform || 'WEB').toUpperCase();
          const normalizedPlatform: SyncPlatform =
            plat === 'ANDROID' || plat === 'DESKTOP' ? plat : 'WEB';
          return {
            id: d.id,
            eventId: String(raw.eventId || d.id),
            actorUid: String(raw.actorUid || ''),
            nodeId: String(raw.nodeId || ''),
            platform: normalizedPlatform,
            protocolVersion: 'SYNC-V2' as const,
            collection: String(raw.collection || ''),
            docId: String(raw.docId || ''),
            action: (raw.action as SyncEventAction) || 'UPSERT',
            summary: String(raw.summary || ''),
            createdAt: normalizeTimestampMillis(raw.createdAt)
          };
        });
        onData(events);
      },
      (err) => {
        CloudErrorLogger.recordError('SYNC_V2_EVENTS_LISTEN', colPath, err);
        onError?.(err);
      }
    );
  }

  /**
   * Records a collection synchronization checkpoint watermark for cross-platform parity verification.
   */
  async recordSyncCheckpoint(collectionName: string, recordCount: number): Promise<boolean> {
    const fbUser = auth.currentUser;
    if (!fbUser || fbUser.isAnonymous) {
      return false;
    }
    const identity = await resolveNodeIdentity();
    const safeCol = sanitizeSyncId(collectionName, 'erp').slice(0, 64);
    const checkpointId = sanitizeSyncId(`CP-${safeCol}-${identity.platform}`, `CP-${identity.platform}`);
    const path = `erp_clusters/${UNIFIED_CLUSTER_CODE}/${SYNC_V2_COLLECTIONS.CHECKPOINTS}/${checkpointId}`;

    try {
      await setDoc(
        doc(firestore, `erp_clusters/${UNIFIED_CLUSTER_CODE}/${SYNC_V2_COLLECTIONS.CHECKPOINTS}`, checkpointId),
        {
          checkpointId,
          updatedByUid: fbUser.uid,
          nodeId: identity.nodeId,
          platform: identity.platform,
          protocolVersion: UNIFIED_PROTOCOL_VERSION,
          collection: String(collectionName || '').trim().slice(0, 80),
          recordCount: Math.max(0, Number(recordCount) || 0),
          updatedAt: serverTimestamp()
        },
        { merge: true }
      );
      return true;
    } catch (err) {
      CloudErrorLogger.recordError('SYNC_V2_CHECKPOINT', path, err);
      return false;
    }
  }

  /**
   * Cache-bypassing live server probe against the SYNC-V2 cluster bus.
   */
  async probeUnifiedSyncServer(): Promise<UnifiedSyncHealthReport> {
    const started = Date.now();
    const identity = await resolveNodeIdentity();
    const fbUser = auth.currentUser;

    if (!fbUser || fbUser.isAnonymous) {
      return {
        ok: false,
        protocolVersion: UNIFIED_PROTOCOL_VERSION,
        clusterCode: UNIFIED_CLUSTER_CODE,
        databaseId: DEFAULT_DATABASE_ID,
        endpoint: UNIFIED_SYNC_ENDPOINT,
        localPlatform: identity.platform,
        localNodeId: identity.nodeId,
        activeNodeCount: 0,
        activePlatforms: [],
        latencyMs: Math.max(1, Date.now() - started),
        message: 'جلسة الربط السحابي غير نشطة حالياً'
      };
    }

    const colPath = `erp_clusters/${UNIFIED_CLUSTER_CODE}/${SYNC_V2_COLLECTIONS.NODES}`;
    try {
      const snap = await getDocsFromServer(collection(firestore, colPath));
      const platforms = Array.from(
        new Set(
          snap.docs
            .map((d) => String(d.data()?.platform || '').toUpperCase())
            .filter((p): p is SyncPlatform => p === 'ANDROID' || p === 'WEB' || p === 'DESKTOP')
        )
      );
      return {
        ok: true,
        protocolVersion: UNIFIED_PROTOCOL_VERSION,
        clusterCode: UNIFIED_CLUSTER_CODE,
        databaseId: DEFAULT_DATABASE_ID,
        endpoint: UNIFIED_SYNC_ENDPOINT,
        localPlatform: identity.platform,
        localNodeId: identity.nodeId,
        activeNodeCount: snap.size,
        activePlatforms: platforms,
        latencyMs: Math.max(1, Date.now() - started),
        message: `سيرفر الربط الموحد (${UNIFIED_PROTOCOL_VERSION}) متصل ومستقر`
      };
    } catch (err: any) {
      CloudErrorLogger.recordError('SYNC_V2_HEALTH_PROBE', colPath, err);
      return {
        ok: false,
        protocolVersion: UNIFIED_PROTOCOL_VERSION,
        clusterCode: UNIFIED_CLUSTER_CODE,
        databaseId: DEFAULT_DATABASE_ID,
        endpoint: UNIFIED_SYNC_ENDPOINT,
        localPlatform: identity.platform,
        localNodeId: identity.nodeId,
        activeNodeCount: 0,
        activePlatforms: [],
        latencyMs: Math.max(1, Date.now() - started),
        message: `تعذر الوصول لسيرفر الربط الموحد: ${err?.message || 'خطأ شبكة'}`
      };
    }
  }
}

export const UnifiedSyncServer = new UnifiedSyncServerImpl();
