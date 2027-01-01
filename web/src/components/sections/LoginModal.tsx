import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle,
  ShieldCheck,
  ShieldAlert,
  Copy,
  Download,
  Smartphone,
  ExternalLink,
  Loader2,
  RefreshCw,
  Clock,
  Ban,
  MailCheck,
  Info
} from 'lucide-react';
import { Modal } from '../ui/Modal';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { APP_VERSION_CONTRACT } from '../../config/appVersionContract';
import { useLatestRelease } from '../../hooks/useLatestRelease';
import { AppRoute } from '../../utils/routing';
import { evaluateAuthDomain } from '../../utils/authDomainGuard';

interface LoginModalProps {
  isOpen: boolean;
  onClose: () => void;
  onLoginSuccess?: () => void;
  onNavigateRoute?: (route: AppRoute) => void;
}

export const LoginModal: React.FC<LoginModalProps> = ({
  isOpen,
  onClose,
  onLoginSuccess,
  onNavigateRoute
}) => {
  const { language } = useLanguage();
  const {
    loginWithGoogle,
    recheckGoogleApproval,
    sessionExpiredNotice,
    pendingApprovalNotice,
    authRedirectError,
    clearSessionExpiredNotice,
    clearPendingApprovalNotice,
    clearAuthRedirectError,
    isAuthenticating
  } = useAuth();
  const { latestRelease } = useLatestRelease();

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [domainCopied, setDomainCopied] = useState(false);
  const domainCheck = evaluateAuthDomain();

  const displayedError = errorMsg || authRedirectError;

  const handleCopyHost = async () => {
    try {
      if (navigator.clipboard && domainCheck.hostname) {
        await navigator.clipboard.writeText(domainCheck.hostname);
        setDomainCopied(true);
        setTimeout(() => setDomainCopied(false), 2500);
      }
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleClose = () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    clearAuthRedirectError();
    onClose();
  };

  const handleGoogleLogin = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    clearAuthRedirectError();
    if (!domainCheck.canStartFirebaseAuth) {
      setErrorMsg(language === 'ar' ? domainCheck.reasonAr : domainCheck.reasonEn);
      return;
    }
    try {
      const outcome = await loginWithGoogle();
      if (outcome === 'APPROVED') {
        setSuccessMsg(
          language === 'ar'
            ? 'تم التحقق بنجاح! جاري تحويلك للبوابة...'
            : 'Verified successfully! Redirecting...'
        );
        setTimeout(() => {
          handleClose();
          if (onLoginSuccess) onLoginSuccess();
        }, 450);
      }
    } catch (err: any) {
      setErrorMsg(
        err.message ||
          (language === 'ar'
            ? 'تعذر إتمام الدخول بحساب Google.'
            : 'Google sign-in error.')
      );
    }
  };

  const handleRecheckApproval = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    clearAuthRedirectError();
    if (!domainCheck.canStartFirebaseAuth) {
      setErrorMsg(language === 'ar' ? domainCheck.reasonAr : domainCheck.reasonEn);
      return;
    }
    try {
      const outcome = await recheckGoogleApproval();
      if (outcome === 'APPROVED') {
        setSuccessMsg(
          language === 'ar'
            ? 'تم اعتماد حسابك! جاري تحويلك للبوابة...'
            : 'Account approved! Redirecting...'
        );
        setTimeout(() => {
          handleClose();
          if (onLoginSuccess) onLoginSuccess();
        }, 450);
      }
    } catch (err: any) {
      setErrorMsg(
        err.message ||
          (language === 'ar'
            ? 'تعذر إعادة التحقق من حالة الحساب.'
            : 'Unable to re-check approval status.')
      );
    }
  };

  const statusTone =
    pendingApprovalNotice?.status === 'BLOCKED'
      ? {
          wrap: 'bg-red-500/10 border-red-500/35 text-red-600 dark:text-red-300',
          icon: <Ban className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />,
          title: language === 'ar' ? 'حساب موقوف أو غير مفعل' : 'Account Suspended'
        }
      : pendingApprovalNotice?.status === 'UNVERIFIED'
      ? {
          wrap: 'bg-amber-500/12 border-amber-500/40 text-amber-800 dark:text-amber-300',
          icon: <MailCheck className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />,
          title: language === 'ar' ? 'مطلوب توثيق البريد' : 'Email Verification Needed'
        }
      : {
          wrap: 'bg-amber-500/12 border-amber-500/40 text-amber-900 dark:text-amber-200',
          icon: <Clock className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />,
          title: language === 'ar' ? 'طلبك قيد المراجعة' : 'Pending Approval'
        };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={language === 'ar' ? 'بوابة دخول موظفي PMP PAINTS' : 'PMP PAINTS Employee Portal'}
      maxWidth="max-w-md"
    >
      <div className="space-y-5">
        {/* Domain Verification Banner */}
        <div
          className={`p-3 rounded-xl border flex items-start gap-3 ${
            domainCheck.canStartFirebaseAuth
              ? 'bg-emerald-500/10 border-emerald-500/30'
              : 'bg-red-500/10 border-red-500/35'
          }`}
        >
          {domainCheck.canStartFirebaseAuth ? (
            <ShieldCheck className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
          ) : (
            <ShieldAlert className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
          )}
          <div className="text-xs">
            <span className="font-bold text-theme-primary block">
              {domainCheck.canStartFirebaseAuth
                ? language === 'ar'
                  ? `نطاق رسمي موثوق: ${domainCheck.hostname}`
                  : `Verified Domain: ${domainCheck.hostname}`
                : language === 'ar'
                ? `نطاق غير موثوق (${domainCheck.hostname || 'غير معروف'})`
                : `Untrusted Domain (${domainCheck.hostname || 'unknown'})`}
            </span>
            <span className="text-theme-secondary">
              {domainCheck.canStartFirebaseAuth
                ? language === 'ar'
                  ? 'اتصال سحابي مشفر ومرتبط مباشرة بنظام الصلاحيات وحسابات الفروع.'
                  : 'Encrypted connection synced directly with branch roles and permissions.'
                : language === 'ar'
                ? domainCheck.reasonAr
                : domainCheck.reasonEn}
            </span>
          </div>
        </div>

        {sessionExpiredNotice && (
          <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/35 flex items-start justify-between gap-2 text-xs text-amber-800 dark:text-amber-300">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{sessionExpiredNotice}</span>
            </div>
            <button
              type="button"
              onClick={clearSessionExpiredNotice}
              className="text-[10px] font-bold underline shrink-0"
            >
              {language === 'ar' ? 'إغلاق' : 'Dismiss'}
            </button>
          </div>
        )}

        {pendingApprovalNotice && (
          <div
            data-testid="modal-pending-approval-banner"
            className={`p-3 rounded-xl border space-y-2.5 text-xs leading-relaxed ${statusTone.wrap}`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2 min-w-0">
                {statusTone.icon}
                <div className="space-y-0.5 min-w-0">
                  <div className="font-extrabold">{statusTone.title}</div>
                  {pendingApprovalNotice.email && (
                    <div className="font-mono text-[10px] opacity-90 truncate" dir="ltr">
                      {pendingApprovalNotice.email}
                    </div>
                  )}
                  <p>
                    {language === 'ar'
                      ? pendingApprovalNotice.messageAr
                      : pendingApprovalNotice.messageEn}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={clearPendingApprovalNotice}
                className="text-[10px] font-bold underline shrink-0"
              >
                {language === 'ar' ? 'إغلاق' : 'Close'}
              </button>
            </div>
            <button
              type="button"
              onClick={handleRecheckApproval}
              disabled={isAuthenticating || !domainCheck.canStartFirebaseAuth}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs transition-colors disabled:opacity-50 min-h-[42px]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isAuthenticating ? 'animate-spin' : ''}`} />
              <span>{language === 'ar' ? 'إعادة التحقق الآن' : 'Check Approval Again'}</span>
            </button>
          </div>
        )}

        {displayedError && (
          <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 space-y-2 text-xs text-red-600 dark:text-red-400">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{displayedError}</span>
            </div>
            {displayedError.includes('Authorized Domains') && (
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={domainCheck.firebaseSettingsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/35 text-[11px] font-bold transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>
                    {language === 'ar'
                      ? 'فتح إعدادات Authorized Domains'
                      : 'Open Firebase Authorized Domains'}
                  </span>
                </a>
                {domainCheck.hostname && (
                  <button
                    type="button"
                    onClick={handleCopyHost}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-theme-base border border-theme text-[11px] font-bold text-theme-primary"
                  >
                    <Copy className="w-3 h-3" />
                    <span>{domainCopied ? (language === 'ar' ? 'تم النسخ' : 'Copied') : domainCheck.hostname}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {successMsg && (
          <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300 font-semibold">
            <CheckCircle className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {/* Primary One-Tap Google Sign-In */}
        <div className="space-y-3">
          <button
            type="button"
            onClick={handleGoogleLogin}
            disabled={isAuthenticating || !domainCheck.canStartFirebaseAuth}
            data-testid="modal-google-primary-btn"
            className="w-full py-3.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white font-extrabold text-sm shadow-lg shadow-red-600/25 transition-all flex items-center justify-center gap-3 disabled:opacity-50 min-h-[52px]"
          >
            {isAuthenticating ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                <span>
                  {language === 'ar' ? 'جاري التحقق من اعتماد حسابك...' : 'Verifying your account...'}
                </span>
              </>
            ) : (
              <>
                <span className="w-7 h-7 rounded-lg bg-white flex items-center justify-center shrink-0">
                  <img
                    src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg"
                    alt="Google"
                    className="w-4 h-4"
                  />
                </span>
                <span>
                  {language === 'ar'
                    ? 'تسجيل الدخول بحساب Google المعتمد'
                    : 'Sign in with Approved Google Account'}
                </span>
              </>
            )}
          </button>

          <div className="p-3 rounded-xl bg-theme-surface border border-theme flex items-start gap-2 text-[11px] text-theme-secondary leading-relaxed">
            <Info className="w-4 h-4 text-pmp-cyan shrink-0 mt-0.5" />
            <span>
              {language === 'ar'
                ? 'تم توحيد تسجيل الدخول عبر حساب Google الفردي لكل موظف لحماية الحسابات ومنع مشاركة كلمات المرور.'
                : 'Sign-in uses each employee’s individual verified Google account for stronger security.'}
            </span>
          </div>
        </div>

        {/* Official App Download CTAs */}
        <div className="pt-3 border-t border-theme space-y-2.5">
          <a
            href={latestRelease?.downloadUrl || APP_VERSION_CONTRACT.GITHUB_LATEST_APK_URL}
            download={latestRelease?.assetFileName || APP_VERSION_CONTRACT.RELEASE_ASSET_NAME}
            className="w-full flex items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl bg-emerald-600/12 hover:bg-emerald-600/20 border border-emerald-600/40 transition-all"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Download className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
              <div className="text-start min-w-0">
                <span className="text-xs font-extrabold text-theme-primary block truncate">
                  {language === 'ar' ? 'تنزيل تطبيق الأندرويد مباشرة' : 'Direct Download Android App'}
                </span>
                <span className="text-[10px] text-emerald-800 dark:text-emerald-300 font-bold block truncate">
                  {latestRelease
                    ? `${latestRelease.versionName} • ${latestRelease.fileSizeMb} MB`
                    : language === 'ar' ? 'تحميل مباشر' : 'Direct Download'}
                </span>
              </div>
            </div>
            <Smartphone className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
          </a>

          <a
            href={APP_VERSION_CONTRACT.GITHUB_LATEST_WINDOWS_URL}
            download={APP_VERSION_CONTRACT.WINDOWS_INSTALLER_FILENAME}
            className="w-full flex items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl bg-sky-600/12 hover:bg-sky-600/20 border border-sky-600/40 transition-all"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Download className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
              <div className="text-start min-w-0">
                <span className="text-xs font-extrabold text-theme-primary block truncate">
                  {language === 'ar' ? 'تنزيل برنامج الكمبيوتر (Windows x64)' : 'Download Windows Desktop (.exe)'}
                </span>
                <span className="text-[10px] text-sky-800 dark:text-sky-300 font-bold block truncate">
                  {`v${APP_VERSION_CONTRACT.WINDOWS_VERSION_NAME} • Windows Setup .exe`}
                </span>
              </div>
            </div>
          </a>

          {onNavigateRoute && (
            <button
              type="button"
              onClick={() => {
                handleClose();
                onNavigateRoute('/download');
              }}
              className="w-full text-[11px] font-bold text-pmp-cyan hover:underline text-center py-1"
            >
              {language === 'ar' ? 'الانتقال لصفحة التحميل المباشر (الأندرويد والكمبيوتر)' : 'Open Official App Download Page'}
            </button>
          )}
        </div>

        <p className="text-[11px] text-center text-theme-muted leading-relaxed">
          {language === 'ar'
            ? 'بوابة الدخول مخصصة لموظفي ومسؤولي شركة PMP Paints فقط. يتم رصد كافة محاولات الدخول وحفظها في سجل المراقبة.'
            : 'Authorized personnel only. All access attempts are recorded in the central immutable audit log.'}
        </p>
      </div>
    </Modal>
  );
};
