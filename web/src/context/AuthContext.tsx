import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import {
  User,
  onAuthStateChanged,
  signOut as fbSignOut,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  sendPasswordResetEmail
} from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, firestore, googleAuthProvider } from '../config/firebaseConfig';
import { UserAccount, UserRoleType } from '../types/erp';
import {
  resolveUserRoleType,
  checkActionPermission,
  checkModuleAccess,
  isBlockedAccountSyncStatus
} from '../services/SecurityService';
import { AccountService } from '../services/AccountService';
import { ErpDataService, safeId } from '../services/ErpDataService';
import { UnifiedSyncServer } from '../services/UnifiedSyncServer';
import {
  verifyPassword,
  needsUpgradeToPbkdf2,
  LoginRateLimiter
} from '../services/PasswordSecurity';
import { getDesktopBridge } from '../utils/desktopBridge';
import { safeStorageGet, safeStorageRemove, safeStorageSet } from '../utils/safeStorage';
import { assertTrustedAuthDomain } from '../utils/authDomainGuard';
import {
  SESSION_STORAGE_KEY,
  AuthLoginMethod,
  DeviceSessionRecord,
  buildUsernameAuthEmailCandidates,
  createSealedSessionJson,
  deactivateDeviceSession,
  getOrCreateDeviceId,
  readDeviceSessions,
  registerOrUpdateDeviceSession,
  sanitizeAccountForSession,
  verifyAndParseStoredSession
} from '../utils/authSessionManager';

function formatLockDurationAr(seconds: number): string {
  const mins = Math.max(1, Math.ceil(seconds / 60));
  return `${mins} دقيقة`;
}

export interface PendingApprovalNotice {
  email: string;
  displayName?: string;
  status: 'PENDING' | 'UNVERIFIED' | 'BLOCKED' | 'UNREGISTERED';
  messageAr: string;
  messageEn: string;
}

function translateWebAuthError(err: any): { ar: string; en: string } {
  const code = String(err?.code || '').toLowerCase();
  const host = typeof window !== 'undefined' ? window.location.hostname : '';
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return {
        ar: 'تم إغلاق نافذة تسجيل الدخول عبر Google قبل إتمام العملية. اضغط الزر للمحاولة مجدداً.',
        en: 'Google sign-in popup was closed before finishing. Click the button to try again.'
      };
    case 'auth/unauthorized-domain':
      return {
        ar: `النطاق الحالي (${host}) غير مضاف في النطاقات المصرح بها في Firebase Auth (Authorized Domains). يرجى إضافته من لوحة Firebase.`,
        en: `Current domain (${host}) is not listed under Firebase Auth Authorized Domains.`
      };
    case 'auth/network-request-failed':
      return {
        ar: 'تعذر الاتصال بخوادم Google للمصادقة. يرجى التحقق من اتصال الإنترنت والمحاولة مرة أخرى.',
        en: 'Network error while connecting to Google Auth. Please check your connection and retry.'
      };
    case 'auth/user-disabled':
      return {
        ar: 'تم تعطيل حساب Google هذا من قبل الإدارة. يرجى التواصل مع مدير النظام.',
        en: 'This Google account has been disabled by administration.'
      };
    case 'auth/too-many-requests':
      return {
        ar: 'تم إيقاف المحاولات مؤقتاً بسبب كثرة الطلبات. يرجى الانتظار بضع دقائق ثم المحاولة مجدداً.',
        en: 'Too many requests. Please wait a few minutes and try again.'
      };
    case 'auth/operation-not-allowed':
      return {
        ar: 'تسجيل الدخول عبر Google غير مفعل حالياً في إعدادات Firebase Auth.',
        en: 'Google Sign-In is currently not enabled in Firebase Auth settings.'
      };
    case 'auth/web-storage-unsupported':
      return {
        ar: 'المتصفح يمنع التخزين المحلي المطلوب للمصادقة. يرجى السماح بملفات تعريف الارتباط أو استخدام متصفح حديث.',
        en: 'Browser storage is blocked. Please enable cookies/storage or use a modern browser.'
      };
    case 'auth/internal-error':
      return {
        ar: 'حدث خطأ مؤقت في خدمة المصادقة السحابية. يرجى إعادة المحاولة.',
        en: 'Temporary authentication service error. Please try again.'
      };
    default:
      if (err?.message && !String(err.message).startsWith('Firebase:')) {
        return { ar: String(err.message), en: String(err.message) };
      }
      return {
        ar: 'تعذر إتمام تسجيل الدخول عبر Google حالياً. يرجى المحاولة مرة أخرى.',
        en: 'Unable to complete Google sign-in right now. Please try again.'
      };
  }
}

interface AuthContextType {
  currentUser: User | null;
  linkedAccount: UserAccount | null;
  userProfile: UserAccount | null;
  userRoleType: UserRoleType;
  isLoading: boolean;
  isAuthenticating: boolean;
  isSuperAdmin: boolean;
  isManager: boolean;
  isEmployee: boolean;
  currentDeviceId: string;
  deviceSessions: DeviceSessionRecord[];
  sessionExpiredNotice: string | null;
  pendingApprovalNotice: PendingApprovalNotice | null;
  authRedirectError: string | null;
  clearSessionExpiredNotice: () => void;
  clearPendingApprovalNotice: () => void;
  clearAuthRedirectError: () => void;
  canAccessModule: (moduleName: string) => boolean;
  canPerformAction: (actionToken: string) => boolean;
  loginWithEmail: (email: string, pass: string) => Promise<void>;
  loginWithUsernamePin: (username: string, pin: string) => Promise<void>;
  loginWithGoogle: () => Promise<'APPROVED' | 'PENDING' | 'BLOCKED' | 'UNVERIFIED' | 'REDIRECT'>;
  recheckGoogleApproval: () => Promise<'APPROVED' | 'PENDING' | 'BLOCKED' | 'UNVERIFIED'>;
  switchAccount: (identifier: string, secret: string) => Promise<UserAccount>;
  revokeDeviceSession: (deviceId: string) => Promise<void>;
  requestPasswordReset: (email: string) => Promise<void>;
  signOut: () => Promise<void>;
  updateCurrentUserProfile: (data: Partial<UserAccount>) => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  currentUser: null,
  linkedAccount: null,
  userProfile: null,
  userRoleType: 'EMPLOYEE',
  isLoading: true,
  isAuthenticating: false,
  isSuperAdmin: false,
  isManager: false,
  isEmployee: true,
  currentDeviceId: '',
  deviceSessions: [],
  sessionExpiredNotice: null,
  pendingApprovalNotice: null,
  authRedirectError: null,
  clearSessionExpiredNotice: () => {},
  clearPendingApprovalNotice: () => {},
  clearAuthRedirectError: () => {},
  canAccessModule: () => false,
  canPerformAction: () => false,
  loginWithEmail: async () => {},
  loginWithUsernamePin: async () => {},
  loginWithGoogle: async () => 'PENDING',
  recheckGoogleApproval: async () => 'PENDING',
  switchAccount: async () => {
    throw new Error('AuthProvider not initialized');
  },
  revokeDeviceSession: async () => {},
  requestPasswordReset: async () => {},
  signOut: async () => {},
  updateCurrentUserProfile: async () => {}
});

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [linkedAccount, setLinkedAccount] = useState<UserAccount | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [currentDeviceId] = useState<string>(() => getOrCreateDeviceId());
  const [deviceSessions, setDeviceSessions] = useState<DeviceSessionRecord[]>(() => readDeviceSessions());
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState<string | null>(null);
  const [pendingApprovalNotice, setPendingApprovalNotice] = useState<PendingApprovalNotice | null>(null);
  const [authRedirectError, setAuthRedirectError] = useState<string | null>(null);

  // Refs eliminate stale closures in onAuthStateChanged & prevent race conditions on switch/logout/double-submit
  const linkedAccountRef = useRef<UserAccount | null>(null);
  const loginMethodRef = useRef<AuthLoginMethod>('GOOGLE_OPTIONAL');
  const explicitSignOutRef = useRef<boolean>(false);
  const isSubmittingRef = useRef<boolean>(false);
  const isSwitchingAccountRef = useRef<boolean>(false);

  const clearSessionExpiredNotice = useCallback(() => {
    setSessionExpiredNotice(null);
  }, []);

  const clearPendingApprovalNotice = useCallback(() => {
    setPendingApprovalNotice(null);
  }, []);

  const clearAuthRedirectError = useCallback(() => {
    setAuthRedirectError(null);
  }, []);

  const persistSession = useCallback(
    (account: UserAccount | null, loginMethod?: AuthLoginMethod) => {
      if (account) {
        const effectiveMethod = loginMethod || loginMethodRef.current || 'GOOGLE_OPTIONAL';
        loginMethodRef.current = effectiveMethod;
        explicitSignOutRef.current = false;
        const issuedAt = Date.now();
        const sanitized = sanitizeAccountForSession(account);
        linkedAccountRef.current = sanitized;
        setLinkedAccount(sanitized);
        setSessionExpiredNotice(null);
        setPendingApprovalNotice(null);
        setAuthRedirectError(null);
        setDeviceSessions(registerOrUpdateDeviceSession(sanitized, effectiveMethod, currentDeviceId, issuedAt));
        void UnifiedSyncServer.registerOrHeartbeatNode({
          userCode: sanitized.userCode,
          username: sanitized.username,
          branch: sanitized.branch,
          status: 'ONLINE'
        });

        void createSealedSessionJson(sanitized, issuedAt, effectiveMethod, currentDeviceId)
          .then((payloadStr) => {
            safeStorageSet(SESSION_STORAGE_KEY, payloadStr);
            const desktopBridge = getDesktopBridge();
            if (desktopBridge) {
              void desktopBridge.secureStorageSet(SESSION_STORAGE_KEY, payloadStr).catch(() => {});
            }
          })
          .catch(() => {
            safeStorageRemove(SESSION_STORAGE_KEY);
            const desktopBridge = getDesktopBridge();
            if (desktopBridge) {
              void desktopBridge.secureStorageRemove(SESSION_STORAGE_KEY).catch(() => {});
            }
          });
      } else {
        linkedAccountRef.current = null;
        setLinkedAccount(null);
        safeStorageRemove(SESSION_STORAGE_KEY);
        const desktopBridge = getDesktopBridge();
        if (desktopBridge) {
          void desktopBridge.secureStorageRemove(SESSION_STORAGE_KEY).catch(() => {});
        }
      }
    },
    [currentDeviceId]
  );

  // Restore cached session ONLY if its cryptographic integrity seal & TTL are valid
  useEffect(() => {
    let cancelled = false;
    const validateStoredSession = async () => {
      try {
        let saved = safeStorageGet(SESSION_STORAGE_KEY);
        const desktopBridge = getDesktopBridge();
        if (!saved && desktopBridge) {
          saved = await desktopBridge.secureStorageGet(SESSION_STORAGE_KEY).catch(() => null);
        }
        const restored = await verifyAndParseStoredSession(saved);
        if (cancelled) return;

        if (restored.status === 'VALID' && restored.account) {
          linkedAccountRef.current = restored.account;
          loginMethodRef.current = restored.loginMethod || 'GOOGLE_OPTIONAL';
          setLinkedAccount(restored.account);
          setDeviceSessions(
            registerOrUpdateDeviceSession(
              restored.account,
              loginMethodRef.current,
              restored.deviceId || currentDeviceId
            )
          );
        } else if (restored.status === 'EXPIRED') {
          safeStorageRemove(SESSION_STORAGE_KEY);
          if (desktopBridge) {
            void desktopBridge.secureStorageRemove(SESSION_STORAGE_KEY).catch(() => {});
          }
          if (linkedAccountRef.current) {
            linkedAccountRef.current = null;
            setLinkedAccount(null);
          }
          explicitSignOutRef.current = true;
          void fbSignOut(auth).catch(() => {});
          setDeviceSessions(deactivateDeviceSession(currentDeviceId));
          setSessionExpiredNotice('انتهت صلاحية جلسة العمل الحالية لأسباب أمنية. يرجى تسجيل الدخول مجدداً.');
        } else if (restored.status === 'INVALID') {
          safeStorageRemove(SESSION_STORAGE_KEY);
          if (desktopBridge) {
            void desktopBridge.secureStorageRemove(SESSION_STORAGE_KEY).catch(() => {});
          }
          if (linkedAccountRef.current) {
            linkedAccountRef.current = null;
            setLinkedAccount(null);
          }
          explicitSignOutRef.current = true;
          void fbSignOut(auth).catch(() => {});
        }
      } catch {
        safeStorageRemove(SESSION_STORAGE_KEY);
      }
    };

    void validateStoredSession();

    const onVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (linkedAccountRef.current) {
        void validateStoredSession();
      }
    };
    const intervalId = setInterval(() => {
      if (linkedAccountRef.current) {
        void validateStoredSession();
      }
    }, 5 * 60 * 1000);

    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onVisibilityOrFocus);
      document.addEventListener('visibilitychange', onVisibilityOrFocus);
    }

    return () => {
      cancelled = true;
      clearInterval(intervalId);
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onVisibilityOrFocus);
        document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      }
    };
  }, [currentDeviceId]);

  // Start global tombstone & epoch sync ONLY when Firebase Auth session is active
  useEffect(() => {
    if (!currentUser) return;
    const unsubTomb = ErpDataService.subscribeTombstonesAndEpoch();
    return () => unsubTomb();
  }, [currentUser?.uid]);

  const validateAccountAccessState = useCallback((account: UserAccount) => {
    const status = String(account.syncStatus || '').trim().toUpperCase();
    if (status === 'PENDING_MANAGER_APPROVAL') {
      throw new Error('حسابك بانتظار موافقة مدير النظام وتفعيل الصلاحيات.');
    }
    if (status === 'SUSPENDED' || status === 'DISABLED' || status === 'REJECTED' || status === 'DELETED' || !account.active) {
      throw new Error('تم تجميد هذا الحساب من قبل الإدارة. يرجى مراجعة مدير النظام.');
    }
  }, []);

  const completeVerifiedGoogleUser = useCallback(
    async (
      fbUser: User,
      source: 'POPUP' | 'REDIRECT' | 'RESTORE' | 'RECHECK'
    ): Promise<'APPROVED' | 'PENDING' | 'BLOCKED' | 'UNVERIFIED'> => {
      const email = (fbUser?.email || '').trim().toLowerCase();
      if (!email) {
        await fbSignOut(auth).catch(() => {});
        setPendingApprovalNotice({
          email: '',
          status: 'UNVERIFIED',
          messageAr: 'لم يتم استلام البريد الإلكتروني من حساب Google. يرجى اختيار حساب Google صالح.',
          messageEn: 'No email address was received from Google. Please choose a valid Google account.'
        });
        return 'UNVERIFIED';
      }

      if (!fbUser.emailVerified) {
        explicitSignOutRef.current = true;
        await fbSignOut(auth).catch(() => {});
        setPendingApprovalNotice({
          email,
          displayName: fbUser.displayName || undefined,
          status: 'UNVERIFIED',
          messageAr: 'يجب أن يكون البريد الإلكتروني لحساب Google موثقاً ومعتمداً من إدارة النظام.',
          messageEn: 'Your Google email address must be verified and approved by company administration.'
        });
        return 'UNVERIFIED';
      }

      const resolution = await AccountService.resolveGoogleSignInStatus(fbUser);
      if (resolution.status === 'APPROVED' && resolution.account) {
        const matched = resolution.account;
        validateAccountAccessState(matched);
        if (resolveUserRoleType(matched) === 'SUPER_ADMIN') {
          void AccountService.syncExistingLinkedAccountsMembership();
        }
        void ErpDataService.flushPendingAuditLogs();
        LoginRateLimiter.recordSuccess(email);
        if (source !== 'RESTORE') {
          await ErpDataService.logAudit(
            matched.username,
            'WEB_LOGIN_GOOGLE',
            `تسجيل دخول موحد عبر حساب Google المعتمد (${email})`
          ).catch(() => {});
        }
        persistSession(matched, 'GOOGLE_OPTIONAL');
        return 'APPROVED';
      }

      if (resolution.status === 'BLOCKED') {
        explicitSignOutRef.current = true;
        await fbSignOut(auth).catch(() => {});
        setPendingApprovalNotice({
          email,
          displayName: fbUser.displayName || undefined,
          status: 'BLOCKED',
          messageAr: resolution.reasonAr,
          messageEn: resolution.reasonEn
        });
        return 'BLOCKED';
      }

      if (resolution.status === 'PENDING') {
        explicitSignOutRef.current = true;
        await fbSignOut(auth).catch(() => {});
        setPendingApprovalNotice({
          email,
          displayName: fbUser.displayName || undefined,
          status: 'PENDING',
          messageAr: resolution.reasonAr,
          messageEn: resolution.reasonEn
        });
        return 'PENDING';
      }

      // Unregistered verified Google account -> register single pending request for admin review (never auto-approve)
      await AccountService.submitPendingGoogleRequest(email, fbUser.displayName || email.split('@')[0]).catch(
        (reqErr) => {
          console.warn('Pending request submission note:', reqErr);
        }
      );
      explicitSignOutRef.current = true;
      await fbSignOut(auth).catch(() => {});
      setPendingApprovalNotice({
        email,
        displayName: fbUser.displayName || undefined,
        status: 'PENDING',
        messageAr:
          'تم إرسال طلب ربط حساب Google الخاص بك إلى مدير النظام بنجاح. بمجرد تفعيل الحساب وتحديد الصلاحيات يمكنك الدخول مباشرة.',
        messageEn:
          'Your Google account access request has been sent to the administrator. Once approved, you can sign in directly.'
      });
      return 'PENDING';
    },
    [persistSession, validateAccountAccessState]
  );

  // Firebase Auth listener + Google redirect completion with real error surfacing
  // Uses linkedAccountRef, explicitSignOutRef & isSwitchingAccountRef so switching or signing out NEVER bounces back
  useEffect(() => {
    void getRedirectResult(auth)
      .then(async (redirectResult) => {
        if (redirectResult?.user && !isSwitchingAccountRef.current && !isSubmittingRef.current) {
          await completeVerifiedGoogleUser(redirectResult.user, 'REDIRECT');
        }
      })
      .catch((redirectErr: any) => {
        const translated = translateWebAuthError(redirectErr);
        setAuthRedirectError(translated.ar);
      });

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (isSwitchingAccountRef.current || isSubmittingRef.current) {
        return;
      }
      if (user?.isAnonymous) {
        await fbSignOut(auth).catch(() => {});
        setCurrentUser(null);
        setIsLoading(false);
        return;
      }
      setCurrentUser(user);
      if (!user) {
        if (explicitSignOutRef.current && linkedAccountRef.current) {
          persistSession(null);
        }
        setIsLoading(false);
        return;
      }
      if (!linkedAccountRef.current && !explicitSignOutRef.current) {
        try {
          await completeVerifiedGoogleUser(user, 'RESTORE');
        } catch (err) {
          console.warn('Linked account sync note:', err);
        }
      }
      setIsLoading(false);
    });

    return () => unsubscribe();
  }, [completeVerifiedGoogleUser, persistSession]);

  // Live session security listener: watches Firestore user_accounts & deleted_users so suspended/deleted/spoofed sessions terminate immediately
  useEffect(() => {
    if (!linkedAccount?.userCode || !currentUser) return;
    const cluster = ErpDataService.activeCluster;
    const docId = safeId(linkedAccount.userCode, `USR-${linkedAccount.id}`);
    const userRef = doc(firestore, `erp_clusters/${cluster}/user_accounts`, docId);
    const deletedRef = doc(firestore, `erp_clusters/${cluster}/deleted_users`, docId);

    const unsubDeleted = onSnapshot(
      deletedRef,
      (snap) => {
        if (snap.exists()) {
          setSessionExpiredNotice('تم إلغاء هذا الحساب من قبل مدير النظام. تم إنهاء الجلسة.');
          persistSession(null);
        }
      },
      () => {}
    );

    const unsub = onSnapshot(
      userRef,
      (snap) => {
        if (!snap.exists()) {
          if (!snap.metadata.fromCache) {
            persistSession(null);
          }
          return;
        }
        const d = snap.data() || {};
        if (d.active === false || isBlockedAccountSyncStatus(d.syncStatus)) {
          setSessionExpiredNotice('تم تجميد الحساب أو تعليق صلاحياته من قبل الإدارة.');
          persistSession(null);
          return;
        }
        const currentAcc = linkedAccountRef.current;
        if (!currentAcc || currentAcc.userCode !== linkedAccount.userCode) return;

        const refreshed: UserAccount = {
          ...currentAcc,
          fullName: d.fullName || currentAcc.fullName,
          username: d.username || currentAcc.username,
          phoneOrEmail: d.phoneOrEmail ?? currentAcc.phoneOrEmail,
          role: d.role || currentAcc.role,
          branch: d.branch || currentAcc.branch,
          permissions: d.permissions ?? currentAcc.permissions,
          syncStatus: d.syncStatus || 'APPROVED_BY_MANAGER',
          active: d.active !== false
        };
        refreshed.roleType = resolveUserRoleType(refreshed);
        if (
          refreshed.permissions !== currentAcc.permissions ||
          refreshed.role !== currentAcc.role ||
          refreshed.branch !== currentAcc.branch ||
          refreshed.fullName !== currentAcc.fullName ||
          refreshed.username !== currentAcc.username
        ) {
          persistSession(refreshed, loginMethodRef.current);
        }
      },
      () => {}
    );

    return () => {
      unsub();
      unsubDeleted();
    };
  }, [linkedAccount?.userCode, currentUser?.uid, persistSession]);

  // Idle session auto-lock (30 minutes of inactivity) for Web & Desktop portals
  useEffect(() => {
    if (!linkedAccount || typeof window === 'undefined') return;
    const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const resetTimer = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        explicitSignOutRef.current = true;
        setSessionExpiredNotice('تم إغلاق الجلسة تلقائياً لعدم النشاط لمدة 30 دقيقة لحماية بيانات الشركة.');
        persistSession(null);
        void fbSignOut(auth).catch(() => {});
      }, IDLE_TIMEOUT_MS);
    };
    const events: Array<keyof WindowEventMap> = ['mousedown', 'keydown', 'touchstart', 'scroll'];
    events.forEach((evt) => window.addEventListener(evt, resetTimer, { passive: true }));
    resetTimer();
    return () => {
      if (timer) clearTimeout(timer);
      events.forEach((evt) => window.removeEventListener(evt, resetTimer));
    };
  }, [linkedAccount?.userCode, persistSession]);

  const userRoleType: UserRoleType = resolveUserRoleType(linkedAccount);
  const isSuperAdmin = userRoleType === 'SUPER_ADMIN';
  const isManager = userRoleType === 'MANAGER';
  const isEmployee = userRoleType === 'EMPLOYEE';

  const canAccessModule = (moduleName: string): boolean => {
    return checkModuleAccess(linkedAccount, moduleName);
  };

  const canPerformAction = (actionToken: string): boolean => {
    return checkActionPermission(linkedAccount, actionToken);
  };

  /**
   * Direct username/PIN login is disabled under the unified Google account policy.
   */
  const loginWithUsernamePin = async (userVal: string, pinVal: string) => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setIsAuthenticating(true);
    try {
      const normalizeDigits = (val: string) =>
        (val || '')
          .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
          .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0))
          .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
          .trim();
      const cleanUser = normalizeDigits(userVal).slice(0, 64);
      const cleanPin = normalizeDigits(pinVal).slice(0, 128);
      if (!cleanUser || !cleanPin) {
        throw new Error('يرجى إدخال اسم المستخدم والرمز السري / كلمة المرور.');
      }

      const lockStatus = LoginRateLimiter.checkLockStatus(cleanUser);
      if (lockStatus.locked) {
        await ErpDataService.logAudit(
          cleanUser,
          'WEB_LOGIN_LOCKED_OUT',
          `حظر مؤقت لمحاولة تسجيل دخول متكررة (${formatLockDurationAr(lockStatus.remainingSeconds)})`
        );
        throw new Error(
          `تم تعليق محاولات الدخول مؤقتاً بسبب تكرار الخطأ. يرجى المحاولة بعد ${formatLockDurationAr(lockStatus.remainingSeconds)}.`
        );
      }

      assertTrustedAuthDomain();
      await ErpDataService.logAudit(
        cleanUser,
        'WEB_LOGIN_PASSWORD_DISABLED',
        'تم رفض محاولة تسجيل الدخول بكلمة مرور مباشرة وفق سياسة المصادقة الموحدة (حساب Google المعتمد فقط)'
      ).catch(() => {});
      throw new Error(
        'تم إيقاف تسجيل الدخول المباشر بكلمة المرور وفق سياسة الأمان الموحدة للشركة. يرجى استخدام حساب Google الفردي المعتمد من الإدارة.'
      );
    } finally {
      isSubmittingRef.current = false;
      setIsAuthenticating(false);
    }
  };

  /**
   * Direct email/password login is disabled under the unified Google account policy.
   */
  const loginWithEmail = async (emailVal: string, passVal: string) => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setIsAuthenticating(true);
    try {
      const cleanEmail = (emailVal || '').replace(/[\u0000-\u001F\u007F]/g, '').trim().toLowerCase().slice(0, 120);
      const cleanPass = (passVal || '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 128);
      if (!cleanEmail || !cleanPass) {
        throw new Error('يرجى إدخال البريد الإلكتروني وكلمة المرور.');
      }

      const lockStatus = LoginRateLimiter.checkLockStatus(cleanEmail);
      if (lockStatus.locked) {
        await ErpDataService.logAudit(
          cleanEmail,
          'WEB_LOGIN_LOCKED_OUT',
          `حظر مؤقت لتكرار محاولات البريد الخاطئة (${formatLockDurationAr(lockStatus.remainingSeconds)})`
        );
        throw new Error(
          `تم تعليق تسجيل الدخول مؤقتاً بسبب تكرار المحاولات الخاطئة. يرجى المحاولة بعد ${formatLockDurationAr(lockStatus.remainingSeconds)}.`
        );
      }

      assertTrustedAuthDomain();
      await ErpDataService.logAudit(
        cleanEmail,
        'WEB_LOGIN_PASSWORD_DISABLED',
        'تم رفض محاولة تسجيل الدخول بالبريد وكلمة المرور وفق سياسة المصادقة الموحدة (حساب Google المعتمد فقط)'
      ).catch(() => {});
      throw new Error(
        'تم إيقاف تسجيل الدخول المباشر بالبريد وكلمة المرور وفق سياسة الأمان الموحدة للشركة. يرجى استخدام حساب Google الفردي المعتمد من الإدارة.'
      );
    } finally {
      isSubmittingRef.current = false;
      setIsAuthenticating(false);
    }
  };

  /**
   * Safe account switching for shared workstations / managers switching roles
   * without bouncing back to the previous account on reload or auth callbacks.
   */
  const switchAccount = async (identifier: string, secret: string): Promise<UserAccount> => {
    if (isSubmittingRef.current) {
      throw new Error('جاري تنفيذ عملية مصادقة حالياً، يرجى الانتظار.');
    }
    isSubmittingRef.current = true;
    setIsAuthenticating(true);
    try {
      const cleanId = (identifier || '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 120);
      const cleanSecret = (secret || '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 128);
      if (!cleanId || !cleanSecret) {
        throw new Error('يرجى إدخال اسم المستخدم أو الكود والرمز السري للتبديل.');
      }

      const lockStatus = LoginRateLimiter.checkLockStatus(cleanId);
      if (lockStatus.locked) {
        throw new Error(
          `تم تعليق محاولات الدخول مؤقتاً لهذا الحساب لمدة ${formatLockDurationAr(lockStatus.remainingSeconds)}.`
        );
      }

      assertTrustedAuthDomain();
      const previousActor = linkedAccountRef.current?.username || 'UNKNOWN';
      const normalizedTarget = cleanId.toLowerCase();

      let targetAccount: UserAccount | null = null;
      if (auth.currentUser && !auth.currentUser.isAnonymous) {
        try {
          const allAccounts = await AccountService.getAllEmployees().catch(() => [] as UserAccount[]);
          const matched = allAccounts.find((acc) => {
            const u = (acc.username || '').trim().toLowerCase();
            const c = (acc.userCode || '').trim().toLowerCase();
            const e = (acc.phoneOrEmail || '').trim().toLowerCase();
            return u === normalizedTarget || c === normalizedTarget || e === normalizedTarget;
          });
          if (matched && matched.pinOrPassword) {
            const validSecret = await verifyPassword(cleanSecret, matched.pinOrPassword);
            if (validSecret) {
              validateAccountAccessState(matched);
              targetAccount = matched;
            }
          }
        } catch (verifyErr: any) {
          if (verifyErr?.message && !String(verifyErr.message).includes('permission')) {
            throw verifyErr;
          }
        }
      }

      if (!targetAccount) {
        const rl = LoginRateLimiter.recordFailure(cleanId);
        throw new Error(
          rl.locked
            ? `تم قفل المحاولات مؤقتاً لمدة ${formatLockDurationAr(rl.remainingSeconds)}.`
            : `تعذر التحقق من بيانات الحساب المستهدف؛ لتبديل الهوية بالكامل يرجى تسجيل الخروج والدخول بحساب Google الفردي المعتمد (متبقي ${rl.attemptsRemaining} محاولات).`
        );
      }

      LoginRateLimiter.recordSuccess(cleanId);
      persistSession(targetAccount, 'ACCOUNT_SWITCH');
      await ErpDataService.logAudit(
        targetAccount.username,
        'WEB_ACCOUNT_SWITCH',
        `تبديل معزول للجلسة من (${previousActor}) إلى (${targetAccount.username} - ${targetAccount.role})`
      );
      return sanitizeAccountForSession(targetAccount);
    } finally {
      isSubmittingRef.current = false;
      setIsAuthenticating(false);
    }
  };

  /**
   * Official unified Google Sign-In flow (individual admin-approved verified Google account).
   */
  const loginWithGoogle = async (): Promise<'APPROVED' | 'PENDING' | 'BLOCKED' | 'UNVERIFIED' | 'REDIRECT'> => {
    if (isSubmittingRef.current) return 'PENDING';
    isSubmittingRef.current = true;
    setIsAuthenticating(true);
    setAuthRedirectError(null);
    setPendingApprovalNotice(null);
    try {
      assertTrustedAuthDomain();
      googleAuthProvider.setCustomParameters({ prompt: 'select_account' });
      let res;
      try {
        res = await signInWithPopup(auth, googleAuthProvider);
      } catch (popupErr: any) {
        const code = String(popupErr?.code || '');
        if (code === 'auth/popup-blocked') {
          await signInWithRedirect(auth, googleAuthProvider);
          return 'REDIRECT';
        }
        const translated = translateWebAuthError(popupErr);
        throw new Error(translated.ar);
      }

      return await completeVerifiedGoogleUser(res.user, 'POPUP');
    } finally {
      isSubmittingRef.current = false;
      setIsAuthenticating(false);
    }
  };

  /**
   * Allows a pending employee to re-verify their Google approval status in one click.
   */
  const recheckGoogleApproval = async (): Promise<'APPROVED' | 'PENDING' | 'BLOCKED' | 'UNVERIFIED'> => {
    if (auth.currentUser && !auth.currentUser.isAnonymous) {
      if (isSubmittingRef.current) return 'PENDING';
      isSubmittingRef.current = true;
      setIsAuthenticating(true);
      try {
        return await completeVerifiedGoogleUser(auth.currentUser, 'RECHECK');
      } finally {
        isSubmittingRef.current = false;
        setIsAuthenticating(false);
      }
    }
    const res = await loginWithGoogle();
    return res === 'REDIRECT' ? 'PENDING' : res;
  };

  const requestPasswordReset = async (emailVal: string) => {
    assertTrustedAuthDomain();
    const cleanInput = (emailVal || '').trim().toLowerCase();
    if (!cleanInput) throw new Error('يرجى إدخال البريد الإلكتروني أو اسم المستخدم أولاً.');
    const candidates = cleanInput.includes('@')
      ? [cleanInput]
      : buildUsernameAuthEmailCandidates(cleanInput);
    if (candidates.length === 0) {
      throw new Error('تعذر تحديد بريد إلكتروني مرتبط بهذا الحساب. يرجى مراجعة مدير النظام.');
    }
    let lastErr: any = null;
    for (const targetEmail of candidates) {
      try {
        await sendPasswordResetEmail(auth, targetEmail);
        return;
      } catch (err: any) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('تعذر إرسال رابط استعادة كلمة المرور.');
  };

  const signOut = async () => {
    explicitSignOutRef.current = true;
    const prevUser = linkedAccountRef.current?.username;
    if (prevUser) {
      await ErpDataService.logAudit(prevUser, 'WEB_LOGOUT', `تسجيل خروج من الجهاز ${currentDeviceId}`).catch(() => {});
    }
    setPendingApprovalNotice(null);
    setAuthRedirectError(null);
    setDeviceSessions(deactivateDeviceSession(currentDeviceId));
    persistSession(null);
    await fbSignOut(auth).catch(() => {});
  };

  const revokeDeviceSession = async (deviceId: string) => {
    setDeviceSessions(deactivateDeviceSession(deviceId));
    if (deviceId === currentDeviceId) {
      await signOut();
    }
  };

  const updateCurrentUserProfile = async (data: Partial<UserAccount>) => {
    if (!linkedAccount) return;
    // SECURITY: Strict 8-key self-update whitelist matching firestore.rules (blocks role/permissions escalation)
    const updated: UserAccount = {
      ...linkedAccount,
      fullName: typeof data.fullName === 'string' && data.fullName.trim() ? data.fullName.trim().slice(0, 120) : linkedAccount.fullName,
      phoneOrEmail: typeof data.phoneOrEmail === 'string' ? data.phoneOrEmail.trim().slice(0, 120) : linkedAccount.phoneOrEmail,
      lastLoginAt: data.lastLoginAt ?? linkedAccount.lastLoginAt
    };
    updated.roleType = resolveUserRoleType(updated);
    persistSession(updated, loginMethodRef.current);
    await AccountService.updateOwnProfile(updated, {
      fullName: updated.fullName,
      phoneOrEmail: updated.phoneOrEmail,
      lastLoginAt: typeof updated.lastLoginAt === 'number' ? updated.lastLoginAt : undefined
    });
  };

  return (
    <AuthContext.Provider
      value={{
        currentUser,
        linkedAccount,
        userProfile: linkedAccount,
        userRoleType,
        isLoading,
        isAuthenticating,
        isSuperAdmin,
        isManager,
        isEmployee,
        currentDeviceId,
        deviceSessions,
        sessionExpiredNotice,
        pendingApprovalNotice,
        authRedirectError,
        clearSessionExpiredNotice,
        clearPendingApprovalNotice,
        clearAuthRedirectError,
        canAccessModule,
        canPerformAction,
        loginWithEmail,
        loginWithUsernamePin,
        loginWithGoogle,
        recheckGoogleApproval,
        switchAccount,
        revokeDeviceSession,
        requestPasswordReset,
        signOut,
        updateCurrentUserProfile
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
