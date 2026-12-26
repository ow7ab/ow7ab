/**
 * PMP PAINTS Enterprise ERP — Unified Version Contract & Asset Resolver
 * Keeps web platform and Android release channels strictly in sync across root (/)
 * and GitHub Pages subpath (/ow7ab/) deployments.
 */
export const APP_VERSION_CONTRACT = {
  APPLICATION_ID: 'com.aistudio.pmppaints.erp',
  APP_NAME: 'PMP Paints',
  COMPANY_NAME: 'PMP Paints for Chemical Industries & Coatings',
  COMPANY_NAME_AR: 'شركة بي إم بي للدهانات والطلاءات والصناعات الكيماوية',
  CURRENT_VERSION_CODE: 97544,
  CURRENT_VERSION_NAME: '0.0.3',
  VERSION_NAME: 'v0.0.3',
  RELEASE_TITLE: 'الإصدار المعتمد v0.0.3 (Build 97544)',
  RELEASE_DATE: '2026-12-12',
  SIGNING_CERT_SHA256: '1F:F7:75:2A:F4:96:A6:A7:4F:DF:5F:62:07:10:C7:47:83:03:1E:83:4B:2D:6D:A0:5A:AD:DB:57:A1:0D:11:05',
  MIN_ANDROID_SDK: 24,
  TARGET_ANDROID_SDK: 36,
  DOWNLOAD_APK_FILENAME: 'pmp-paints-latest.apk',
  RELEASE_ASSET_NAME: 'pmp-paints-latest.apk',
  WINDOWS_VERSION_NAME: '0.0.1',
  WINDOWS_INSTALLER_FILENAME: 'pmp-paints-desktop-setup-0.0.1-x64.exe',
  WINDOWS_PORTABLE_FILENAME: 'pmp-paints-desktop-portable-0.0.1-x64.exe',
  GITHUB_LATEST_WINDOWS_URL:
    'https://github.com/ow7ab/ow7ab/releases/download/desktop-v0.0.1/pmp-paints-desktop-setup-0.0.1-x64.exe',
  GITHUB_LATEST_WINDOWS_PORTABLE_URL:
    'https://github.com/ow7ab/ow7ab/releases/download/desktop-v0.0.1/pmp-paints-desktop-portable-0.0.1-x64.exe',
  GITHUB_WINDOWS_RELEASES_URL: 'https://github.com/ow7ab/ow7ab/releases?q=desktop-v',
  GITHUB_REPO: 'ow7ab/ow7ab',
  GITHUB_REPO_URL: 'https://github.com/ow7ab/ow7ab',
  GITHUB_RELEASES_URL: 'https://github.com/ow7ab/ow7ab/releases',
  GITHUB_LATEST_RELEASE_API_URL: 'https://api.github.com/repos/ow7ab/ow7ab/releases/latest',
  GITHUB_ALL_RELEASES_API_URL: 'https://api.github.com/repos/ow7ab/ow7ab/releases?per_page=25',
  GITHUB_LATEST_APK_URL: 'https://github.com/ow7ab/ow7ab/releases/latest/download/pmp-paints-latest.apk',
  GITHUB_PAGES_BASE_URL: 'https://ow7ab.github.io/ow7ab',
  FIREBASE_STORAGE_VERSION_URL:
    'https://firebasestorage.googleapis.com/v0/b/gen-lang-client-0220128746.firebasestorage.app/o/version.json?alt=media',
  FIRESTORE_VERSION_JSON_DOC_URL:
    'https://firestore.googleapis.com/v1/projects/gen-lang-client-0220128746/databases/ai-studio-android-glassdro-d6052420-cbc0-47dd-8cdd-8caa5e6a7248/documents/app_updates/version_json',
  FIRESTORE_LATEST_DOC_URL:
    'https://firestore.googleapis.com/v1/projects/gen-lang-client-0220128746/databases/ai-studio-android-glassdro-d6052420-cbc0-47dd-8cdd-8caa5e6a7248/documents/app_updates/latest',
  FIRESTORE_APP_UPDATES_COLLECTION_URL:
    'https://firestore.googleapis.com/v1/projects/gen-lang-client-0220128746/databases/ai-studio-android-glassdro-d6052420-cbc0-47dd-8cdd-8caa5e6a7248/documents/app_updates?pageSize=25',
  supportedArchitectures: ['arm64-v8a', 'armeabi-v7a', 'x86_64'],
  downloadSize: '5.98 MB',
  versionName: '0.0.3',
  versionCode: 97544,
  releaseDate: '2026-12-12',
  applicationId: 'com.aistudio.pmppaints.erp',
  sha256Certificate: '1F:F7:75:2A:F4:96:A6:A7:4F:DF:5F:62:07:10:C7:47:83:03:1E:83:4B:2D:6D:A0:5A:AD:DB:57:A1:0D:11:05',
  minSdk: 24,
  minSdkAndroid: 'Android 7.0 (Nougat) وما فوق',
  repositoryOwner: 'ow7ab',
  repositoryName: 'ow7ab'
};

export const PMP_VERSION_CONTRACT = APP_VERSION_CONTRACT;

export const getReleaseDownloadUrl = (): string => {
  return APP_VERSION_CONTRACT.GITHUB_LATEST_APK_URL;
};

export const resolveBasePath = (): string => {
  try {
    const viteBase = (import.meta as unknown as { env?: Record<string, string> })?.env?.BASE_URL;
    if (viteBase && viteBase !== './') {
      return viteBase.endsWith('/') ? viteBase : `${viteBase}/`;
    }
  } catch {
    // Fallback when running under plain Node tests
  }
  if (typeof window !== 'undefined') {
    if (window.location.pathname === '/ow7ab' || window.location.pathname.startsWith('/ow7ab/')) {
      return '/ow7ab/';
    }
  }
  return '/';
};

export type SemanticBumpType = 'patch' | 'minor' | 'major';

export interface ParsedSemanticVersion {
  major: number;
  minor: number;
  patch: number;
}

export const stripVersionPrefix = (raw: string): string =>
  String(raw ?? '')
    .trim()
    .replace(/^desktop-v?/i, '')
    .replace(/^[vV]+/, '')
    .trim();

export const normalizeVersionName = (raw: string): string => {
  const clean = stripVersionPrefix(raw);
  return clean ? `v${clean}` : 'v0.0.1';
};

export const isValidSemver = (raw: string): boolean =>
  /^\d+\.\d+\.\d+$/.test(stripVersionPrefix(raw));

export const parseSemanticVersion = (raw: string): ParsedSemanticVersion => {
  const clean = stripVersionPrefix(raw).split('-', 1)[0].split(' ', 1)[0];
  const parts = clean.split('.').map((p) => {
    const n = Number.parseInt(p, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  return {
    major: parts[0] ?? 0,
    minor: parts[1] ?? 0,
    patch: parts[2] ?? 0
  };
};

/**
 * Compares two semantic versions numerically (never lexicographically):
 * returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export const compareSemanticVersions = (a: string, b: string): number => {
  const va = parseSemanticVersion(a);
  const vb = parseSemanticVersion(b);
  if (va.major !== vb.major) return va.major - vb.major;
  if (va.minor !== vb.minor) return va.minor - vb.minor;
  return va.patch - vb.patch;
};

/**
 * Standard Semantic Versioning bump (PATCH/MINOR never auto-reset on reaching 10).
 */
export const calculateNextSemanticVersion = (
  currentRaw: string,
  bump: SemanticBumpType = 'patch'
): string => {
  const { major, minor, patch } = parseSemanticVersion(currentRaw);
  if (bump === 'major') return `v${major + 1}.0.0`;
  if (bump === 'minor') return `v${major}.${minor + 1}.0`;
  return `v${major}.${minor}.${patch + 1}`;
};

export const resolveAssetUrl = (relativePath: string): string => {
  const clean = relativePath.replace(/^\/+/, '');
  const base = resolveBasePath();
  return `${base}${clean}`;
};

