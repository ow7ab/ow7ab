import React, { useState } from 'react';
import {
  Lock,
  Mail,
  KeyRound,
  AlertCircle,
  CheckCircle,
  ShieldCheck,
  ShieldAlert,
  Copy,
  LogIn,
  Download,
  Smartphone,
  ExternalLink
} from 'lucide-react';
import { Modal } from '../ui/Modal';
import { GlassButton } from '../ui/GlassButton';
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
    loginWithEmail,
    loginWithUsernamePin,
    loginWithGoogle,
    requestPasswordReset,
    sessionExpiredNotice,
    clearSessionExpiredNotice,
    isAuthenticating
  } = useAuth();
  const { latestRelease } = useLatestRelease();

  const [tab, setTab] = useState<'pin' | 'email' | 'reset'>('pin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [domainCopied, setDomainCopied] = useState(false);
  const domainCheck = evaluateAuthDomain();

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

  const resetForm = () => {
    setEmail('');
    setPassword('');
    setUsername('');
    setPin('');
    setErrorMsg(null);
    setSuccessMsg(null);
    setTab('pin');
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!domainCheck.canStartFirebaseAuth) {
      setErrorMsg(language === 'ar' ? domainCheck.reasonAr : domainCheck.reasonEn);
      return;
    }
    try {
      await loginWithEmail(email, password);
      setSuccessMsg(language === 'ar' ? 'تم التحقق بنجاح! جاري تحويلك للبوابة...' : 'Authentication successful! Redirecting...');
      setTimeout(() => {
        handleClose();
        if (onLoginSuccess) onLoginSuccess();
      }, 1200);
    } catch (err: any) {
      setErrorMsg(err.message || (language === 'ar' ? 'فشل تسجيل الدخول. تأكد من صحة البيانات.' : 'Login failed. Check your credentials.'));
    }
  };

  const handlePinLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!domainCheck.canStartFirebaseAuth) {
      setErrorMsg(language === 'ar' ? domainCheck.reasonAr : domainCheck.reasonEn);
      return;
    }
    try {
      await loginWithUsernamePin(username, pin);
      setSuccessMsg(language === 'ar' ? 'تم تسجيل الدخول باسم المستخدم بنجاح!' : 'Username verified successfully!');
      setTimeout(() => {
        handleClose();
        if (onLoginSuccess) onLoginSuccess();
      }, 1200);
    } catch (err: any) {
      setErrorMsg(err.message || (language === 'ar' ? 'اسم المستخدم أو الرمز السري غير صحيح.' : 'Invalid username or PIN.'));
    }
  };

  const handleGoogleLogin = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!domainCheck.canStartFirebaseAuth) {
      setErrorMsg(language === 'ar' ? domainCheck.reasonAr : domainCheck.reasonEn);
      return;
    }
    try {
      await loginWithGoogle();
      setSuccessMsg(language === 'ar' ? 'تم التحقق بحساب Google بنجاح!' : 'Google authentication verified!');
      setTimeout(() => {
        handleClose();
        if (onLoginSuccess) onLoginSuccess();
      }, 1200);
    } catch (err: any) {
      setErrorMsg(err.message || (language === 'ar' ? 'تعذر إتمام الدخول بحساب Google.' : 'Google sign-in error.'));
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!email) {
      setErrorMsg(language === 'ar' ? 'الرجاء إدخال البريد الإلكتروني' : 'Please provide your email');
      return;
    }
    try {
      await requestPasswordReset(email);
      setSuccessMsg(language === 'ar' ? 'تم إرسال رابط استعادة كلمة المرور إلى بريدك الإلكتروني.' : 'Password reset link sent to your email.');
      setTimeout(() => setTab('email'), 3000);
    } catch (err: any) {
      setErrorMsg(err.message || (language === 'ar' ? 'تعذر إرسال رابط الاستعادة.' : 'Failed to send reset link.'));
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={
        tab === 'reset'
          ? (language === 'ar' ? 'استعادة كلمة المرور' : 'Password Recovery')
          : (language === 'ar' ? 'بوابة دخول موظفي PMP PAINTS' : 'PMP PAINTS Enterprise Portal')
      }
      maxWidth="max-w-md"
    >
      <div className="space-y-6">
        {/* Pre-Flight Trusted Domain Verification Banner */}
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
                  ? `نطاق موثوق: ${domainCheck.hostname}`
                  : `Verified Domain: ${domainCheck.hostname}`
                : language === 'ar'
                ? `نطاق غير موثوق (${domainCheck.hostname || 'غير معروف'})`
                : `Untrusted Domain (${domainCheck.hostname || 'unknown'})`}
            </span>
            <span className="text-theme-secondary">
              {domainCheck.canStartFirebaseAuth
                ? language === 'ar'
                  ? 'اتصال سحابي مشفر ومرتبط مباشرة بنظام الصلاحيات وحسابات الفروع.'
                  : 'Directly connected to branch operations and staff accounts.'
                : language === 'ar'
                ? domainCheck.reasonAr
                : domainCheck.reasonEn}
            </span>
          </div>
        </div>

        {sessionExpiredNotice && (
          <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/35 flex items-start justify-between gap-2 text-xs text-amber-400">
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

        {tab !== 'reset' && (
          /* Primary Tab switch FIRST: Username Only + Corporate Email */
          <div className="grid grid-cols-2 p-1 rounded-xl bg-theme-surface border border-theme">
            <button
              type="button"
              onClick={() => { setTab('pin'); setErrorMsg(null); }}
              className={`py-2 text-xs font-bold rounded-lg transition-all ${
                tab === 'pin'
                  ? 'bg-pmp-primary text-white shadow-md'
                  : 'text-theme-secondary hover:text-theme-primary'
              }`}
            >
              {language === 'ar' ? 'اسم المستخدم فقط' : 'Username Only'}
            </button>
            <button
              type="button"
              onClick={() => { setTab('email'); setErrorMsg(null); }}
              className={`py-2 text-xs font-bold rounded-lg transition-all ${
                tab === 'email'
                  ? 'bg-pmp-primary text-white shadow-md'
                  : 'text-theme-secondary hover:text-theme-primary'
              }`}
            >
              {language === 'ar' ? 'البريد الإلكتروني' : 'Enterprise Email'}
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 space-y-2 text-xs text-red-500">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
            {errorMsg.includes('Authorized Domains') && (
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={domainCheck.firebaseSettingsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/35 text-[11px] font-bold text-red-400 transition-colors"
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
          <div className="p-3 rounded-lg bg-green-500/10 border border-green-500/30 flex items-center gap-2 text-xs text-green-500">
            <CheckCircle className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {tab === 'pin' && (
          <form onSubmit={handlePinLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-theme-primary mb-1">
                {language === 'ar' ? 'اسم المستخدم فقط (بدون بريد إلكتروني)' : 'Username Only (No Email Required)'}
              </label>
              <input
                type="text"
                required
                maxLength={64}
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={language === 'ar' ? 'مثال: admin أو ahmed_acc' : 'e.g. admin or ahmed_acc'}
                className="w-full px-3.5 py-2.5 rounded-lg bg-theme-surface border border-theme text-theme-primary text-sm focus:outline-none focus:border-pmp-primary"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-theme-primary mb-1">
                {language === 'ar' ? 'الرمز السري / كلمة المرور' : 'PIN / Password'}
              </label>
              <input
                type="password"
                required
                maxLength={64}
                autoComplete="current-password"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder="••••"
                className="w-full px-3.5 py-2.5 rounded-lg bg-theme-surface border border-theme text-theme-primary text-sm focus:outline-none focus:border-pmp-primary tracking-widest"
              />
            </div>

            <GlassButton
              type="submit"
              variant="primary"
              disabled={isAuthenticating || !domainCheck.canStartFirebaseAuth}
              className="w-full justify-center shadow-md mt-2"
              icon={<LogIn className="w-4 h-4" />}
            >
              {isAuthenticating
                ? (language === 'ar' ? 'جاري التحقق...' : 'Authenticating...')
                : (language === 'ar' ? 'دخول باسم المستخدم' : 'Sign In with Username')}
            </GlassButton>
          </form>
        )}

        {tab === 'email' && (
          <form onSubmit={handleEmailLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-theme-primary mb-1">
                {language === 'ar' ? 'البريد الإلكتروني المعتمد' : 'Corporate Email'}
              </label>
              <input
                type="text"
                required
                maxLength={128}
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="oaw7ab@gmail.com"
                className="w-full px-3.5 py-2.5 rounded-lg bg-theme-surface border border-theme text-theme-primary text-sm focus:outline-none focus:border-pmp-primary"
              />
            </div>

            <div>
              <div className="flex justify-between items-center mb-1">
                <label className="text-xs font-semibold text-theme-primary">
                  {language === 'ar' ? 'كلمة المرور' : 'Password'}
                </label>
                <button
                  type="button"
                  onClick={() => { setTab('reset'); setErrorMsg(null); }}
                  className="text-[11px] text-pmp-accent hover:underline focus:outline-none"
                >
                  {language === 'ar' ? 'نسيت كلمة المرور؟' : 'Forgot Password?'}
                </button>
              </div>
              <input
                type="password"
                required
                maxLength={128}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3.5 py-2.5 rounded-lg bg-theme-surface border border-theme text-theme-primary text-sm focus:outline-none focus:border-pmp-primary"
              />
            </div>

            <GlassButton
              type="submit"
              variant="primary"
              disabled={isAuthenticating}
              className="w-full justify-center shadow-md mt-2"
              icon={<LogIn className="w-4 h-4" />}
            >
              {isAuthenticating
                ? (language === 'ar' ? 'جاري التحقق...' : 'Authenticating...')
                : (language === 'ar' ? 'تسجيل الدخول' : 'Sign In')}
            </GlassButton>
          </form>
        )}

        {tab === 'reset' && (
          <form onSubmit={handleResetPassword} className="space-y-4">
            <p className="text-xs text-theme-secondary leading-relaxed">
              {language === 'ar'
                ? 'أدخل بريدك الإلكتروني المعتمد وسنرسل لك رابطاً مشفراً لإعادة تعيين كلمة المرور فوراً.'
                : 'Enter your registered enterprise email and a secure reset link will be sent.'}
            </p>

            <div>
              <label className="block text-xs font-semibold text-theme-primary mb-1">
                {language === 'ar' ? 'البريد الإلكتروني المسجل' : 'Registered Email'}
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@pmppaints.com"
                className="w-full px-3.5 py-2.5 rounded-lg bg-theme-surface border border-theme text-theme-primary text-sm focus:outline-none focus:border-pmp-primary"
              />
            </div>

            <div className="flex gap-2">
              <GlassButton
                type="button"
                variant="secondary"
                onClick={() => setTab('email')}
                className="flex-1 justify-center"
              >
                {language === 'ar' ? 'رجوع' : 'Back'}
              </GlassButton>

              <GlassButton
                type="submit"
                variant="primary"
                disabled={isAuthenticating}
                className="flex-1 justify-center"
              >
                {language === 'ar' ? 'إرسال الرابط' : 'Send Link'}
              </GlassButton>
            </div>
          </form>
        )}

        {/* Optional Secondary Google Sign-In (Bottom Alternative Only) */}
        {tab !== 'reset' && (
          <div className="space-y-2.5 pt-1">
            <div className="relative flex items-center justify-center">
              <div className="w-full border-t border-theme" />
              <span className="px-3 bg-theme-surface text-[11px] text-theme-muted font-medium whitespace-nowrap">
                {language === 'ar' ? 'أو خيار بديل اختياري' : 'Or optional alternative'}
              </span>
              <div className="w-full border-t border-theme" />
            </div>
            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={isAuthenticating || !domainCheck.canStartFirebaseAuth}
              data-testid="modal-google-optional-btn"
              className="w-full py-2.5 rounded-xl bg-theme-base hover:bg-theme-surface text-theme-primary border border-theme font-bold text-xs transition-all flex items-center justify-center gap-2 disabled:opacity-50 min-h-[44px]"
            >
              <img
                src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg"
                alt="Google"
                className="w-4 h-4"
              />
              <span>{language === 'ar' ? 'الدخول الاختياري عبر Google' : 'Optional: Sign in with Google'}</span>
            </button>
          </div>
        )}

        {/* Official Android App Download CTA */}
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
