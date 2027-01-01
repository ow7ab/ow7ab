import React, { useState } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  Sun,
  Moon,
  AlertCircle,
  CheckCircle,
  ExternalLink,
  Copy,
  Download,
  Smartphone,
  Home,
  Loader2,
  RefreshCw,
  Clock,
  Ban,
  MailCheck,
  ChevronDown,
  ChevronUp,
  Info
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useTheme } from '../context/ThemeContext';
import { APP_VERSION_CONTRACT, resolveAssetUrl } from '../config/appVersionContract';
import { useLatestRelease } from '../hooks/useLatestRelease';
import { AppRoute } from '../utils/routing';
import { evaluateAuthDomain } from '../utils/authDomainGuard';

interface LoginPageProps {
  onLoginSuccess: () => void;
  onGoToPublicWebsite: () => void;
  onNavigateRoute?: (route: AppRoute) => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({
  onLoginSuccess,
  onGoToPublicWebsite,
  onNavigateRoute
}) => {
  const { language, toggleLanguage } = useLanguage();
  const { theme, toggleTheme } = useTheme();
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
  const { latestRelease, isLoading: isReleaseLoading } = useLatestRelease();

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [showPolicyDetails, setShowPolicyDetails] = useState(false);
  const [domainCopied, setDomainCopied] = useState(false);
  const domainCheck = evaluateAuthDomain();

  const displayedError = errorMsg || authRedirectError;

  const handleCopyCurrentHost = async () => {
    try {
      if (navigator.clipboard && domainCheck.hostname) {
        await navigator.clipboard.writeText(domainCheck.hostname);
        setDomainCopied(true);
        setTimeout(() => setDomainCopied(false), 2500);
      }
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const goTo = (route: AppRoute) => {
    if (onNavigateRoute) {
      onNavigateRoute(route);
    } else if (route === '/') {
      onGoToPublicWebsite();
    }
  };

  const handleGoogleSubmit = async () => {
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
            ? 'تم التحقق من حسابك المعتمد! جاري الدخول للمنظومة...'
            : 'Approved account verified! Entering ERP...'
        );
        setTimeout(() => {
          onLoginSuccess();
        }, 300);
      }
    } catch (err: any) {
      setErrorMsg(
        err.message ||
          (language === 'ar'
            ? 'تعذر إتمام تسجيل الدخول عبر Google.'
            : 'Unable to complete Google sign-in.')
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
            ? 'تم اعتماد حسابك! جاري تحويلك إلى بوابة الفروع...'
            : 'Your account is approved! Redirecting to the portal...'
        );
        setTimeout(() => {
          onLoginSuccess();
        }, 300);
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

  const versionMetaLabel = isReleaseLoading
    ? language === 'ar'
      ? 'جاري تجهيز التحميل المباشر...'
      : 'Preparing direct download...'
    : latestRelease
    ? `${latestRelease.versionName}${
        latestRelease.fileSizeMb > 0 ? ` • ${latestRelease.fileSizeMb} MB` : ''
      } • ${language === 'ar' ? 'تحميل مباشر' : 'Direct Download'}`
    : language === 'ar'
    ? 'تحميل مباشر لتطبيق الأندرويد'
    : 'Direct Android APK Download';

  const statusTone =
    pendingApprovalNotice?.status === 'BLOCKED'
      ? {
          wrap: 'bg-red-500/10 border-red-500/35 text-red-600 dark:text-red-300',
          icon: <Ban className="w-5 h-5 shrink-0 mt-0.5 text-red-500" />,
          title:
            language === 'ar'
              ? 'حساب موقوف أو غير مفعل'
              : 'Account Suspended or Inactive'
        }
      : pendingApprovalNotice?.status === 'UNVERIFIED'
      ? {
          wrap: 'bg-amber-500/12 border-amber-500/40 text-amber-800 dark:text-amber-300',
          icon: <MailCheck className="w-5 h-5 shrink-0 mt-0.5 text-amber-500" />,
          title:
            language === 'ar'
              ? 'مطلوب توثيق البريد الإلكتروني'
              : 'Email Verification Required'
        }
      : {
          wrap: 'bg-amber-500/12 border-amber-500/40 text-amber-900 dark:text-amber-200',
          icon: <Clock className="w-5 h-5 shrink-0 mt-0.5 text-amber-500" />,
          title:
            language === 'ar'
              ? 'طلبك قيد المراجعة والاعتماد'
              : 'Account Pending Admin Approval'
        };

  return (
    <div className="min-h-screen bg-theme-base text-theme-primary flex flex-col justify-between p-4 sm:p-6 selection:bg-pmp-primary selection:text-white">
      {/* Top Header Toolbar */}
      <header className="max-w-6xl w-full mx-auto flex items-center justify-between py-2 gap-3">
        <button
          type="button"
          onClick={() => goTo('/')}
          className="flex items-center gap-3 min-w-0 text-start hover:opacity-90 transition-opacity"
        >
          <div className="w-10 h-10 rounded-xl bg-white border border-red-500/40 p-1 flex items-center justify-center shadow-lg shadow-red-600/20 shrink-0">
            <img
              src={resolveAssetUrl('assets/ic_pmp_emblem.png')}
              alt="PMP Paints"
              className="w-full h-full object-contain"
            />
          </div>
          <div className="min-w-0">
            <span className="font-black text-sm tracking-tight block truncate">PMP PAINTS ERP</span>
            <span className="text-[10px] text-pmp-primary font-bold block truncate">
              {language === 'ar' ? 'المنظومة السحابية الموحدة (أندرويد + ويب)' : 'Unified Enterprise Cloud ERP'}
            </span>
          </div>
        </button>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => goTo('/')}
            className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-theme-surface border border-theme text-xs font-bold text-theme-secondary hover:text-theme-primary transition-all min-h-[40px]"
          >
            <Home className="w-3.5 h-3.5" />
            <span>{language === 'ar' ? 'الموقع الرئيسي' : 'Main Site'}</span>
          </button>

          <button
            type="button"
            onClick={toggleLanguage}
            className="px-3 py-1.5 rounded-lg bg-theme-surface border border-theme text-xs font-bold text-theme-secondary hover:text-theme-primary transition-all min-h-[40px]"
          >
            {language === 'ar' ? 'English' : 'عربي'}
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            className="p-2 rounded-lg bg-theme-surface border border-theme text-theme-secondary hover:text-theme-primary transition-all min-h-[40px] min-w-[40px] flex items-center justify-center"
            title={language === 'ar' ? 'تبديل المظهر' : 'Toggle Theme'}
          >
            {theme === 'true-black' ? <Sun className="w-4 h-4 text-pmp-warning" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Main Login Card + App Downloads */}
      <main className="max-w-md w-full mx-auto my-auto py-6 sm:py-8 space-y-4">
        <div className="bg-theme-surface/95 border border-theme rounded-2xl p-6 sm:p-8 shadow-2xl backdrop-blur-xl space-y-5">
          {/* Emblem & Title */}
          <div className="text-center space-y-2">
            <div className="w-16 h-16 rounded-2xl bg-white border border-red-500/30 p-2 mx-auto flex items-center justify-center shadow-lg shadow-red-600/15">
              <img
                src={resolveAssetUrl('assets/ic_pmp_emblem.png')}
                alt="PMP Paints"
                className="w-full h-full object-contain"
              />
            </div>
            <h1 className="text-xl font-black text-theme-primary">
              {language === 'ar'
                ? 'بوابة دخول منسوبي PMP PAINTS'
                : 'Employee Access Portal'}
            </h1>
            <p className="text-xs text-theme-secondary leading-relaxed">
              {language === 'ar'
                ? 'ادخل مباشرة باستخدام حساب Google الفردي المعتمد من الإدارة — بدون الحاجة لأي حساب مالك أو كلمات مرور إضافية.'
                : 'Sign in directly with your individual admin-approved Google account — no owner account or extra password required.'}
            </p>
          </div>

          {/* Pre-Flight Trusted Domain Verification Strip */}
          <div
            data-testid="login-domain-trust-strip"
            className={`p-2.5 rounded-xl border flex items-start gap-2.5 text-[11px] leading-relaxed ${
              domainCheck.canStartFirebaseAuth
                ? 'bg-emerald-500/10 border-emerald-500/30 text-theme-secondary'
                : 'bg-red-500/10 border-red-500/35 text-red-500'
            }`}
          >
            {domainCheck.canStartFirebaseAuth ? (
              <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
            ) : (
              <ShieldAlert className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <div className="font-bold text-theme-primary">
                {domainCheck.canStartFirebaseAuth
                  ? language === 'ar'
                    ? `نطاق رسمي موثوق: ${domainCheck.hostname}`
                    : `Verified trusted domain: ${domainCheck.hostname}`
                  : language === 'ar'
                  ? `نطاق غير موثوق — تم إيقاف المصادقة (${domainCheck.hostname || 'غير معروف'})`
                  : `Untrusted origin — Auth blocked (${domainCheck.hostname || 'unknown'})`}
              </div>
              {!domainCheck.canStartFirebaseAuth && (
                <p className="text-[11px] text-red-500">
                  {language === 'ar' ? domainCheck.reasonAr : domainCheck.reasonEn}
                </p>
              )}
            </div>
          </div>

          {/* Session Expiry Notice */}
          {sessionExpiredNotice && (
            <div
              data-testid="login-session-expired-banner"
              className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 flex items-start justify-between gap-2 text-xs text-amber-800 dark:text-amber-300 leading-relaxed"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{sessionExpiredNotice}</span>
              </div>
              <button
                type="button"
                onClick={clearSessionExpiredNotice}
                className="text-[11px] font-bold underline shrink-0 min-h-[28px]"
              >
                {language === 'ar' ? 'إغلاق' : 'Dismiss'}
              </button>
            </div>
          )}

          {/* Structured Pending / Blocked / Unverified Approval Notice */}
          {pendingApprovalNotice && (
            <div
              data-testid="login-pending-approval-banner"
              className={`p-3.5 rounded-xl border space-y-3 text-xs leading-relaxed ${statusTone.wrap}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5 min-w-0">
                  {statusTone.icon}
                  <div className="space-y-1 min-w-0">
                    <div className="font-extrabold text-sm">{statusTone.title}</div>
                    {pendingApprovalNotice.email && (
                      <div className="font-mono text-[11px] opacity-90 truncate" dir="ltr">
                        {pendingApprovalNotice.email}
                      </div>
                    )}
                    <p className="opacity-95">
                      {language === 'ar'
                        ? pendingApprovalNotice.messageAr
                        : pendingApprovalNotice.messageEn}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={clearPendingApprovalNotice}
                  className="text-[11px] font-bold underline shrink-0"
                >
                  {language === 'ar' ? 'إغلاق' : 'Close'}
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleRecheckApproval}
                  disabled={isAuthenticating || !domainCheck.canStartFirebaseAuth}
                  data-testid="login-recheck-approval-btn"
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs transition-colors disabled:opacity-50 min-h-[42px]"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isAuthenticating ? 'animate-spin' : ''}`} />
                  <span>
                    {language === 'ar' ? 'إعادة التحقق الآن' : 'Check Approval Again'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={handleGoogleSubmit}
                  disabled={isAuthenticating || !domainCheck.canStartFirebaseAuth}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-theme-base hover:bg-theme-surface border border-theme text-theme-primary font-bold text-xs transition-colors disabled:opacity-50 min-h-[42px]"
                >
                  <span>
                    {language === 'ar' ? 'حساب Google آخر' : 'Use Another Account'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Error Alert */}
          {displayedError && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 space-y-2.5 text-xs text-red-600 dark:text-red-400 leading-relaxed">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{displayedError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    clearAuthRedirectError();
                  }}
                  className="text-[10px] font-bold underline shrink-0"
                >
                  {language === 'ar' ? 'إغلاق' : 'Close'}
                </button>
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
                        ? 'فتح إعدادات Authorized Domains في Firebase'
                        : 'Open Firebase Authorized Domains'}
                    </span>
                  </a>
                  {domainCheck.hostname && (
                    <button
                      type="button"
                      onClick={handleCopyCurrentHost}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-theme-base hover:bg-theme-surface border border-theme text-[11px] font-bold text-theme-primary transition-colors"
                    >
                      <Copy className="w-3 h-3" />
                      <span>
                        {domainCopied
                          ? language === 'ar'
                            ? 'تم نسخ النطاق'
                            : 'Copied'
                          : language === 'ar'
                          ? `نسخ (${domainCheck.hostname})`
                          : `Copy (${domainCheck.hostname})`}
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Success Alert */}
          {successMsg && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300 font-semibold leading-relaxed">
              <CheckCircle className="w-4 h-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Primary One-Tap Google Sign-In CTA */}
          <div className="space-y-3">
            <button
              type="button"
              onClick={handleGoogleSubmit}
              disabled={isAuthenticating || !domainCheck.canStartFirebaseAuth}
              data-testid="login-google-primary-btn"
              className="w-full py-3.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.99] text-white font-extrabold text-sm shadow-lg shadow-red-600/30 transition-all flex items-center justify-center gap-3 disabled:opacity-50 min-h-[54px]"
            >
              {isAuthenticating ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                  <span>
                    {language === 'ar'
                      ? 'جاري التحقق من اعتماد حسابك...'
                      : 'Verifying your approved account...'}
                  </span>
                </>
              ) : (
                <>
                  <span className="w-7 h-7 rounded-lg bg-white flex items-center justify-center shrink-0 shadow-sm">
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

            {/* Concise 3-Step Employee Guide */}
            <div className="grid grid-cols-3 gap-2 text-center pt-1">
              {[
                {
                  step: '1',
                  ar: 'اختر بريدك المعتمد',
                  en: 'Pick email'
                },
                {
                  step: '2',
                  ar: 'تحقق تلقائي فوري',
                  en: 'Auto verify'
                },
                {
                  step: '3',
                  ar: 'دخول مباشر بصلاحياتك',
                  en: 'Instant access'
                }
              ].map((item) => (
                <div
                  key={item.step}
                  className="p-2 rounded-xl bg-theme-base/80 border border-theme space-y-1"
                >
                  <div className="w-5 h-5 rounded-full bg-pmp-primary/15 text-pmp-primary font-black text-[10px] mx-auto flex items-center justify-center">
                    {item.step}
                  </div>
                  <div className="text-[10px] font-bold text-theme-secondary leading-tight">
                    {language === 'ar' ? item.ar : item.en}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Collapsible Security & Account Policy Info */}
          <div className="rounded-xl bg-theme-base/70 border border-theme overflow-hidden">
            <button
              type="button"
              onClick={() => setShowPolicyDetails((v) => !v)}
              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-[11px] font-bold text-theme-secondary hover:text-theme-primary transition-colors min-h-[42px]"
            >
              <span className="inline-flex items-center gap-1.5">
                <Info className="w-3.5 h-3.5 text-pmp-cyan shrink-0" />
                {language === 'ar'
                  ? 'هل تبحث عن الدخول باسم المستخدم وكلمة المرور؟'
                  : 'Looking for username & password login?'}
              </span>
              {showPolicyDetails ? (
                <ChevronUp className="w-4 h-4 shrink-0" />
              ) : (
                <ChevronDown className="w-4 h-4 shrink-0" />
              )}
            </button>
            {showPolicyDetails && (
              <div className="px-3.5 pb-3.5 text-[11px] text-theme-secondary leading-relaxed space-y-2 border-t border-theme pt-2.5">
                <p>
                  {language === 'ar'
                    ? 'لرفع مستوى الأمان ومنع مشاركة الحسابات، تم اعتماد الدخول عبر حساب Google الفردي لكل موظف على الويب وسطح المكتب.'
                    : 'To strengthen security and prevent shared credentials, web and desktop access uses each employee’s individual verified Google account.'}
                </p>
                <p>
                  {language === 'ar'
                    ? 'إذا لم يتم تفعيل بريدك بعد، اضغط الزر أعلاه وسيتم إرسال طلب اعتماد تلقائياً إلى مدير النظام لتحديد دورك وفرعك.'
                    : 'If your email is not yet active, click the button above to submit a request for administrator approval and role assignment.'}
                </p>
              </div>
            )}
          </div>

          {/* Official Android & Windows App Download Buttons */}
          <div className="pt-4 border-t border-theme space-y-3" data-testid="login-android-download-box">
            <a
              href={latestRelease?.downloadUrl || APP_VERSION_CONTRACT.GITHUB_LATEST_APK_URL}
              download={latestRelease?.assetFileName || APP_VERSION_CONTRACT.RELEASE_ASSET_NAME}
              data-testid="login-download-android-btn"
              className="w-full flex items-center justify-between gap-3 px-4 py-3.5 rounded-xl bg-emerald-600/12 hover:bg-emerald-600/20 border border-emerald-600/40 text-theme-primary transition-all shadow-sm min-h-[54px] group"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-emerald-600/15 border border-emerald-600/40 text-emerald-800 dark:text-emerald-300 flex items-center justify-center shrink-0">
                  <Download className="w-5 h-5 group-hover:translate-y-0.5 transition-transform" />
                </div>
                <div className="text-start min-w-0">
                  <span className="text-xs sm:text-sm font-extrabold text-theme-primary block truncate">
                    {language === 'ar'
                      ? 'تنزيل تطبيق الأندرويد مباشرة'
                      : 'Direct Download Android App'}
                  </span>
                  <span className="text-[11px] text-emerald-800 dark:text-emerald-300 font-bold block truncate">
                    {versionMetaLabel}
                  </span>
                </div>
              </div>
              <Smartphone className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0" />
            </a>

            <a
              href={APP_VERSION_CONTRACT.GITHUB_LATEST_WINDOWS_URL}
              download={APP_VERSION_CONTRACT.WINDOWS_INSTALLER_FILENAME}
              data-testid="login-download-windows-btn"
              className="w-full flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-sky-600/12 hover:bg-sky-600/20 border border-sky-600/40 text-theme-primary transition-all shadow-sm min-h-[52px] group"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-sky-600/15 border border-sky-600/40 text-sky-800 dark:text-sky-300 flex items-center justify-center shrink-0">
                  <Download className="w-5 h-5 group-hover:translate-y-0.5 transition-transform" />
                </div>
                <div className="text-start min-w-0">
                  <span className="text-xs sm:text-sm font-extrabold text-theme-primary block truncate">
                    {language === 'ar'
                      ? 'تنزيل برنامج الكمبيوتر Windows x64'
                      : 'Download Windows x64 Desktop'}
                  </span>
                  <span className="text-[11px] text-sky-800 dark:text-sky-300 font-bold block truncate">
                    {`v${APP_VERSION_CONTRACT.WINDOWS_VERSION_NAME} • Windows Setup (.exe)`}
                  </span>
                </div>
              </div>
            </a>

            <div className="flex flex-wrap items-center justify-center gap-3 text-xs pt-1">
              <button
                type="button"
                onClick={() => goTo('/download')}
                className="text-pmp-cyan hover:underline font-bold inline-flex items-center gap-1 min-h-[36px]"
              >
                <Download className="w-3.5 h-3.5" />
                <span>
                  {language === 'ar'
                    ? 'صفحة التحميل (الأندرويد والكمبيوتر)'
                    : 'Official App Download Page'}
                </span>
              </button>
              <span className="text-theme-muted">•</span>
              <button
                type="button"
                onClick={() => goTo('/')}
                className="text-pmp-primary hover:underline font-bold inline-flex items-center gap-1 min-h-[36px]"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>
                  {language === 'ar' ? 'تصفح الموقع الرئيسي' : 'Main ERP Website'}
                </span>
              </button>
            </div>
          </div>
        </div>
      </main>

      {/* Footer Info */}
      <footer className="max-w-6xl w-full mx-auto text-center py-3 text-[11px] text-theme-muted">
        <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-4">
          <span>
            {language === 'ar'
              ? 'منظومة PMP Paints لإدارة الفروع والمصانع'
              : 'PMP Paints Branch & Factory Management'}
          </span>
          <span>•</span>
          <span>
            {language === 'ar' ? 'جميع الحقوق محفوظة لشركة PMP Paints © 2026' : 'All Rights Reserved © 2026 PMP Paints'}
          </span>
        </div>
      </footer>
    </div>
  );
};
