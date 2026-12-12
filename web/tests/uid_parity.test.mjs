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

function loadPureHelpers() {
  const source = fs.readFileSync(ACCOUNT_SERVICE_PATH, 'utf8');
  const start = source.indexOf('export function buildEmailDirectoryKey(');
  const end = source.indexOf('export function normalizeRbacBranch(');
  assert.ok(start >= 0 && end > start, 'Expected buildEmailDirectoryKey and isGenuineFirebaseUid helpers in AccountService.ts');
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

test('isGenuineFirebaseUid rejects all placeholder prefixes and short IDs, matching Android', async () => {
  const { isGenuineFirebaseUid } = await loadPureHelpers();

  const rejected = [
    null,
    undefined,
    '',
    '   ',
    'shortUid12345',
    '1234567890123456789', // 19 chars
    'SYNC-NODE-HQ01',
    'SYNC-NODE-01234567890123456789',
    'sync-node-01234567890123456789',
    'SYNC-01234567890123456789',
    'sync-01234567890123456789',
    'SRV-NODE-SD02',
    'SRV-NODE-01234567890123456789',
    'srv-node-01234567890123456789',
    'SRV-01234567890123456789',
    'CLOUD-01234567890123456789',
    'cloud-01234567890123456789',
    'USR-01234567890123456789',
    'usr-01234567890123456789',
    'REQ-01234567890123456789',
    'req-01234567890123456789'
  ];

  for (const val of rejected) {
    assert.equal(
      isGenuineFirebaseUid(val),
      false,
      `Expected placeholder/invalid UID to be rejected: ${String(val)}`
    );
  }

  const accepted = [
    'AbCdEfGhIjKlMnOpQrStUvWxYz12',
    '9xK2mP7qR4sT8vW1yZ3aB6cD',
    '  12345678901234567890  ' // 20 chars after trim
  ];

  for (const val of accepted) {
    assert.equal(
      isGenuineFirebaseUid(val),
      true,
      `Expected genuine Firebase UID to be accepted: ${val}`
    );
  }
});

test('AccountService reuses isGenuineFirebaseUid in both directory sync call sites and matches buildEmailDirectoryKey', async () => {
  const { buildEmailDirectoryKey } = await loadPureHelpers();
  assert.equal(buildEmailDirectoryKey('  Ahmed.Ali@PMP-Paints.com '), 'EMAIL_ahmed_ali_pmp_paints_com');
  assert.equal(buildEmailDirectoryKey('oaw7ab@gmail.com'), 'EMAIL_oaw7ab_gmail_com');

  const source = fs.readFileSync(ACCOUNT_SERVICE_PATH, 'utf8');
  assert.equal(
    (source.match(/isGenuineFirebaseUid\(/g) || []).length,
    4,
    'Expected 1 definition + 3 call sites reusing isGenuineFirebaseUid in AccountService.ts'
  );
  assert.equal(source.includes("!uidCandidate.startsWith('CLOUD-')"), false);
  assert.equal(source.includes("!rawUid.startsWith('CLOUD-')"), false);
});
