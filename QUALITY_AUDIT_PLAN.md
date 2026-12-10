# PMP Paints ERP Safe Quality Audit Plan

## Scope
This branch is an isolated audit workspace. The `main` branch, production Firebase project, Room databases, user records, Android releases, Windows installers, and website deployments must remain unchanged until reviewed changes are approved through a pull request.

## Non-negotiable safeguards
- Never run destructive database commands, production migrations, data resets, or schema rewrites during the audit.
- Do not change Firebase project identifiers, authentication providers, Firestore rules, production endpoints, application IDs, package names, or release versioning as part of tool installation.
- Do not expose service-account files, API keys, signing keys, tokens, environment files, or customer/business data in logs or artifacts.
- Preserve Room entities, database version, migration history, and migration tests. Do not squash or regenerate migrations.
- Preserve the confidential chemical laboratory formulas and restrict access to any test fixtures derived from them.
- Run new checks on pull requests and this audit branch only at first. Do not attach them to release, installer, or deployment triggers.
- Do not publish Android APKs, Windows installers, GitHub Releases, or website deployments from audit workflows.
- Preserve existing Android release, Windows desktop release, and web deployment workflows.

## Audit stages
1. Inventory: map Android, web, desktop, backend/server, Firebase, and database modules; identify build systems, test commands, SDK/runtime versions, and existing CI coverage.
2. Baseline: run existing unit, web, desktop, and Android checks without modifying production data or schemas.
3. Static analysis: use Android Lint and Kotlin Detekt only where the Android/Kotlin modules and plugin versions support them. Run the existing JavaScript/TypeScript lint and type-check scripts where defined.
4. Security: review dependency advisories, Firebase client configuration, authentication and authorization boundaries, Firestore/Storage rules, Electron security boundaries, desktop IPC, and secret handling. Use CodeQL after confirming supported languages and build modes.
5. Database integrity: verify Room migration paths and tests from supported historical versions. Use isolated temporary test databases only. Never connect audit tests to production Firebase for writes.
6. Cross-platform regression: verify Android, web, and Windows workflows preserve accounting, inventory, warehouse movements, approvals, returns/reversals, roles, and report consistency.
7. Review: document each finding with severity, evidence, reproduction steps, affected platform, and minimal remediation. Apply fixes only on this branch and validate before proposing a pull request.

## Acceptance criteria
- Existing tests and non-release builds pass, or baseline failures are documented.
- No production Firebase writes, Room schema changes, migrations, or data resets occur during tool setup.
- Confidential formulas and business records do not enter test logs or public artifacts.
- Every proposed change has a focused automated test or a documented manual verification step.
- No merge to `main` without explicit review and approval.

## Initial workflow policy
New audit workflows must use read-only permissions where possible, run on pull requests and manual dispatch, and must not use `contents: write`, release actions, deployment secrets, or production credentials.
