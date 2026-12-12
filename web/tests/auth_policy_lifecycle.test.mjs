import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_SRC = path.resolve(__dirname, '..', 'src');
const ACCOUNT_SERVICE_PATH = path.join(WEB_SRC, 'services', 'AccountService.ts');
const AUTH_CONTEXT_PATH = path.join(WEB_SRC, 'context', 'AuthContext.tsx');

function loadPolicyHelpers() {
  const source = fs.readFileSync(ACCOUNT_SERVICE_PATH, 'utf8');
  const start = source.indexOf('export function buildEmailDirectoryKey(');
  const end = source.indexOf('export function normalizeRbacBranch(');
  assert.ok(start >= 0 && end > start, 'Expected policy helpers in AccountService.ts');
  const snippet = `
    function safeId(raw, fallback) {
      const clean = String(raw || '').trim().replace(/[^a-zA-Z0-9_\\-]/g, '-').replace(/^-+|-+$/g, '');
      return (clean || fallback).slice(0, 128);
    }
    ${source.slice(start, end)}
  `;
  const transpiled = ts.transpileModule(snippet, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022
    }
  });
  const encoded = Buffer.from(transpiled.outputText, 'utf8').toString('base64');
  return import(`data:text/javascript;base64,${encoded}`);
}

test('Web policy helpers block pending, suspended, disabled, rejected, deleted and non-email identifiers', async () => {
  const { isBlockedAccountStatus, isExplicitEmailAddress, isAccountApprovedForAccess } = await loadPolicyHelpers();

  assert.equal(isExplicitEmailAddress('employee@gmail.com'), true);
  assert.equal(isExplicitEmailAddress('  user.name@company.org '), true);
  assert.equal(isExplicitEmailAddress('0912345678'), false);
  assert.equal(isExplicitEmailAddress('username_only'), false);
  assert.equal(isExplicitEmailAddress('missing-domain@'), false);
  assert.equal(isExplicitEmailAddress(''), false);

  for (const status of ['PENDING_MANAGER_APPROVAL', 'pending_manager_approval', 'SUSPENDED', 'DISABLED', 'REJECTED', 'DELETED']) {
    assert.equal(isBlockedAccountStatus(status), true, `Expected blocked status: ${status}`);
    assert.equal(isAccountApprovedForAccess({ active: true, syncStatus: status, deleted: false }), false);
  }

  assert.equal(isAccountApprovedForAccess({ active: true, syncStatus: 'APPROVED_BY_MANAGER', deleted: false }), true);
  assert.equal(isAccountApprovedForAccess({ active: true, syncStatus: 'SYNCED', deleted: false }), true);
  assert.equal(isAccountApprovedForAccess({ active: false, syncStatus: 'APPROVED_BY_MANAGER', deleted: false }), false);
  assert.equal(isAccountApprovedForAccess({ active: true, syncStatus: 'APPROVED_BY_MANAGER', deleted: true }), false);
  assert.equal(isAccountApprovedForAccess(null), false);
});

test('Web AccountService and AuthContext enforce verified Google email policy without synthetic directory aliases', () => {
  const accSrc = fs.readFileSync(ACCOUNT_SERVICE_PATH, 'utf8');
  const syncStart = accSrc.indexOf('async syncRbacDirectoryForAccount(');
  const syncEnd = accSrc.indexOf('async ensureOwnClusterMemberRegistration(', syncStart);
  assert.ok(syncStart >= 0 && syncEnd > syncStart);
  const syncSlice = accSrc.slice(syncStart, syncEnd);
  assert.equal(
    syncSlice.includes('resolveCorporateAuthEmail('),
    false,
    'syncRbacDirectoryForAccount must not register synthetic corporate aliases into email_directory'
  );
  assert.ok(syncSlice.includes('isExplicitEmailAddress('));
  assert.ok(syncSlice.includes('isAccountApprovedForAccess('));

  const findStart = accSrc.indexOf('async findSignedInUserAccount(');
  const findEnd = accSrc.indexOf('async findAccountForLogin(', findStart);
  assert.ok(findStart >= 0 && findEnd > findStart);
  const findSlice = accSrc.slice(findStart, findEnd);
  assert.ok(findSlice.includes('if (isEmailVerified === false) return null;'));
  assert.ok(findSlice.includes('if (memberData && memberData.active === false) return null;'));
  assert.ok(findSlice.includes('isEligibleAccountDoc('));
  assert.ok(findSlice.includes('if (d.active === true && emailMatches)'));
  assert.ok(findSlice.includes('if (memberUserCode && memberData?.active === true)'));

  const backfillStart = accSrc.indexOf('async syncExistingLinkedAccountsMembership(');
  const backfillSlice = accSrc.slice(backfillStart);
  assert.ok(backfillSlice.includes('if (!isAccountApprovedForAccess(acc)) continue;'));
  assert.ok(backfillSlice.includes('isExplicitEmailAddress('));

  const authSrc = fs.readFileSync(AUTH_CONTEXT_PATH, 'utf8');
  assert.ok(authSrc.includes('if (!fbUser.emailVerified)'));
  assert.ok(authSrc.includes("status === 'SUSPENDED'"));
  assert.ok(authSrc.includes("status === 'DISABLED'"));
  assert.ok(authSrc.includes("status === 'REJECTED'"));
  assert.ok(authSrc.includes("status === 'DELETED'"));
});
