/**
 * PMP PAINTS Enterprise Cloud Account Service
 * Unified 1:1 with Android `CloudErpSyncRepository.kt` collections inside `/erp_clusters/{clusterCode}`:
 * - `user_accounts` (docId = safeId(userCode, "USR-${id}"))
 * - `pending_requests` (docId = safeId(email/userCode))
 * - `deleted_users` (tombstone IDs preventing resurrection)
 * - `permission_audit_logs` & `audit_logs`
 */

import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  query,
  setDoc,
  deleteDoc,
  onSnapshot,
  serverTimestamp,
  where,
  Unsubscribe
} from 'firebase/firestore';
import { auth, firestore } from '../config/firebaseConfig';
import {
  UserAccount,
  PermissionChangeAuditEntry
} from '../types/erp';
import {
  canConfigureEmployeePermissions,
  canModifyEmployeeTarget,
  isSameAccount,
  isSuperAdminAccount,
  isSystemManager,
  resolveCanonicalRbacTier,
  resolveUserRoleType,
  validatePermissionChange
} from './SecurityService';
import { hashPassword } from './PasswordSecurity';
import { CloudErrorLogger, sanitizeCloudMessage } from './CloudErrorLogger';
import {
  ErpDataService,
  PRIMARY_CLUSTER,
  safeId,
  deduplicateCollectionRecords
} from './ErpDataService';

export function buildEmailDirectoryKey(email: string): string {
  const clean = (email || '').trim().toLowerCase();
  const normalized = clean.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return safeId(`EMAIL_${normalized}`, 'EMAIL_USER').slice(0, 100);
}

/**
 * Returns true only for genuine Firebase Auth UIDs and excludes local/sync placeholders
 * such as "SYNC-NODE-HQ01", "SRV-NODE-...", "CLOUD-...", "SRV-...", "SYNC-...", "USR-...", or "REQ-...".
 * Matches Android CloudErpSyncRepository.isGenuineFirebaseUid exactly.
 */
export function isGenuineFirebaseUid(raw?: string | null): boolean {
  const clean = (raw || '').trim();
  if (clean.length < 20) return false;
  const upper = clean.toUpperCase();
  return (
    !upper.startsWith('SRV-NODE-') &&
    !upper.startsWith('SYNC-NODE-') &&
    !upper.startsWith('CLOUD-') &&
    !upper.startsWith('SRV-') &&
    !upper.startsWith('SYNC-') &&
    !upper.startsWith('USR-') &&
    !upper.startsWith('REQ-')
  );
}

export const BLOCKED_ACCOUNT_STATUSES = new Set([
  'PENDING_MANAGER_APPROVAL',
  'SUSPENDED',
  'DISABLED',
  'REJECTED',
  'DELETED'
]);

export function isBlockedAccountStatus(syncStatus?: string | null): boolean {
  return BLOCKED_ACCOUNT_STATUSES.has(String(syncStatus || '').trim().toUpperCase());
}

export function isExplicitEmailAddress(raw?: string | null): boolean {
  const clean = String(raw || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean);
}

export function isAccountApprovedForAccess(account?: {
  active?: boolean;
  syncStatus?: string | null;
  deleted?: boolean;
} | null): boolean {
  if (!account) return false;
  if (account.deleted === true) return false;
  if (account.active === false) return false;
  if (isBlockedAccountStatus(account.syncStatus)) return false;
  return true;
}

export function normalizeRbacBranch(rawBranch?: string | null): string {
  const cleaned = (rawBranch || '').trim();
  if (!cleaned) return 'الخرطوم';
  const upper = cleaned.toUpperCase();
  if (
    upper === 'ALL' ||
    cleaned === 'كل الفروع' ||
    cleaned === 'كل الفروع (السودان ومصر)' ||
    cleaned === 'السودان ومصر'
  ) {
    return 'ALL';
  }
  return cleaned;
}

export function resolveCorporateAuthEmail(username: string, phoneOrEmail?: string, userCodeFallback?: string): string {
  const rawEmail = (phoneOrEmail || '').trim().toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
    return rawEmail;
  }
  const cleanUser = (username || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '.')
    .replace(/^\.+|\.+$/g, '');
  const cleanCode = (userCodeFallback || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '.')
    .replace(/^\.+|\.+$/g, '');
  return `${cleanUser || cleanCode || 'employee'}@pmp-paints.com`;
}

function mapFirestoreDocToUserAccount(docId: string, raw: Record<string, any>, fallbackIndex: number): UserAccount {
  const numericId =
    typeof raw.id === 'number'
      ? raw.id
      : typeof raw.id === 'string' && /^\d+$/.test(raw.id)
      ? Number(raw.id)
      : fallbackIndex;

  const account: UserAccount = {
    id: numericId,
    userCode: String(raw.userCode || docId),
    fullName: String(raw.fullName || raw.username || 'موظف PMP'),
    username: String(raw.username || docId),
    phoneOrEmail: String(raw.phoneOrEmail || ''),
    pinOrPassword: raw.pinOrPassword ? String(raw.pinOrPassword) : undefined,
    role: String(raw.role || 'موظف'),
    roleType: 'EMPLOYEE',
    branch: String(raw.branch || 'الخرطوم'),
    permissions: String(raw.permissions || ''),
    serverSyncToken: String(raw.serverSyncToken || ''),
    remoteServerId: raw.remoteServerId ? String(raw.remoteServerId) : undefined,
    linkedUid: raw.linkedUid ? String(raw.linkedUid) : undefined,
    authEmail: raw.authEmail ? String(raw.authEmail) : undefined,
    syncStatus: (raw.syncStatus as UserAccount['syncStatus']) || 'APPROVED_BY_MANAGER',
    active: raw.active !== false,
    createdAt: raw.createdAt
      ? typeof raw.createdAt === 'number'
        ? new Date(raw.createdAt).toLocaleDateString('ar-EG')
        : raw.createdAt?.seconds
        ? new Date(raw.createdAt.seconds * 1000).toLocaleDateString('ar-EG')
        : String(raw.createdAt)
      : ''
  };

  account.roleType = resolveUserRoleType(account);
  return account;
}

export const AccountService = {
  async fetchDeletedUserTokens(cluster: string): Promise<Set<string>> {
    const deleted = new Set<string>();
    try {
      const snap = await getDocs(collection(firestore, `erp_clusters/${cluster}/deleted_users`));
      snap.forEach((d) => {
        const data = d.data() || {};
        if (data.userCode) deleted.add(String(data.userCode).trim().toLowerCase());
        if (data.username) deleted.add(String(data.username).trim().toLowerCase());
        if (data.phoneOrEmail) deleted.add(String(data.phoneOrEmail).trim().toLowerCase());
        deleted.add(d.id.replace(/^DEL-/i, '').trim().toLowerCase());
      });
    } catch {
      // Ignore tombstone read issues
    }
    return deleted;
  },

  isUserDeleted(acc: { userCode?: string; username?: string; phoneOrEmail?: string }, deletedSet: Set<string>): boolean {
    if (deletedSet.size === 0) return false;
    const code = (acc.userCode || '').trim().toLowerCase();
    const uname = (acc.username || '').trim().toLowerCase();
    const email = (acc.phoneOrEmail || '').trim().toLowerCase();
    return Boolean(
      (code && deletedSet.has(code)) ||
      (uname && deletedSet.has(uname)) ||
      (email && deletedSet.has(email))
    );
  },

  /**
   * Real-time subscription to `/erp_clusters/{activeCluster}/user_accounts` (filtered by `deleted_users`).
   */
  subscribeEmployees(
    onUpdate: (users: UserAccount[]) => void,
    onError?: (err: Error) => void
  ): Unsubscribe {
    const cluster = ErpDataService.activeCluster;
    let deletedSet = new Set<string>();

    const unsubDel = onSnapshot(
      collection(firestore, `erp_clusters/${cluster}/deleted_users`),
      (snap) => {
        deletedSet = new Set<string>();
        snap.forEach((d) => {
          const data = d.data() || {};
          if (data.userCode) deletedSet.add(String(data.userCode).trim().toLowerCase());
          if (data.username) deletedSet.add(String(data.username).trim().toLowerCase());
          if (data.phoneOrEmail) deletedSet.add(String(data.phoneOrEmail).trim().toLowerCase());
        });
      },
      () => {}
    );

    const unsubUsers = onSnapshot(
      collection(firestore, `erp_clusters/${cluster}/user_accounts`),
      (snap) => {
        const list: UserAccount[] = [];
        let idx = 1;
        snap.forEach((docSnap) => {
          const raw = docSnap.data() || {};
          const acc = mapFirestoreDocToUserAccount(docSnap.id, raw, idx++);
          if (!this.isUserDeleted(acc, deletedSet)) {
            list.push(acc);
          }
        });
        onUpdate(deduplicateCollectionRecords('user_accounts', list));
      },
      (err) => {
        console.error('user_accounts subscription error:', err);
        if (onError) onError(err);
      }
    );

    return () => {
      unsubDel();
      unsubUsers();
    };
  },

  /**
   * Real-time subscription to `/erp_clusters/{activeCluster}/pending_requests`.
   */
  subscribePendingRequests(onUpdate: (requests: UserAccount[]) => void): Unsubscribe {
    const cluster = ErpDataService.activeCluster;
    return onSnapshot(
      collection(firestore, `erp_clusters/${cluster}/pending_requests`),
      (snap) => {
        const list: UserAccount[] = [];
        let idx = 1000;
        snap.forEach((docSnap) => {
          const raw = docSnap.data() || {};
          const mapped = mapFirestoreDocToUserAccount(docSnap.id, raw, idx++);
          if (mapped.syncStatus === 'PENDING_MANAGER_APPROVAL' || !raw.syncStatus) {
            mapped.syncStatus = 'PENDING_MANAGER_APPROVAL';
            list.push(mapped);
          }
        });
        onUpdate(deduplicateCollectionRecords('user_accounts', list));
      },
      () => {}
    );
  },

  /**
   * Fetches all employees from active cluster.
   */
  async getAllEmployees(clusterOverride?: string): Promise<UserAccount[]> {
    const targetCluster = clusterOverride || PRIMARY_CLUSTER;
    const deletedSet = await this.fetchDeletedUserTokens(targetCluster);
    const snap = await getDocs(collection(firestore, `erp_clusters/${targetCluster}/user_accounts`));

    const list: UserAccount[] = [];
    let idx = 1;
    snap.forEach((docSnap) => {
      const raw = docSnap.data() || {};
      const acc = mapFirestoreDocToUserAccount(docSnap.id, raw, idx++);
      if (!this.isUserDeleted(acc, deletedSet)) {
        list.push(acc);
      }
    });

    return deduplicateCollectionRecords('user_accounts', list);
  },

  /**
   * Resolves the authenticated Firebase user's ERP employee profile strictly through zero-trust paths:
   * 1) Bootstrap/recover `cluster_members/{uid}` FIRST (owner recovery or `email_directory/{emailKey}`).
   * 2) Direct document lookups (`email_directory/{emailKey}` -> `user_accounts/{userCode}`, `cluster_members/{uid}` -> `user_accounts/{userCode}`, `linked_accounts/{uid}`).
   * 3) Collection-wide `user_accounts` scan ONLY when the signed-in member holds ADMIN or MANAGER role.
   */
  async findSignedInUserAccount(fbUser: { uid: string; email?: string | null; emailVerified?: boolean; isAnonymous?: boolean }): Promise<UserAccount | null> {
    if (!fbUser?.uid || fbUser.isAnonymous || !auth.currentUser || auth.currentUser.isAnonymous) return null;
    const isEmailVerified = fbUser.emailVerified ?? auth.currentUser.emailVerified;
    if (isEmailVerified === false) return null;
    const cluster = ErpDataService.activeCluster || PRIMARY_CLUSTER;
    const cleanUid = safeId(fbUser.uid, fbUser.uid);
    const cleanEmail = (fbUser.email || '').trim().toLowerCase();

    // Step 1: Ensure cluster_members/{uid} exists BEFORE reading user_accounts
    await this.ensureOwnClusterMemberRegistration(null, fbUser.uid, cleanEmail).catch(() => {});

    // Read current member role & userCode if present
    const memberSnap = await getDocFromServer(
      doc(firestore, `erp_clusters/${cluster}/cluster_members`, cleanUid)
    )
      .catch(() => getDoc(doc(firestore, `erp_clusters/${cluster}/cluster_members`, cleanUid)))
      .catch(() => null);
    const memberData = memberSnap && memberSnap.exists() ? memberSnap.data() || {} : null;
    if (memberData && memberData.active === false) return null;
    const memberRoleKey = String(memberData?.roleKey || '').toUpperCase();
    const memberUserCode = String(memberData?.userCode || '').trim();

    const isEligibleAccountDoc = (acc: UserAccount, rawData: Record<string, any>): boolean => {
      if (!isAccountApprovedForAccess({ active: acc.active, syncStatus: acc.syncStatus, deleted: rawData.deleted === true })) {
        return false;
      }
      const existingLinkedUid = String(rawData.linkedUid || acc.linkedUid || acc.remoteServerId || '').trim();
      if (isGenuineFirebaseUid(existingLinkedUid) && existingLinkedUid !== fbUser.uid) {
        return false;
      }
      return true;
    };

    const tryDirectUserDoc = async (docId: string): Promise<UserAccount | null> => {
      const cleanDocId = safeId(docId, '');
      if (!cleanDocId) return null;
      const snap = await getDocFromServer(doc(firestore, `erp_clusters/${cluster}/user_accounts`, cleanDocId))
        .catch(() => getDoc(doc(firestore, `erp_clusters/${cluster}/user_accounts`, cleanDocId)))
        .catch(() => null);
      if (snap && snap.exists()) {
        const raw = snap.data() || {};
        const acc = mapFirestoreDocToUserAccount(snap.id, raw, 1);
        return isEligibleAccountDoc(acc, raw) ? acc : null;
      }
      return null;
    };

    // Step 2: Direct lookup via email_directory/{emailKey} -> user_accounts/{userCode} (works for ALL roles)
    if (cleanEmail.includes('@')) {
      const emailKey = buildEmailDirectoryKey(cleanEmail);
      const dirSnap = await getDocFromServer(doc(firestore, `erp_clusters/${cluster}/email_directory`, emailKey))
        .catch(() => getDoc(doc(firestore, `erp_clusters/${cluster}/email_directory`, emailKey)))
        .catch(() => null);
      if (dirSnap && dirSnap.exists()) {
        const d = dirSnap.data() || {};
        const dirEmail = String(d.email || '').trim().toLowerCase();
        const emailMatches = !dirEmail || dirEmail === cleanEmail;
        if (d.active === true && emailMatches) {
          const dirCode = String(d.userCode || '').trim();
          if (dirCode) {
            const direct = await tryDirectUserDoc(dirCode);
            if (direct) return direct;
          }
          // If user_accounts doc was not yet written separately, synthesize from authoritative active email_directory record
          if (dirCode) {
            const roleLabel =
              d.roleKey === 'ADMIN'
                ? 'مدير النظام'
                : d.roleKey === 'MANAGER'
                ? 'المدير'
                : d.roleKey === 'ACCOUNTANT'
                ? 'المحاسب'
                : d.roleKey === 'DEPUTY_ACCOUNTANT'
                ? 'نائب محاسب'
                : 'موظف';
            return mapFirestoreDocToUserAccount(
              dirCode,
              {
                id: 1,
                userCode: dirCode,
                fullName: String(d.fullName || d.username || cleanEmail.split('@')[0]),
                username: String(d.username || cleanEmail.split('@')[0]),
                phoneOrEmail: cleanEmail,
                role: roleLabel,
                branch: String(d.branch || 'الخرطوم'),
                permissions: String(d.permissions || 'صلاحية العرض'),
                syncStatus: 'APPROVED_BY_MANAGER',
                active: true
              },
              1
            );
          }
        }
      }
    }

    // Step 3: Direct lookup via cluster_members/{uid}.userCode -> user_accounts/{userCode}
    if (memberUserCode && memberData?.active === true) {
      const byMemberCode = await tryDirectUserDoc(memberUserCode);
      if (byMemberCode) return byMemberCode;
    }

    // Step 4: Admin/Manager collection scan (strictly permitted by firestore.rules for ADMIN/MANAGER only)
    if (memberRoleKey === 'ADMIN' || memberRoleKey === 'MANAGER') {
      const deletedSet = await this.fetchDeletedUserTokens(cluster);
      const snap = await getDocs(collection(firestore, `erp_clusters/${cluster}/user_accounts`)).catch(() => null);
      if (snap) {
        let idx = 1;
        const allAccounts: UserAccount[] = [];
        for (const docSnap of snap.docs) {
          const acc = mapFirestoreDocToUserAccount(docSnap.id, docSnap.data() || {}, idx++);
          if (this.isUserDeleted(acc, deletedSet)) continue;
          allAccounts.push(acc);
          if (
            (cleanEmail && (acc.phoneOrEmail.trim().toLowerCase() === cleanEmail || (acc.authEmail || '').trim().toLowerCase() === cleanEmail)) ||
            (memberUserCode && acc.userCode.trim().toLowerCase() === memberUserCode.toLowerCase()) ||
            (acc.remoteServerId && acc.remoteServerId === fbUser.uid)
          ) {
            return acc;
          }
        }
        // Primary cluster admin email fallback (USR-PMP-001 / USR-HQ-001 / USR-ADMIN / super admin)
        if (cleanEmail === 'oaw7ab@gmail.com' || cleanEmail === 'admin@pmp-paints.com' || memberRoleKey === 'ADMIN') {
          const primaryAdmin =
            allAccounts.find(
              (a) =>
                a.userCode === 'USR-PMP-001' ||
                a.userCode === 'USR-HQ-001' ||
                a.userCode === 'USR-ADMIN' ||
                isSuperAdminAccount(a)
            ) || null;
          if (primaryAdmin) return primaryAdmin;
        }
      }
    }

    // Step 5: Fallback to top-level /linked_accounts (keyed by userCode OR uid, matched by linkedUid / docId)
    const assignedLinkedSnap = await getDocs(
      query(collection(firestore, 'linked_accounts'), where('linkedUid', '==', fbUser.uid))
    ).catch(() => null);
    const linkedDocSnap =
      assignedLinkedSnap && !assignedLinkedSnap.empty
        ? assignedLinkedSnap.docs[0]
        : await getDoc(doc(firestore, 'linked_accounts', cleanUid)).catch(() => null);
    if (linkedDocSnap && linkedDocSnap.exists()) {
      const data = linkedDocSnap.data() || {};
      const resolvedCode = String(data.userCode || linkedDocSnap.id || cleanUid);
      const acc = mapFirestoreDocToUserAccount(
        resolvedCode,
        {
          id: 1,
          userCode: resolvedCode,
          fullName: data.fullName || cleanEmail.split('@')[0],
          username: data.username || cleanEmail.split('@')[0],
          phoneOrEmail: cleanEmail,
          role: data.role || 'موظف',
          branch: data.branch || 'الخرطوم',
          permissions: data.permissions || 'صلاحية العرض',
          serverSyncToken: data.serverSyncToken || '',
          linkedUid: String(data.linkedUid || fbUser.uid),
          remoteServerId: String(data.linkedUid || fbUser.uid),
          syncStatus: String(data.syncStatus || 'APPROVED_BY_MANAGER'),
          active: data.active !== false
        },
        1
      );
      if (isEligibleAccountDoc(acc, data)) {
        return acc;
      }
      return null;
    }

    // Step 6: If active cluster_members/{uid} exists (e.g. primary owner before user_accounts seeded)
    if (memberData && memberData.active === true) {
      const code = memberUserCode || (memberRoleKey === 'ADMIN' ? 'USR-ADMIN' : `USR-${cleanUid.slice(0, 6).toUpperCase()}`);
      const roleLabel =
        memberRoleKey === 'ADMIN'
          ? 'مدير النظام'
          : memberRoleKey === 'MANAGER'
          ? 'المدير'
          : memberRoleKey === 'ACCOUNTANT'
          ? 'المحاسب'
          : memberRoleKey === 'DEPUTY_ACCOUNTANT'
          ? 'نائب محاسب'
          : 'موظف';
      return mapFirestoreDocToUserAccount(
        code,
        {
          id: 1,
          userCode: code,
          fullName: String(memberData.fullName || (memberRoleKey === 'ADMIN' ? 'مدير النظام' : cleanEmail.split('@')[0])),
          username: String(memberData.username || (memberRoleKey === 'ADMIN' ? 'admin' : cleanEmail.split('@')[0])),
          phoneOrEmail: cleanEmail,
          role: roleLabel,
          branch: String(memberData.branch || 'الخرطوم'),
          permissions: String(memberData.permissions || (memberRoleKey === 'ADMIN' ? 'الكل' : 'صلاحية العرض')),
          syncStatus: 'APPROVED_BY_MANAGER',
          active: true
        },
        1
      );
    }

    return null;
  },

  /**
   * Resolves a verified Google Firebase user's exact onboarding/access status without
   * creating duplicate pending requests or reviving suspended/disabled accounts.
   */
  async resolveGoogleSignInStatus(fbUser: {
    uid: string;
    email?: string | null;
    displayName?: string | null;
    emailVerified?: boolean;
    isAnonymous?: boolean;
  }): Promise<{
    status: 'APPROVED' | 'PENDING' | 'BLOCKED' | 'UNVERIFIED' | 'UNREGISTERED';
    account: UserAccount | null;
    reasonAr: string;
    reasonEn: string;
  }> {
    if (!fbUser?.uid || fbUser.isAnonymous || !auth.currentUser || auth.currentUser.isAnonymous) {
      return {
        status: 'UNREGISTERED',
        account: null,
        reasonAr: 'جلسة المصادقة غير مكتملة. يرجى المحاولة مرة أخرى.',
        reasonEn: 'Authentication session is incomplete. Please try again.'
      };
    }
    const isEmailVerified = fbUser.emailVerified ?? auth.currentUser.emailVerified;
    const cleanEmail = (fbUser.email || '').trim().toLowerCase();
    if (!cleanEmail || !isEmailVerified) {
      return {
        status: 'UNVERIFIED',
        account: null,
        reasonAr: 'يجب أن يكون البريد الإلكتروني لحساب Google موثقاً ومعتمداً من إدارة النظام.',
        reasonEn: 'Your Google email address must be verified and approved by company administration.'
      };
    }

    const cluster = ErpDataService.activeCluster || PRIMARY_CLUSTER;
    const cleanUid = safeId(fbUser.uid, fbUser.uid);

    // First attempt approved lookup (which runs ensureOwnClusterMemberRegistration once internally)
    const approvedAccount = await this.findSignedInUserAccount(fbUser);
    if (approvedAccount && isAccountApprovedForAccess(approvedAccount)) {
      return {
        status: 'APPROVED',
        account: approvedAccount,
        reasonAr: '',
        reasonEn: ''
      };
    }

    // Check if member document exists with active === false (explicitly suspended/disabled)
    const memberSnap = await getDocFromServer(
      doc(firestore, `erp_clusters/${cluster}/cluster_members`, cleanUid)
    )
      .catch(() => getDoc(doc(firestore, `erp_clusters/${cluster}/cluster_members`, cleanUid)))
      .catch(() => null);
    if (memberSnap && memberSnap.exists() && memberSnap.data()?.active === false) {
      return {
        status: 'BLOCKED',
        account: null,
        reasonAr: 'تم إيقاف عضوية هذا الحساب من قبل إدارة النظام. يرجى مراجعة مدير النظام لتفعيله.',
        reasonEn: 'This account membership has been suspended by an administrator.'
      };
    }

    // Check email_directory/{emailKey} for inactive / pending status
    const emailKey = buildEmailDirectoryKey(cleanEmail);
    const dirSnap = await getDocFromServer(
      doc(firestore, `erp_clusters/${cluster}/email_directory`, emailKey)
    )
      .catch(() => getDoc(doc(firestore, `erp_clusters/${cluster}/email_directory`, emailKey)))
      .catch(() => null);
    if (dirSnap && dirSnap.exists()) {
      const dirData = dirSnap.data() || {};
      if (dirData.active === false) {
        return {
          status: 'BLOCKED',
          account: null,
          reasonAr: 'هذا البريد الإلكتروني موقوف أو غير مفعل حالياً في دليل الشركة. يرجى التواصل مع مدير النظام.',
          reasonEn: 'This email address is currently disabled in the company directory.'
        };
      }
      const dirCode = String(dirData.userCode || '').trim();
      if (dirCode) {
        const userSnap = await getDocFromServer(
          doc(firestore, `erp_clusters/${cluster}/user_accounts`, safeId(dirCode, dirCode))
        ).catch(() => null);
        if (userSnap && userSnap.exists()) {
          const raw = userSnap.data() || {};
          const rawStatus = String(raw.syncStatus || '').trim().toUpperCase();
          if (rawStatus === 'PENDING_MANAGER_APPROVAL') {
            return {
              status: 'PENDING',
              account: null,
              reasonAr: 'حسابك مسجل بالفعل وبانتظار موافقة مدير النظام وتحديد الصلاحيات.',
              reasonEn: 'Your account is already registered and awaiting administrator approval.'
            };
          }
          if (raw.active === false || raw.deleted === true || isBlockedAccountStatus(rawStatus)) {
            return {
              status: 'BLOCKED',
              account: null,
              reasonAr: 'تم تجميد أو إيقاف هذا الحساب من قبل الإدارة. يرجى مراجعة مدير النظام.',
              reasonEn: 'This account has been suspended or disabled by administration.'
            };
          }
        }
      }
    }

    // Check if there is already a pending request under this email (avoid duplicate writes)
    const pendingDocId = safeId(cleanEmail, cleanEmail);
    const pendingSnap = await getDocFromServer(
      doc(firestore, `erp_clusters/${cluster}/pending_requests`, pendingDocId)
    ).catch(() => null);
    if (pendingSnap && pendingSnap.exists()) {
      return {
        status: 'PENDING',
        account: null,
        reasonAr: 'تم استلام طلب ربط حسابك مسبقاً وهو الآن قيد مراجعة مدير النظام لتفعيل الصلاحيات.',
        reasonEn: 'Your access request has already been received and is pending administrator review.'
      };
    }

    return {
      status: 'UNREGISTERED',
      account: null,
      reasonAr: 'هذا البريد الإلكتروني غير مفعل بعد في منظومة PMP PAINTS.',
      reasonEn: 'This Google email is not yet activated in PMP PAINTS ERP.'
    };
  },

  /**
   * Looks up a user account in Firestore by username, userCode, or phoneOrEmail
   * ONLY within an already-authenticated, non-anonymous Firebase session.
   * Never creates anonymous sessions or pre-registers cluster_members from unverified input.
   */
  async findAccountForLogin(identifier: string): Promise<UserAccount | null> {
    const clean = (identifier || '').trim().toLowerCase();
    if (!clean) return null;

    const fbUser = auth.currentUser;
    if (!fbUser || fbUser.isAnonymous) {
      return null;
    }

    const cluster = ErpDataService.activeCluster || PRIMARY_CLUSTER;

    // 1. Direct lookup via candidate document IDs
    const candidateDocIds = [
      safeId(clean.toUpperCase(), ''),
      safeId(clean, ''),
      `USR-${clean.toUpperCase()}`,
      clean === 'admin' || clean === 'usr-admin' ? 'USR-ADMIN' : '',
      clean === 'admin' || clean === 'usr-admin' ? 'USR-HQ-001' : ''
    ].filter((id): id is string => Boolean(id && id.length > 0));

    for (const candId of candidateDocIds) {
      try {
        const directSnap = await getDoc(doc(firestore, `erp_clusters/${cluster}/user_accounts`, candId)).catch(() => null);
        if (directSnap && directSnap.exists()) {
          const acc = mapFirestoreDocToUserAccount(directSnap.id, directSnap.data() || {}, 1);
          if (
            acc.username.trim().toLowerCase() === clean ||
            acc.userCode.trim().toLowerCase() === clean ||
            acc.phoneOrEmail.trim().toLowerCase() === clean ||
            (!clean.includes('@') && acc.phoneOrEmail.includes('@') && acc.phoneOrEmail.split('@')[0].trim().toLowerCase() === clean)
          ) {
            return acc;
          }
        }
      } catch {
        // try next candidate
      }
    }

    // 2. Direct lookup via email_directory if identifier is an email
    if (clean.includes('@')) {
      const emailKey = buildEmailDirectoryKey(clean);
      const dirSnap = await getDoc(doc(firestore, `erp_clusters/${cluster}/email_directory`, emailKey)).catch(() => null);
      if (dirSnap && dirSnap.exists()) {
        const d = dirSnap.data() || {};
        const dirCode = String(d.userCode || '').trim();
        if (dirCode) {
          const directSnap = await getDoc(doc(firestore, `erp_clusters/${cluster}/user_accounts`, safeId(dirCode, dirCode))).catch(() => null);
          if (directSnap && directSnap.exists()) {
            return mapFirestoreDocToUserAccount(directSnap.id, directSnap.data() || {}, 1);
          }
        }
      }
    }

    // 3. Check caller's own signed-in profile if present
    if (fbUser) {
      const selfAcc = await this.findSignedInUserAccount(fbUser).catch(() => null);
      if (
        selfAcc &&
        (selfAcc.username.trim().toLowerCase() === clean ||
          selfAcc.userCode.trim().toLowerCase() === clean ||
          selfAcc.phoneOrEmail.trim().toLowerCase() === clean)
      ) {
        return selfAcc;
      }
    }

    // 4. Collection list fallback matching username, userCode, or email
    try {
      const deletedSet = await this.fetchDeletedUserTokens(cluster).catch(() => new Set<string>());
      const snap = await getDocs(collection(firestore, `erp_clusters/${cluster}/user_accounts`)).catch(() => null);
      if (snap) {
        let idx = 1;
        for (const docSnap of snap.docs) {
          const raw = docSnap.data() || {};
          const acc = mapFirestoreDocToUserAccount(docSnap.id, raw, idx++);
          if (this.isUserDeleted(acc, deletedSet)) continue;
          if (
            acc.username.trim().toLowerCase() === clean ||
            acc.userCode.trim().toLowerCase() === clean ||
            acc.phoneOrEmail.trim().toLowerCase() === clean ||
            (!clean.includes('@') && acc.phoneOrEmail.includes('@') && acc.phoneOrEmail.split('@')[0].trim().toLowerCase() === clean)
          ) {
            return acc;
          }
        }
      }
    } catch (listErr) {
      console.warn('Collection search note:', sanitizeCloudMessage(listErr));
    }

    return null;
  },

  /**
   * Submits a Google Workspace SSO registration request to `pending_requests` & `user_accounts`
   * matching Android `CloudErpSyncRepository.submitPendingUserRequestToCloud`.
   */
  async submitPendingGoogleRequest(email: string, displayName: string): Promise<UserAccount> {
    const cleanEmail = email.trim().toLowerCase();
    const docId = safeId(cleanEmail, `PEND-${Date.now()}`);
    const userCode = `REQ-${Date.now().toString().slice(-6)}`;
    const usernamePart = cleanEmail.split('@')[0] || userCode.toLowerCase();
    const currentFbUid = auth.currentUser && !auth.currentUser.isAnonymous ? auth.currentUser.uid : '';

    const payload = {
      id: Date.now(),
      userCode,
      fullName: displayName || usernamePart,
      username: usernamePart,
      phoneOrEmail: cleanEmail,
      pinOrPassword: '',
      role: 'موظف',
      branch: 'الخرطوم',
      permissions: 'صلاحية العرض',
      serverSyncToken: `REQ_${Date.now()}`,
      ...(currentFbUid ? { linkedUid: currentFbUid } : {}),
      remoteServerId: currentFbUid || `CLOUD-${userCode}`,
      syncStatus: 'PENDING_MANAGER_APPROVAL',
      serverEndpoint: ErpDataService.activeCluster,
      active: false,
      createdAt: Date.now(),
      serverUpdatedAt: serverTimestamp()
    };

    const cluster = ErpDataService.activeCluster;
    try {
      await setDoc(doc(firestore, `erp_clusters/${cluster}/pending_requests`, docId), payload, {
        merge: true
      });
    } catch (err) {
      CloudErrorLogger.recordError('SUBMIT_PENDING_REQUEST', `erp_clusters/${cluster}/pending_requests/${docId}`, err);
      throw err;
    }

    return mapFirestoreDocToUserAccount(docId, payload, Number(payload.id));
  },

  /**
   * Synchronizes `email_directory` and (when Firebase UID is known) `cluster_members/{uid}`
   * so Firestore Security Rules resolve the user's authoritative role cleanly.
   */
  async syncRbacDirectoryForAccount(account: UserAccount, linkedUid?: string | null): Promise<void> {
    if (!auth.currentUser || auth.currentUser.isAnonymous) return;
    const cluster = ErpDataService.activeCluster;
    const roleKey = resolveCanonicalRbacTier(account);
    const contactEmail = (account.phoneOrEmail || '').trim().toLowerCase();
    const explicitAuthEmail = (account.authEmail || '').trim().toLowerCase();
    // Official authentication policy: register ONLY explicitly associated email addresses in email_directory.
    // Never synthesize unverified corporate aliases from username or phone numbers.
    const emailsToRegister = Array.from(
      new Set([contactEmail, explicitAuthEmail].filter((e) => isExplicitEmailAddress(e)))
    );
    const isApproved = isAccountApprovedForAccess(account);

    let primaryEmailKey = '';
    for (const email of emailsToRegister) {
      const emailKey = buildEmailDirectoryKey(email);
      if (!primaryEmailKey) primaryEmailKey = emailKey;
      const dirPath = `erp_clusters/${cluster}/email_directory/${emailKey}`;
      try {
        await setDoc(
          doc(firestore, `erp_clusters/${cluster}/email_directory`, emailKey),
          {
            email,
            userCode: account.userCode,
            username: account.username,
            fullName: account.fullName || account.username,
            roleKey,
            branch: normalizeRbacBranch(account.branch),
            permissions: account.permissions || 'صلاحية العرض',
            active: isApproved,
            updatedAt: Date.now(),
            serverUpdatedAt: serverTimestamp()
          },
          { merge: true }
        );
      } catch (err) {
        CloudErrorLogger.recordError('SYNC_EMAIL_DIRECTORY', dirPath, err);
      }
    }

    const rawUid = (linkedUid || account.linkedUid || account.remoteServerId || '').trim();
    const isGenuineUid = isGenuineFirebaseUid(rawUid);
    if (isGenuineUid && rawUid !== auth.currentUser.uid) {
      const cleanUid = safeId(rawUid, rawUid);
      const memberPath = `erp_clusters/${cluster}/cluster_members/${cleanUid}`;
      try {
        await setDoc(
          doc(firestore, `erp_clusters/${cluster}/cluster_members`, cleanUid),
          {
            uid: cleanUid,
            userCode: account.userCode,
            username: account.username,
            fullName: account.fullName,
            roleKey,
            branch: normalizeRbacBranch(account.branch),
            permissions: account.permissions || 'صلاحية العرض',
            active: isApproved,
            ...(primaryEmailKey ? { emailKey: primaryEmailKey } : {}),
            updatedAt: Date.now(),
            serverUpdatedAt: serverTimestamp()
          },
          { merge: true }
        );
      } catch (err) {
        CloudErrorLogger.recordError('SYNC_CLUSTER_MEMBER', memberPath, err);
      }
    }
  },

  /**
   * Ensures the authenticated non-anonymous Firebase Auth user has a matching `cluster_members/{uid}` document
   * (either via first-owner bootstrap or verified pre-provisioned `email_directory/{emailKey}`).
   */
  async ensureOwnClusterMemberRegistration(
    account: UserAccount | null,
    fbUid: string,
    fbEmail?: string | null
  ): Promise<void> {
    const fbUser = auth.currentUser;
    if (!fbUid || !fbUser || fbUser.isAnonymous) return;
    const cluster = ErpDataService.activeCluster;
    const cleanUid = safeId(fbUid, fbUid);
    const memberRef = doc(firestore, `erp_clusters/${cluster}/cluster_members`, cleanUid);

    try {
      let existingData: Record<string, any> | null = null;
      try {
        const serverExisting = await getDocFromServer(memberRef);
        if (serverExisting.exists() && !serverExisting.metadata.hasPendingWrites) {
          existingData = serverExisting.data() || {};
        }
      } catch (serverErr: any) {
        const errCode = String(serverErr?.code || '').toLowerCase();
        if (!errCode.includes('permission-denied') && !errCode.includes('unauthenticated')) {
          const cachedExisting = await getDoc(memberRef).catch(() => null);
          if (cachedExisting && cachedExisting.exists() && !cachedExisting.metadata.hasPendingWrites) {
            existingData = cachedExisting.data() || {};
          }
        }
      }

      if (existingData) {
        // Do not blindly overwrite active membership if it already belongs to this user
        const existingCode = String(existingData.userCode || '').trim();
        if (!account || !account.userCode || existingCode === account.userCode) {
          return;
        }
      }

      const ownerRef = doc(firestore, `erp_clusters/${cluster}/system_metadata`, 'cluster_owner');
      const ownerSnap = await getDocFromServer(ownerRef).catch(() => null);
      const ownerExists = Boolean(ownerSnap && ownerSnap.exists());
      const existingOwnerUid = ownerExists ? String(ownerSnap?.data()?.ownerUid || '') : '';
      const isEmailVerified = Boolean(fbUser.emailVerified);
      const verifiedFbEmail = isEmailVerified && fbUser.email ? fbUser.email.trim().toLowerCase() : '';
      const email = verifiedFbEmail || (fbEmail || '').trim().toLowerCase();
      const canBootstrapAdmin =
        (!ownerExists && account != null && (isSuperAdminAccount(account) || isSystemManager(account))) ||
        (ownerExists && existingOwnerUid === cleanUid) ||
        (isEmailVerified && (verifiedFbEmail === 'oaw7ab@gmail.com' || verifiedFbEmail === 'admin@pmp-paints.com'));

      if (canBootstrapAdmin && !existingData) {
        await setDoc(memberRef, {
          uid: cleanUid,
          userCode: account?.userCode || 'USR-ADMIN',
          roleKey: 'ADMIN',
          branch: 'ALL',
          permissions: account?.permissions || '',
          active: true,
          updatedAt: Date.now()
        }, { merge: true });
        if (!ownerExists || (isEmailVerified && (verifiedFbEmail === 'oaw7ab@gmail.com' || verifiedFbEmail === 'admin@pmp-paints.com'))) {
          await setDoc(ownerRef, {
            ownerUid: cleanUid,
            userCode: account?.userCode || 'USR-ADMIN',
            createdAt: Date.now()
          }, { merge: true }).catch(() => {});
        }
        return;
      }

      if (!existingData && email.includes('@') && isEmailVerified) {
        const emailKey = buildEmailDirectoryKey(email);
        const dirRef = doc(firestore, `erp_clusters/${cluster}/email_directory`, emailKey);
        const dirSnap = await getDocFromServer(dirRef).catch(() => getDoc(dirRef)).catch(() => null);
        if (dirSnap && dirSnap.exists()) {
          const d = dirSnap.data() || {};
          if (d.active === true && typeof d.roleKey === 'string' && d.roleKey.trim() !== '' && d.roleKey !== 'NONE') {
            const payload: Record<string, any> = {
              uid: cleanUid,
              emailKey,
              email,
              roleKey: String(d.roleKey).trim(),
              active: true,
              updatedAt: Date.now()
            };
            if (typeof d.userCode === 'string') payload.userCode = d.userCode;
            if (typeof d.username === 'string' && d.username.trim()) payload.username = d.username.trim();
            if (typeof d.fullName === 'string' && d.fullName.trim()) payload.fullName = d.fullName.trim();
            if (typeof d.branch === 'string') payload.branch = d.branch;
            if (typeof d.permissions === 'string') payload.permissions = d.permissions;
            await setDoc(memberRef, payload, { merge: true });
            return;
          }
        }
      }
    } catch (err) {
      CloudErrorLogger.recordError(
        'ENSURE_CLUSTER_MEMBER',
        `erp_clusters/${cluster}/cluster_members/${cleanUid}`,
        err
      );
    }
  },

  /**
   * Approves a pending request and activates the account across Firestore.
   */
  async approvePendingRequest(
    requestAccount: UserAccount,
    actorAccount: UserAccount,
    assignedRole: string,
    assignedPermissions: string,
    assignedBranch: string
  ): Promise<UserAccount> {
    const check = validatePermissionChange(actorAccount, requestAccount, assignedRole, assignedPermissions);
    if (!check.allowed) {
      throw new Error(check.reasonAr);
    }

    const cluster = ErpDataService.activeCluster;
    const approvedCode = requestAccount.userCode.startsWith('REQ-')
      ? `EMP-${Date.now().toString().slice(-5)}`
      : requestAccount.userCode;
    const userDocId = safeId(approvedCode, `USR-${requestAccount.id}`);

    const updated: UserAccount = {
      ...requestAccount,
      userCode: approvedCode,
      role: assignedRole || requestAccount.role,
      branch: assignedBranch || requestAccount.branch,
      permissions: assignedPermissions || 'صلاحية العرض',
      syncStatus: 'APPROVED_BY_MANAGER',
      active: true
    };
    updated.roleType = resolveUserRoleType(updated);

    const approvePayload: Record<string, any> = {
      id: updated.id,
      userCode: updated.userCode,
      fullName: updated.fullName,
      username: updated.username,
      phoneOrEmail: updated.phoneOrEmail,
      role: updated.role,
      branch: updated.branch,
      permissions: updated.permissions,
      serverSyncToken: updated.serverSyncToken || `SYNC_${Date.now()}`,
      remoteServerId: updated.linkedUid || updated.remoteServerId || `CLOUD-${updated.userCode}`,
      ...(updated.linkedUid ? { linkedUid: updated.linkedUid } : {}),
      syncStatus: 'APPROVED_BY_MANAGER',
      serverEndpoint: cluster,
      active: true,
      serverUpdatedAt: serverTimestamp()
    };
    if (updated.pinOrPassword && updated.pinOrPassword.trim().length > 0) {
      approvePayload.pinOrPassword = updated.pinOrPassword.trim();
    }

    await setDoc(
      doc(firestore, `erp_clusters/${cluster}/user_accounts`, userDocId),
      approvePayload,
      { merge: true }
    );

    // Clean pending_requests entry
    if (requestAccount.phoneOrEmail) {
      await deleteDoc(
        doc(firestore, `erp_clusters/${cluster}/pending_requests`, safeId(requestAccount.phoneOrEmail, userDocId))
      ).catch(() => {});
    }
    if (requestAccount.userCode !== approvedCode) {
      await deleteDoc(
        doc(firestore, `erp_clusters/${cluster}/user_accounts`, safeId(requestAccount.userCode, userDocId))
      ).catch(() => {});
    }

    await this.syncRbacDirectoryForAccount(updated, requestAccount.linkedUid);

    await this.logAuditEntry({
      entryId: `RBAC-LOG-${Date.now()}`,
      targetUserCode: updated.userCode,
      targetUsername: updated.username,
      targetFullName: updated.fullName,
      actorUsername: actorAccount.username,
      actorRole: actorAccount.role,
      previousRole: 'PENDING',
      newRole: updated.role,
      addedPermissions: updated.permissions.split(',').filter(Boolean),
      removedPermissions: [],
      reason: 'اعتماد حساب موظف معلق وتفعيل الصلاحيات',
      changedAtMillis: Date.now(),
      formattedDate: new Date().toLocaleString('ar-EG')
    });

    return updated;
  },

  /**
   * Self-profile update adhering strictly to the 8 allowed self-update keys in `firestore.rules`.
   */
  async updateOwnProfile(
    currentAccount: UserAccount,
    changes: { fullName?: string; phoneOrEmail?: string; lastLoginAt?: number; rawNewPassword?: string }
  ): Promise<void> {
    const cluster = ErpDataService.activeCluster;
    const docId = safeId(currentAccount.userCode, `USR-${currentAccount.id}`);
    const payload: Record<string, any> = {
      updatedAt: Date.now(),
      serverUpdatedAt: serverTimestamp()
    };
    if (typeof changes.fullName === 'string' && changes.fullName.trim()) {
      payload.fullName = changes.fullName.trim().slice(0, 120);
    }
    if (typeof changes.phoneOrEmail === 'string') {
      payload.phoneOrEmail = changes.phoneOrEmail.trim().slice(0, 120);
    }
    if (typeof changes.lastLoginAt === 'number') {
      payload.lastLoginAt = changes.lastLoginAt;
    }
    if (changes.rawNewPassword && changes.rawNewPassword.trim().length > 0) {
      payload.pinOrPassword = await hashPassword(changes.rawNewPassword.trim());
    }

    const path = `erp_clusters/${cluster}/user_accounts/${docId}`;
    try {
      await setDoc(doc(firestore, `erp_clusters/${cluster}/user_accounts`, docId), payload, {
        merge: true
      });
    } catch (err) {
      CloudErrorLogger.recordError('UPDATE_OWN_PROFILE', path, err);
      throw err;
    }
  },

  /**
   * Updates an employee account directly in `/erp_clusters/{activeCluster}/user_accounts`
   * matching Android schema and enforcing RBAC anti-escalation rules.
   */
  async updateEmployee(
    updatedAccount: UserAccount,
    actorAccount: UserAccount,
    reason: string = 'تحديث الصلاحيات وبيانات الحساب',
    rawNewPassword?: string
  ): Promise<boolean> {
    const check = validatePermissionChange(
      actorAccount,
      updatedAccount,
      updatedAccount.role,
      updatedAccount.permissions
    );
    if (!check.allowed) {
      throw new Error(check.reasonAr);
    }

    const cluster = ErpDataService.activeCluster;
    const docId = safeId(updatedAccount.userCode, `USR-${updatedAccount.id}`);

    let passwordHash = updatedAccount.pinOrPassword;
    let provisionedUid = updatedAccount.linkedUid || '';
    const corpAuthEmail = resolveCorporateAuthEmail(
      updatedAccount.username,
      updatedAccount.phoneOrEmail,
      updatedAccount.userCode
    );
    if (rawNewPassword && rawNewPassword.trim().length > 0) {
      passwordHash = await hashPassword(rawNewPassword.trim());
    }

    const payload: Record<string, any> = {
      id: updatedAccount.id,
      userCode: updatedAccount.userCode,
      fullName: updatedAccount.fullName,
      username: updatedAccount.username,
      phoneOrEmail: updatedAccount.phoneOrEmail || '',
      authEmail: corpAuthEmail,
      ...(provisionedUid ? { linkedUid: provisionedUid } : {}),
      role: updatedAccount.role,
      branch: updatedAccount.branch,
      permissions: updatedAccount.permissions,
      serverSyncToken: updatedAccount.serverSyncToken || `SYNC_${Date.now()}`,
      remoteServerId: updatedAccount.remoteServerId || `CLOUD-${updatedAccount.userCode}`,
      syncStatus: updatedAccount.syncStatus || 'APPROVED_BY_MANAGER',
      serverEndpoint: cluster,
      active: updatedAccount.active,
      serverUpdatedAt: serverTimestamp()
    };

    if (passwordHash && passwordHash.trim().length > 0) {
      payload.pinOrPassword = passwordHash.trim();
    }

    const userPath = `erp_clusters/${cluster}/user_accounts/${docId}`;
    try {
      await setDoc(doc(firestore, `erp_clusters/${cluster}/user_accounts`, docId), payload, {
        merge: true
      });
    } catch (err) {
      CloudErrorLogger.recordError('UPDATE_EMPLOYEE', userPath, err);
      throw err;
    }

    await this.syncRbacDirectoryForAccount(updatedAccount, provisionedUid || updatedAccount.linkedUid);

    await this.logAuditEntry({
      entryId: `RBAC-LOG-${Date.now()}`,
      targetUserCode: updatedAccount.userCode,
      targetUsername: updatedAccount.username,
      targetFullName: updatedAccount.fullName,
      actorUsername: actorAccount.username,
      actorRole: actorAccount.role,
      previousRole: '',
      newRole: updatedAccount.role,
      addedPermissions: [],
      removedPermissions: [],
      reason,
      changedAtMillis: Date.now(),
      formattedDate: new Date().toLocaleString('ar-EG')
    });

    await ErpDataService.logAudit(
      actorAccount.username,
      'UPDATE_USER_RBAC',
      `${reason} — المستهدف: ${updatedAccount.fullName} (@${updatedAccount.username})`
    );

    return true;
  },

  /**
   * Creates a new employee account in `/erp_clusters/{activeCluster}/user_accounts`
   * with PBKDF2-HMAC-SHA256 hashed password/PIN compatible with Android PasswordSecurityUtil.
   */
  async createEmployee(
    newAccount: Partial<UserAccount> & { rawPassword?: string },
    actorAccount: UserAccount
  ): Promise<UserAccount> {
    const check = validatePermissionChange(
      actorAccount,
      null,
      newAccount.role || 'موظف',
      newAccount.permissions || 'صلاحية العرض'
    );
    if (!check.allowed) {
      throw new Error(check.reasonAr);
    }

    const cluster = ErpDataService.activeCluster;
    const id = Date.now();
    const userCode = (newAccount.userCode || `EMP-${String(id).slice(-4)}`).trim();
    const docId = safeId(userCode, `USR-${id}`);
    const rawPass = (newAccount.rawPassword || newAccount.pinOrPassword || '').trim();
    if (!rawPass || rawPass.length < 4) {
      throw new Error('كلمة المرور أو رمز PIN يجب أن لا يقل عن 4 خانات');
    }

    const hashedSecret = await hashPassword(rawPass);
    const resolvedUsername = (newAccount.username || userCode.toLowerCase()).trim();
    const corpAuthEmail = resolveCorporateAuthEmail(resolvedUsername, newAccount.phoneOrEmail, userCode);
    const provisionedUid: string | null = null;

    const fullAccount: UserAccount = {
      id,
      userCode,
      fullName: (newAccount.fullName || '').trim(),
      username: resolvedUsername,
      phoneOrEmail: (newAccount.phoneOrEmail || '').trim(),
      pinOrPassword: hashedSecret,
      role: newAccount.role || 'موظف',
      roleType: 'EMPLOYEE',
      branch: newAccount.branch || 'الخرطوم',
      permissions: newAccount.permissions || 'صلاحية العرض',
      serverSyncToken: `SYNC_${id}`,
      remoteServerId: provisionedUid || `CLOUD-${userCode}`,
      linkedUid: provisionedUid || undefined,
      authEmail: corpAuthEmail,
      syncStatus: 'APPROVED_BY_MANAGER',
      active: newAccount.active !== false,
      createdAt: new Date().toLocaleDateString('ar-EG')
    };
    fullAccount.roleType = resolveUserRoleType(fullAccount);

    const payload = {
      id: fullAccount.id,
      userCode: fullAccount.userCode,
      fullName: fullAccount.fullName,
      username: fullAccount.username,
      phoneOrEmail: fullAccount.phoneOrEmail,
      authEmail: corpAuthEmail,
      ...(provisionedUid ? { linkedUid: provisionedUid } : {}),
      pinOrPassword: hashedSecret,
      role: fullAccount.role,
      branch: fullAccount.branch,
      permissions: fullAccount.permissions,
      serverSyncToken: fullAccount.serverSyncToken,
      remoteServerId: fullAccount.remoteServerId,
      syncStatus: 'APPROVED_BY_MANAGER',
      serverEndpoint: cluster,
      active: fullAccount.active,
      createdAt: id,
      serverUpdatedAt: serverTimestamp()
    };

    try {
      await setDoc(doc(firestore, `erp_clusters/${cluster}/user_accounts`, docId), payload, {
        merge: true
      });
    } catch (err) {
      CloudErrorLogger.recordError('CREATE_EMPLOYEE', `erp_clusters/${cluster}/user_accounts/${docId}`, err);
      throw err;
    }

    await this.syncRbacDirectoryForAccount(fullAccount, provisionedUid);

    // Clear any prior deleted_users tombstone if re-creating
    await deleteDoc(doc(firestore, `erp_clusters/${cluster}/deleted_users`, safeId(`DEL-${userCode}`, `DEL-${id}`))).catch(
      () => {}
    );

    await this.logAuditEntry({
      entryId: `RBAC-LOG-${Date.now()}`,
      targetUserCode: fullAccount.userCode,
      targetUsername: fullAccount.username,
      targetFullName: fullAccount.fullName,
      actorUsername: actorAccount.username,
      actorRole: actorAccount.role,
      previousRole: 'NONE',
      newRole: fullAccount.role,
      addedPermissions: fullAccount.permissions.split(',').filter(Boolean),
      removedPermissions: [],
      reason: 'إنشاء حساب موظف جديد واعتماد الصلاحيات',
      changedAtMillis: Date.now(),
      formattedDate: new Date().toLocaleString('ar-EG')
    });

    await ErpDataService.logAudit(
      actorAccount.username,
      'CREATE_USER',
      `إنشاء حساب @${fullAccount.username} (${fullAccount.userCode}) بدور ${fullAccount.role}`
    );

    return fullAccount;
  },

  /**
   * Deletes/archives a user account and writes a `deleted_users` tombstone matching Android.
   */
  async deleteEmployee(targetAccount: UserAccount, actorAccount: UserAccount): Promise<boolean> {
    if (isSuperAdminAccount(targetAccount)) {
      throw new Error('لا يمكن حذف الحساب الرئيسي لمدير النظام admin');
    }
    if (!canConfigureEmployeePermissions(actorAccount) || isSameAccount(actorAccount, targetAccount)) {
      throw new Error('لا يمكن للمستخدم حذف حسابه أو تنفيذ الحذف بدون صلاحية إدارة المستخدمين');
    }
    if (!canModifyEmployeeTarget(actorAccount, targetAccount)) {
      throw new Error('لا يمكن لغير مدير النظام الرئيسي حذف حساب مدير أو مشرف');
    }

    const cluster = ErpDataService.activeCluster;
    const docId = safeId(targetAccount.userCode, `USR-${targetAccount.id}`);
    const tombId = safeId(`DEL-${targetAccount.userCode}`, `DEL-${targetAccount.id}`);

    try {
      await deleteDoc(doc(firestore, `erp_clusters/${cluster}/user_accounts`, docId));
      await setDoc(
        doc(firestore, `erp_clusters/${cluster}/deleted_users`, tombId),
        {
          userCode: targetAccount.userCode,
          username: targetAccount.username,
          phoneOrEmail: targetAccount.phoneOrEmail || '',
          deletedBy: actorAccount.username,
          deletedAt: Date.now(),
          serverUpdatedAt: serverTimestamp()
        },
        { merge: true }
      );
    } catch (err) {
      CloudErrorLogger.recordError('DELETE_EMPLOYEE', `erp_clusters/${cluster}/user_accounts/${docId}`, err);
      throw err;
    }

    const email = (targetAccount.phoneOrEmail || '').trim().toLowerCase();
    if (email.includes('@')) {
      await deleteDoc(doc(firestore, `erp_clusters/${cluster}/email_directory`, buildEmailDirectoryKey(email))).catch(
        () => {}
      );
    }

    await this.logAuditEntry({
      entryId: `RBAC-LOG-${Date.now()}`,
      targetUserCode: targetAccount.userCode,
      targetUsername: targetAccount.username,
      targetFullName: targetAccount.fullName,
      actorUsername: actorAccount.username,
      actorRole: actorAccount.role,
      previousRole: targetAccount.role,
      newRole: 'DELETED',
      addedPermissions: [],
      removedPermissions: [],
      reason: 'حذف / إزالة حساب الموظف من المنظومة السحابية',
      changedAtMillis: Date.now(),
      formattedDate: new Date().toLocaleString('ar-EG')
    });

    return true;
  },

  /**
   * Logs an RBAC audit entry into `/erp_clusters/{activeCluster}/permission_audit_logs`.
   */
  async logAuditEntry(entry: PermissionChangeAuditEntry): Promise<void> {
    try {
      const cluster = ErpDataService.activeCluster;
      const docId = safeId(entry.entryId, `AUD-${Date.now()}`);
      await setDoc(doc(firestore, `erp_clusters/${cluster}/permission_audit_logs`, docId), {
        ...entry,
        createdAt: serverTimestamp()
      });
    } catch (err) {
      console.warn('Permission audit log write note:', sanitizeCloudMessage(err));
    }
  },

  /**
   * Fetches latest permission change audit entries from Firestore.
   */
  async getAuditLogs(limitCount: number = 30): Promise<PermissionChangeAuditEntry[]> {
    const cluster = ErpDataService.activeCluster;
    const snap = await getDocsFromServer(collection(firestore, `erp_clusters/${cluster}/permission_audit_logs`));
    const logs: PermissionChangeAuditEntry[] = [];
    snap.forEach((d) => {
      logs.push(d.data() as PermissionChangeAuditEntry);
    });
    return logs
      .sort((a, b) => (b.changedAtMillis || 0) - (a.changedAtMillis || 0))
      .slice(0, limitCount);
  },

  /**
   * Backfills missing `email_directory` and `cluster_members/{uid}` documents for pre-existing
   * accounts whenever a primary Admin signs in, eliminating legacy PERMISSION_DENIED writes.
   */
  async syncExistingLinkedAccountsMembership(): Promise<void> {
    if (!auth.currentUser || auth.currentUser.isAnonymous) return;
    try {
      const accounts = await this.getAllEmployees();
      for (const acc of accounts) {
        if (!isAccountApprovedForAccess(acc)) continue;
        const uidCandidate = String(acc.linkedUid || acc.remoteServerId || '').trim();
        const isFirebaseUid = isGenuineFirebaseUid(uidCandidate);
        const hasExplicitEmail = isExplicitEmailAddress(acc.phoneOrEmail) || isExplicitEmailAddress(acc.authEmail);
        if (isFirebaseUid || hasExplicitEmail) {
          await this.syncRbacDirectoryForAccount(acc, isFirebaseUid ? uidCandidate : null).catch(() => {});
        }
      }
    } catch {
      // Non-fatal background RBAC directory reconciliation
    }
  }
};
