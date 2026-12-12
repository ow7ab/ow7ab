package com.example

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.CustomerEntity
import com.example.data.local.DatabaseBackupManager
import com.example.data.local.DeletedAccountsRegistry
import com.example.data.local.DeletedRecordsRegistry
import com.example.data.local.InvoiceEntity
import com.example.data.local.LabExcelImportBatchEntity
import com.example.data.local.PmpDatabase
import com.example.data.local.UserAccountEntity
import com.example.data.repository.GoogleSignInBindingResult
import com.example.data.repository.PmpRepository
import com.example.domain.accounting.AccountingLedgerEngine
import com.example.util.EnterpriseRbacManager
import com.example.util.ErpActionPermission
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class AuditRepairRegressionTest {

    private var db: PmpDatabase? = null

    @After
    fun tearDown() {
        DeletedRecordsRegistry.resetForTesting()
        db?.close()
    }

    private fun createInMemoryDb(): PmpDatabase {
        val context = ApplicationProvider.getApplicationContext<Context>()
        return Room.inMemoryDatabaseBuilder(context, PmpDatabase::class.java)
            .allowMainThreadQueries()
            .build()
            .also { db = it }
    }

    private fun resolveRepoFile(relativeFromRepoRoot: String): File {
        val candidates = listOf(
            File(relativeFromRepoRoot),
            File("../$relativeFromRepoRoot"),
            File("app/$relativeFromRepoRoot")
        )
        return candidates.firstOrNull { it.exists() }
            ?: error("Could not locate $relativeFromRepoRoot from working dir ${File(".").absolutePath}")
    }

    @Test
    fun `bindFirebaseUserSession prevents cross-domain username collision hijack`(): Unit = runBlocking {
        val database = createInMemoryDb()
        val dao = database.pmpDao()
        val repo = PmpRepository(dao, database)

        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-AHM-01",
                fullName = "Ahmed Official",
                username = "ahmed",
                phoneOrEmail = "0912000111",
                pinOrPassword = "hashed-secret",
                role = "محاسب عام",
                branch = "فرع السودان (SD-001)",
                permissions = "المحاسبة,الخزن",
                serverSyncToken = "SYNC-AHM-1",
                remoteServerId = "",
                syncStatus = "APPROVED_BY_MANAGER",
                active = true
            )
        )

        // Attacker signs in with Google using ahmed@attacker.example: must be rejected with zero DB writes
        val beforeCount = dao.getAllUserAccounts().first().size
        val attackerRes = repo.bindFirebaseUserSession(
            uid = "evil-uid-999",
            email = "ahmed@attacker.example",
            displayName = "Attacker"
        )
        assertTrue(
            "Unregistered or cross-domain email must be rejected cleanly",
            attackerRes is GoogleSignInBindingResult.RejectedUnregistered
        )
        assertEquals(
            PmpRepository.UNAUTHORIZED_GOOGLE_MESSAGE,
            (attackerRes as GoogleSignInBindingResult.RejectedUnregistered).message
        )
        assertEquals(
            "Unregistered Google Sign-In must not insert any local account",
            beforeCount,
            dao.getAllUserAccounts().first().size
        )
        val original = dao.getAllUserAccounts().first().first { it.userCode == "USR-AHM-01" }
        assertEquals("", original.remoteServerId)

        // Approved user whose verified phoneOrEmail matches binds strictly read-only without role overwrite
        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-SAR-02",
                fullName = "Sara Sales",
                username = "sara_erp",
                phoneOrEmail = "sara@pmp-paints.com",
                pinOrPassword = "hashed-secret",
                role = "مندوب مبيعات",
                branch = "فرع السودان (SD-001)",
                permissions = "المبيعات,العملاء",
                serverSyncToken = "SYNC-SAR-2",
                remoteServerId = "",
                syncStatus = "APPROVED_BY_MANAGER",
                active = true
            )
        )
        val legitimateRes = repo.bindFirebaseUserSession(
            uid = "good-uid-222",
            email = "sara@pmp-paints.com",
            displayName = "Sara Sales",
            isEmailVerified = true
        )
        assertTrue(legitimateRes is GoogleSignInBindingResult.Approved)
        val approved = (legitimateRes as GoogleSignInBindingResult.Approved).account
        assertEquals("USR-SAR-02", approved.userCode)
        val storedSara = dao.getAllUserAccounts().first().first { it.userCode == "USR-SAR-02" }
        assertEquals("مندوب مبيعات", storedSara.role)
        assertEquals("المبيعات,العملاء", storedSara.permissions)
        assertEquals("APPROVED_BY_MANAGER", storedSara.syncStatus)
        assertEquals("", storedSara.remoteServerId)
    }

    @Test
    fun `recordCustomerPayment and recordInvoicePayment enforce strict currency isolation`(): Unit = runBlocking {
        val database = createInMemoryDb()
        val dao = database.pmpDao()
        val repo = PmpRepository(dao, database)

        val custId = dao.insertCustomer(CustomerEntity(name = "شركة النيل"))
        val usdInvId = dao.insertInvoice(
            InvoiceEntity(
                invoiceNo = "INV-USD-100",
                customerId = custId,
                customerName = "شركة النيل",
                invoiceDate = "2026-11-28",
                currency = "USD",
                subtotal = 100.0,
                discount = 0.0,
                total = 100.0
            )
        )
        val sdgInvId = dao.insertInvoice(
            InvoiceEntity(
                invoiceNo = "INV-SDG-101",
                customerId = custId,
                customerName = "شركة النيل",
                invoiceDate = "2026-11-28",
                currency = "SDG",
                subtotal = 5000.0,
                discount = 0.0,
                total = 5000.0
            )
        )

        // Excess SDG payment must apply only to SDG invoice and NEVER spill over onto USD invoice
        val payRes = repo.recordCustomerPayment(
            customerId = custId,
            customerName = "شركة النيل",
            amount = 8000.0,
            currency = "SDG",
            cashbox = "خزنة السودان",
            note = "سداد عميل",
            user = "المدير"
        )
        assertTrue(payRes.isSuccess)
        assertTrue(
            "SDG payment must not pay USD invoice",
            dao.getInvoicePaymentsByInvoiceIdDirect(usdInvId).isEmpty()
        )
        val sdgPaid = dao.getInvoicePaymentsByInvoiceIdDirect(sdgInvId).sumOf { it.amount }
        assertEquals(8000.0, sdgPaid, 0.01)

        // Direct invoice payment with mismatched currency must be rejected
        val mismatchRes = repo.recordInvoicePayment(
            invoiceId = usdInvId,
            invoiceNo = "INV-USD-100",
            customerName = "شركة النيل",
            currency = "EGP",
            cashbox = "خزنة مصر",
            amount = 50.0,
            note = "سداد بعملة مختلفة",
            user = "المدير"
        )
        assertTrue(mismatchRes.isFailure)
    }

    @Test
    fun `resetCashboxBalance reverses movements and balances GL without hard deleting records`(): Unit = runBlocking {
        val database = createInMemoryDb()
        val dao = database.pmpDao()
        val accDao = database.erpAccountingDao()
        val repo = PmpRepository(dao, database)

        val custId = dao.insertCustomer(CustomerEntity(name = "عميل اختبار التصفير"))
        val invId = dao.insertInvoice(
            InvoiceEntity(
                invoiceNo = "INV-RST-1",
                customerId = custId,
                customerName = "عميل اختبار التصفير",
                invoiceDate = "2026-11-28",
                currency = "SDG",
                subtotal = 2500.0,
                discount = 0.0,
                total = 2500.0
            )
        )
        val payRes = repo.recordInvoicePayment(
            invoiceId = invId,
            invoiceNo = "INV-RST-1",
            customerName = "عميل اختبار التصفير",
            currency = "SDG",
            cashbox = "خزنة السودان",
            amount = 2500.0,
            note = "دفعة نقدية",
            user = "المدير"
        )
        assertTrue(payRes.isSuccess)

        val resetRes = repo.resetCashboxBalance("خزنة السودان", "المدير")
        assertTrue(resetRes.isSuccess)

        // Historical movement row remains preserved with reversed status rather than deleted
        val remainingRows = dao.getMovementsByCashboxNormalized("خزنة السودان")
        assertTrue(remainingRows.isNotEmpty())
        assertTrue(remainingRows.all { it.status == "reversed" })

        val sdgOpBalance = dao.getAggregatedCashboxBalances().first()
            .filter { it.cashbox == "خزنة السودان" && it.currency == "SDG" }
            .sumOf { it.netBalance }
        assertEquals(0.0, sdgOpBalance, 0.01)

        val tb = AccountingLedgerEngine.computeTrialBalance(
            accDao.getAllAccountsDirect(),
            accDao.getAllJournalEntriesDirect(),
            accDao.getAllJournalLinesDirect(),
            "SDG"
        )
        assertTrue(tb.isBalanced)
        assertEquals(0.0, tb.rows.firstOrNull { it.accountCode == "1110" }?.signedBalance ?: 0.0, 0.01)
    }

    @Test
    fun `enterpriseRbacManager blocks view-only and unauthorized module requests`() {
        val factoryOnly = UserAccountEntity(
            userCode = "USR-FAC-01",
            fullName = "Factory Worker",
            username = "factory1",
            role = "موظف مصنع",
            branch = "فرع السودان (SD-001)",
            permissions = "المصنع,الإنتاج",
            serverSyncToken = "SYNC-FAC-1",
            active = true
        )
        val viewOnlySales = UserAccountEntity(
            userCode = "USR-VIEW-01",
            fullName = "View Only",
            username = "viewer1",
            role = "موظف",
            branch = "فرع السودان (SD-001)",
            permissions = "الخزن,المبيعات,VIEW_ONLY",
            serverSyncToken = "SYNC-VIEW-1",
            active = true
        )

        assertFalse(EnterpriseRbacManager.validateBackendRequest(factoryOnly, "الخزن", ErpActionPermission.CREATE).allowed)
        assertFalse(EnterpriseRbacManager.validateBackendRequest(viewOnlySales, "المبيعات", ErpActionPermission.CREATE).allowed)
        assertFalse(EnterpriseRbacManager.validateBackendRequest(viewOnlySales, "الخزن", ErpActionPermission.DELETE).allowed)
    }

    @Test
    fun `security hardening configs and source guards remain intact`() {
        val backupXml = resolveRepoFile("app/src/main/res/xml/backup_rules.xml").readText(Charsets.UTF_8)
        assertTrue(backupXml.contains("pmp_auth_security_shield_v2.xml"))
        assertTrue(backupXml.contains("pmp_biometric_device_binding.xml"))
        assertTrue(backupXml.contains("pmp_security_prefs.xml"))

        val extractionXml = resolveRepoFile("app/src/main/res/xml/data_extraction_rules.xml").readText(Charsets.UTF_8)
        assertTrue(extractionXml.contains("pmp_auth_security_shield_v2.xml"))
        assertTrue(extractionXml.contains("pmp_biometric_device_binding.xml"))
        assertTrue(extractionXml.contains("pmp_security_prefs.xml"))

        val netMon = resolveRepoFile("app/src/main/java/com/example/util/NetworkConnectivityMonitor.kt").readText(Charsets.UTF_8)
        assertFalse(netMon.contains("!networkCapabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_SUSPENDED)"))
        assertTrue(netMon.contains("hasInternet && isValidated && notSuspended"))

        val bioMgr = resolveRepoFile("app/src/main/java/com/example/util/BiometricAuthManager.kt").readText(Charsets.UTF_8)
        assertFalse(bioMgr.contains("BiometricManager.Authenticators.DEVICE_CREDENTIAL"))
        assertTrue(bioMgr.contains("setAllowedAuthenticators("))

        val mainAct = resolveRepoFile("app/src/main/java/com/example/MainActivity.kt").readText(Charsets.UTF_8)
        assertTrue(mainAct.contains("previousHandler is PmpSafeExceptionHandler"))
        assertTrue(mainAct.contains("throwable is Exception"))

        val vm = resolveRepoFile("app/src/main/java/com/example/ui/viewmodel/PmpViewModel.kt").readText(Charsets.UTF_8)
        assertTrue(vm.contains("operationLabel = \"تسجيل حركة مالية\""))
        assertTrue(vm.contains("operationLabel = \"إصدار فاتورة مبيعات\""))
        assertTrue(vm.contains("isTwoFactorRequiredForLogin(app, targetUser.userCode, deviceId)"))

        val cloudErp = resolveRepoFile("app/src/main/java/com/example/data/remote/CloudErpSyncRepository.kt").readText(Charsets.UTF_8)
        val resetCloudIdx = cloudErp.indexOf("suspend fun clearCashboxMovementsFromCloud")
        assertTrue(resetCloudIdx >= 0)
        val resetCloudSlice = cloudErp.substring(resetCloudIdx, minOf(cloudErp.length, resetCloudIdx + 4500))
        assertFalse("clearCashboxMovementsFromCloud must reverse instead of calling delete()", resetCloudSlice.contains("delBatch.delete"))

        val rules = resolveRepoFile("firestore.rules").readText(Charsets.UTF_8)
        assertTrue(rules.contains("function canReadErpSubCollection("))
        assertTrue(rules.contains("function canCreateErpSubCollection("))
        assertTrue(rules.contains("function canUpdateErpSubCollection("))
        assertTrue(rules.contains("function canDeleteErpSubCollection("))

        val workflow = resolveRepoFile(".github/workflows/build-release.yml").readText(Charsets.UTF_8)
        assertTrue(workflow.contains(":app:lintDebug"))
        assertTrue(workflow.contains(":app:assembleRelease"))
        assertTrue(workflow.contains(":app:bundleRelease"))
        assertTrue(workflow.contains("firebase emulators:exec"))
        assertTrue(workflow.contains("node --test firestore.test.js"))

        // Cross-platform Web & Android Firebase linking guards
        val webFbConfig = resolveRepoFile("web/src/config/firebaseConfig.ts").readText(Charsets.UTF_8)
        assertTrue(webFbConfig.contains("1:675531579375:web:847ed89757122f063ee01a"))
        assertTrue(webFbConfig.contains("AIzaSyAejYZGPmX13YJivLWTBZBDyV7jPl1xYaA"))

        val webAuthMgr = resolveRepoFile("web/src/utils/authSessionManager.ts").readText(Charsets.UTF_8)
        assertTrue(webAuthMgr.contains("@pmp-paint.com"))
        assertTrue(cloudErp.contains("@pmp-paint.com"))
        assertTrue(cloudErp.contains("doc.safeString(\"linkedUid\")"))

        val webAccSvc = resolveRepoFile("web/src/services/AccountService.ts").readText(Charsets.UTF_8)
        assertTrue(webAccSvc.contains("where('linkedUid', '==', fbUser.uid)"))
        assertTrue(webAccSvc.contains("...(currentFbUid ? { linkedUid: currentFbUid } : {})"))

        assertTrue(vm.contains("activeFb.uid != cloudObserverUid"))
    }

    @Test
    fun `databaseBackupManager encrypts sensitive credentials with AES-GCM and keeps legacy compatibility`(): Unit = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val backupFile = File(context.filesDir, "pmp_erp_persistent_backup.json")
        backupFile.delete()
        File(context.filesDir, "pmp_erp_pre_v17_backup.json").delete()

        val database = createInMemoryDb()
        val dao = database.pmpDao()
        val labDao = database.labDao()
        File(context.filesDir, "pmp_deleted_accounts.json").delete()
        DeletedAccountsRegistry.init(context)
        DeletedAccountsRegistry.removeTombstone("USR-BK-10", "amira", "amira@pmp-paints.com")
        DeletedAccountsRegistry.removeTombstone("USR-LEG-55", "legacy_acc", "legacy@pmp-paints.com")
        DeletedRecordsRegistry.resetForTesting()

        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-BK-10",
                fullName = "Amira Cashier",
                username = "amira",
                phoneOrEmail = "amira@pmp-paints.com",
                pinOrPassword = "pbkdf2_hashed_pin_secret_value",
                role = "محاسب خزنة",
                branch = "فرع السودان (SD-001)",
                permissions = "الخزن,المبيعات",
                serverSyncToken = "SECRET-SYNC-TOKEN-999",
                remoteServerId = "firebase-uid-amira-777",
                syncStatus = "APPROVED_BY_MANAGER",
                active = true
            )
        )
        labDao.upsertExcelImport(
            LabExcelImportBatchEntity(
                syncUuid = "XLS-ENC-1",
                importNo = "XLS-ENC-001",
                fileName = "secret_batch.xlsx",
                sheetCount = 2,
                formulasDetected = 1,
                formulasImported = 1,
                restrictedSummaryJson = "{\"secretRatioNote\":\"confidential_TiO2_24pct\"}",
                importedBy = "كيميائي"
            )
        )

        DatabaseBackupManager.saveLocalSnapshot(context, dao, labDao).getOrThrow()
        val encryptedJsonText = backupFile.readText(Charsets.UTF_8)
        val root = JSONObject(encryptedJsonText)
        assertEquals(8, root.getInt("version"))
        assertEquals("ANDROID_KEYSTORE_AES_256_GCM", root.getString("encryptionScheme"))

        // Plaintext secrets must NEVER appear in the backup JSON
        assertFalse(encryptedJsonText.contains("SECRET-SYNC-TOKEN-999"))
        assertFalse(encryptedJsonText.contains("pbkdf2_hashed_pin_secret_value"))
        assertFalse(encryptedJsonText.contains("amira@pmp-paints.com"))
        assertFalse(encryptedJsonText.contains("firebase-uid-amira-777"))
        assertFalse(encryptedJsonText.contains("confidential_TiO2_24pct"))
        assertTrue(encryptedJsonText.contains("PMPBK_AESGCM_V1:"))

        // Verify tamper resistance on AES-GCM envelope
        val firstUserObj = root.getJSONArray("user_accounts").getJSONObject(0)
        val sealedCreds = firstUserObj.getString("sensitiveCiphertext")
        val tampered = sealedCreds.dropLast(4) + "AAAA"
        assertTrue(
            DatabaseBackupManager.unsealSensitivePayload(tampered, "USER_ACCOUNT:USR-BK-10").isFailure
        )

        // Wipe DB and restore from v8 AES-GCM encrypted backup
        database.clearAllTables()
        assertTrue(DatabaseBackupManager.restoreIfEmpty(context, dao, labDao))
        val restoredUser = dao.getUserAccountsDirect().firstOrNull { it.userCode == "USR-BK-10" }
        assertNotNull(restoredUser)
        assertEquals("pbkdf2_hashed_pin_secret_value", restoredUser!!.pinOrPassword)
        assertEquals("SECRET-SYNC-TOKEN-999", restoredUser.serverSyncToken)
        assertEquals("amira@pmp-paints.com", restoredUser.phoneOrEmail)
        assertEquals("firebase-uid-amira-777", restoredUser.remoteServerId)
        val restoredImport = labDao.getAllExcelImportsDirect().firstOrNull { it.importNo == "XLS-ENC-001" }
        assertNotNull(restoredImport)
        assertEquals("{\"secretRatioNote\":\"confidential_TiO2_24pct\"}", restoredImport!!.restrictedSummaryJson)

        // Verify 100% backward compatibility with legacy plaintext v7 backups (no sensitiveCiphertext)
        database.clearAllTables()
        val legacyBackup = JSONObject().apply {
            put("version", 7)
            put("timestamp", System.currentTimeMillis())
            put("clusterEpoch", 0L)
            put(
                "user_accounts",
                JSONArray().put(
                    JSONObject().apply {
                        put("id", 55L)
                        put("userCode", "USR-LEG-55")
                        put("fullName", "Legacy Accountant")
                        put("username", "legacy_acc")
                        put("phoneOrEmail", "legacy@pmp-paints.com")
                        put("pinOrPassword", "legacy_hash_4321")
                        put("role", "محاسب عام")
                        put("branch", "فرع السودان (SD-001)")
                        put("permissions", "المحاسبة,الخزن")
                        put("serverSyncToken", "LEGACY-TOKEN-55")
                        put("remoteServerId", "legacy-fb-55")
                        put("active", true)
                    }
                )
            )
        }
        backupFile.writeText(legacyBackup.toString())
        assertTrue(DatabaseBackupManager.restoreIfEmpty(context, dao, labDao))
        val restoredLegacy = dao.getUserAccountsDirect().firstOrNull { it.userCode == "USR-LEG-55" }
        assertNotNull(restoredLegacy)
        assertEquals("legacy_hash_4321", restoredLegacy!!.pinOrPassword)
        assertEquals("LEGACY-TOKEN-55", restoredLegacy.serverSyncToken)
        assertEquals("legacy@pmp-paints.com", restoredLegacy.phoneOrEmail)

        assertTrue(backupFile.delete() || !backupFile.exists())
    }

    @Test
    fun `rbac branch normalization and membership-gated cloud listeners prevent permission denied bursts`() {
        assertEquals("ALL", com.example.data.remote.CloudErpSyncRepository.normalizeRbacBranch("كل الفروع"))
        assertEquals("ALL", com.example.data.remote.CloudErpSyncRepository.normalizeRbacBranch("كل الفروع (السودان ومصر)"))
        assertEquals("ALL", com.example.data.remote.CloudErpSyncRepository.normalizeRbacBranch("السودان ومصر"))
        assertEquals("ALL", com.example.data.remote.CloudErpSyncRepository.normalizeRbacBranch("all"))
        assertEquals("الخرطوم", com.example.data.remote.CloudErpSyncRepository.normalizeRbacBranch("الخرطوم"))

        assertTrue(com.example.data.remote.CloudErpSyncRepository.isGlobalBranchScope("كل الفروع (السودان ومصر)"))
        assertFalse(com.example.data.remote.CloudErpSyncRepository.isGlobalBranchScope("بورتسودان"))

        assertFalse(com.example.data.remote.ClusterMemberAccess(exists = false, active = true, roleKey = "ADMIN").isAuthorized)
        assertFalse(com.example.data.remote.ClusterMemberAccess(exists = true, active = false, roleKey = "ADMIN").isAuthorized)
        assertFalse(com.example.data.remote.ClusterMemberAccess(exists = true, active = true, roleKey = "").isAuthorized)
        assertFalse(com.example.data.remote.ClusterMemberAccess(exists = true, active = true, roleKey = "NONE").isAuthorized)
        assertFalse(com.example.data.remote.ClusterMemberAccess(exists = true, active = true, roleKey = "ADMIN", hasPendingWrites = true).isAuthorized)
        assertTrue(com.example.data.remote.ClusterMemberAccess(exists = true, active = true, roleKey = "ACCOUNTANT", hasPendingWrites = false).isAuthorized)

        val cloudErp = resolveRepoFile("app/src/main/java/com/example/data/remote/CloudErpSyncRepository.kt").readText(Charsets.UTF_8)
        assertTrue(cloudErp.contains("registerBranchAwareCollectionListener("))
        assertTrue(cloudErp.contains("fetchCollectionQuerySnapshotBranchAware("))
        assertTrue(cloudErp.contains("if (!memberAccess.isAuthorized)"))
        assertTrue(cloudErp.contains("requireServer: Boolean = false"))
        assertTrue(cloudErp.contains("memberSnap.metadata.hasPendingWrites()"))
        assertTrue(cloudErp.contains("resolveClusterMemberAccess(cleanCluster, cleanUid, requireServer = true)"))
        assertTrue(cloudErp.contains("ensureOwnClusterMemberRegistration(cleanCluster, null, fbUser.uid, fbUser.email, requireServer = true)"))
        assertTrue(cloudErp.contains("resolveClusterMemberRoleKey(cleanCluster, fbUser.uid, requireServer = true)"))

        val vm = resolveRepoFile("app/src/main/java/com/example/ui/viewmodel/PmpViewModel.kt").readText(Charsets.UTF_8)
        assertTrue(vm.contains("fun checkServerHealthThrottled("))
        assertTrue(vm.contains("synchronized(healthCheckLock)"))
        assertTrue(vm.contains("preCheckFb.uid == cloudObserverUid &&"))

        val rules = resolveRepoFile("firestore.rules").readText(Charsets.UTF_8)
        assertTrue(rules.contains("كل الفروع (السودان ومصر)"))

        assertFalse(cloudErp.contains("signInWithEmailAndPassword"))
        assertFalse(cloudErp.contains("createUserWithEmailAndPassword"))
        assertFalse(cloudErp.contains("signInAnonymously"))
        assertFalse(cloudErp.contains("signInFirebaseWithCredentialsIfAvailable"))
        assertFalse(vm.contains("provisionFirebaseEmailAccount"))
        assertFalse(vm.contains("sendPasswordResetEmail("))

        val exporterSrc = resolveRepoFile("app/src/main/java/com/example/util/StatementPdfAndExcelExporter.kt").readText(Charsets.UTF_8)
        assertTrue(exporterSrc.contains("ClipData.newUri("))
        val labExporterSrc = resolveRepoFile("app/src/main/java/com/example/util/FormulationPdfExporter.kt").readText(Charsets.UTF_8)
        assertTrue(labExporterSrc.contains("ClipData.newUri("))
        val updateMgrSrc = resolveRepoFile("app/src/main/java/com/example/util/UpdateManager.kt").readText(Charsets.UTF_8)
        assertTrue(updateMgrSrc.contains("ClipData.newUri("))
    }

    @Test
    fun `verifySystemManagerPassword authenticates active non-scoped managers and rejects invalid inputs`(): Unit = runBlocking {
        val database = createInMemoryDb()
        val dao = database.pmpDao()
        val repo = PmpRepository(dao, database)

        // Inactive admin must never verify
        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-INACTIVE",
                fullName = "Inactive Admin",
                username = "inactive_admin",
                pinOrPassword = "9999",
                role = "المدير العام",
                branch = "كل الفروع (السودان ومصر)",
                permissions = "",
                serverSyncToken = "SYNC-INA",
                active = false
            )
        )

        // Branch-scoped administrator must not authorize cluster-wide server wipe
        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-BRANCH-ADM",
                fullName = "Branch Supervisor",
                username = "branch_admin",
                pinOrPassword = "7777",
                role = "مدير فرع بورتسودان",
                branch = "بورتسودان",
                permissions = "المبيعات,المخازن",
                serverSyncToken = "SYNC-BRA",
                active = true
            )
        )

        // Active global System Manager
        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-ADMIN",
                fullName = "المدير العام",
                username = "admin",
                pinOrPassword = "1234",
                role = "مدير النظام",
                branch = "كل الفروع (السودان ومصر)",
                permissions = "",
                serverSyncToken = "SYNC-ADM",
                active = true
            )
        )

        assertTrue(repo.verifySystemManagerPassword("   ").isFailure)
        assertTrue(repo.verifySystemManagerPassword("9999").isFailure)
        assertTrue(repo.verifySystemManagerPassword("7777").isFailure)
        assertTrue(repo.verifySystemManagerPassword("wrong_pass").isFailure)

        // Arabic-Indic numerals must verify and upgrade plaintext to PBKDF2 transparently
        val okRes = repo.verifySystemManagerPassword("١٢٣٤")
        assertTrue("Active system manager PIN with Arabic numerals should verify", okRes.isSuccess)
        assertEquals("USR-ADMIN", okRes.getOrThrow().userCode)
        assertTrue(okRes.getOrThrow().pinOrPassword.startsWith("pbkdf2\$sha256\$"))
    }

    @Test
    fun `server wipe dialog, cloud wipe auth guards, and parallel sync optimizations are enforced`() {
        val wipeDialogSrc = resolveRepoFile("app/src/main/java/com/example/ui/components/TransactionDiagnosticsDialog.kt").readText(Charsets.UTF_8)
        assertTrue(wipeDialogSrc.contains("var isProcessing by remember"))
        assertTrue(wipeDialogSrc.contains("isPassword = true"))
        assertTrue(wipeDialogSrc.contains("verticalScroll(rememberScrollState())"))
        assertTrue(wipeDialogSrc.contains("testTag(\"server_wipe_error_banner\")"))

        val cloudErp = resolveRepoFile("app/src/main/java/com/example/data/remote/CloudErpSyncRepository.kt").readText(Charsets.UTF_8)
        val wipeStart = cloudErp.indexOf("suspend fun wipeAllServerClusterDataAndResetFresh(")
        assertTrue(wipeStart >= 0)
        val wipeSlice = cloudErp.substring(wipeStart, minOf(cloudErp.length, wipeStart + 5000))
        assertTrue("wipe must require ADMIN role on server", wipeSlice.contains("memberAccess.roleKey != \"ADMIN\""))
        assertTrue("wipe must read/write via Source.SERVER", wipeSlice.contains("get(Source.SERVER)"))
        assertFalse("wipe must not write illegal root system_metadata", wipeSlice.contains("firestore.collection(\"system_metadata\")"))
        assertFalse("wipe must not delete immutable movements collection", wipeSlice.contains("\"movements\","))
        assertFalse("wipe must not delete immutable transfers collection", wipeSlice.contains("\"transfers\","))
        assertFalse("wipe must not delete immutable audit_logs collection", wipeSlice.contains("\"audit_logs\","))

        val vmSrc = resolveRepoFile("app/src/main/java/com/example/ui/viewmodel/PmpViewModel.kt").readText(Charsets.UTF_8)
        assertTrue(vmSrc.contains("private var manualSyncJob: Job? = null"))
        assertTrue(vmSrc.contains("pullAndMergeUsersFirst = true"))
        assertTrue(vmSrc.contains("manualSyncJob?.cancel()"))
    }

    @Test
    fun `direct credential login removes forced Google linking and enforces strict Google Sign-In whitelist`() = runBlocking {
        val exDefault = com.example.data.remote.CloudAuthRequiredException("Cloud session unavailable")
        assertFalse(exDefault.requiresAccountSwitch)
        val exSwitch = com.example.data.remote.CloudAuthRequiredException("Unauthorized account", requiresAccountSwitch = true)
        assertTrue(exSwitch.requiresAccountSwitch)

        val cloudErp = resolveRepoFile("app/src/main/java/com/example/data/remote/CloudErpSyncRepository.kt").readText(Charsets.UTF_8)
        assertTrue(cloudErp.contains("suspend fun verifyWhitelistedGoogleUserInCloud("))
        assertFalse(
            "First-user admin self-promotion bypass must be removed",
            cloudErp.contains("ownerConfirmedMissing && !existingAccess.exists")
        )
        val findFnStart = cloudErp.indexOf("suspend fun findAndAuthenticateUserInCloud(")
        assertTrue(findFnStart >= 0)
        val findFnSlice = cloudErp.substring(findFnStart, minOf(cloudErp.length, findFnStart + 6500))
        assertTrue(findFnSlice.contains("clusterCode: String = DEFAULT_CLUSTER"))
        assertTrue(findFnSlice.contains("throw CloudAuthRequiredException("))
        assertTrue(findFnSlice.contains("if (doc.getBoolean(\"deleted\") == true) return false"))
        assertTrue(findFnSlice.contains("DeletedAccountsRegistry.isDeleted(code, uname, email)"))
        assertTrue(findFnSlice.contains("if (isPrivilegedReader)"))
        assertTrue(findFnSlice.contains("get(Source.SERVER)"))

        val vmSrc = resolveRepoFile("app/src/main/java/com/example/ui/viewmodel/PmpViewModel.kt").readText(Charsets.UTF_8)
        assertFalse("Forced Google link callback must be removed from loginWithCredentials", vmSrc.contains("onGoogleCloudLinkRequired"))
        assertFalse("Forced Google link helper must be removed", vmSrc.contains("fun linkGoogleAccountAndResumeCredentialLogin("))
        assertTrue(vmSrc.contains("cloudErpSyncRepo.verifyWhitelistedGoogleUserInCloud("))
        assertTrue(vmSrc.contains("is GoogleSignInBindingResult.RejectedUnregistered ->"))

        val loginSrc = resolveRepoFile("app/src/main/java/com/example/ui/screens/LoginScreen.kt").readText(Charsets.UTF_8)
        assertFalse(loginSrc.contains("cloud_link_status_chip"))
        assertFalse(loginSrc.contains("google_link_required_banner"))
        assertFalse(loginSrc.contains("link_google_and_continue_button"))
        assertFalse(loginSrc.contains("جهاز جديد؟ اربط بـ Google"))
        assertTrue(loginSrc.contains("testTag(\"google_sign_in_button\")"))
        assertTrue(loginSrc.contains("signOutFromFirebaseAndCredentials("))

        val rulesSrc = resolveRepoFile("firestore.rules").readText(Charsets.UTF_8)
        assertFalse(
            "Unprivileged pre-owner lock self-promotion loophole must not exist in firestore.rules",
            rulesSrc.contains("!exists(ownerLockPath(clusterCode))")
        )
        assertTrue(rulesSrc.contains("function canWritePrivilegedLinkedRole("))
        assertTrue(rulesSrc.contains("isPrivilegedArabicOrEnRole(data.role)"))

        // Verify employee account synced into Room authenticates cleanly via username/email + PIN
        val database = createInMemoryDb()
        val dao = database.pmpDao()
        val repo = PmpRepository(dao, database)
        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-EMP-2",
                fullName = "أحمد صالح",
                username = "ahmed",
                phoneOrEmail = "ahmed@pmp-paints.com",
                pinOrPassword = com.example.util.PasswordSecurityUtil.hashPassword("4321"),
                role = "محاسب",
                branch = "الخرطوم",
                permissions = "الخزن,المبيعات",
                serverSyncToken = "SYNC-EMP-2",
                active = true,
                syncStatus = "SYNCED"
            )
        )
        val authRes = repo.authenticateUserCredentials("ahmed", "4321")
        assertTrue("Synced employee account should authenticate cleanly", authRes.isSuccess)
        assertEquals("USR-EMP-2", authRes.getOrThrow().userCode)
    }

    @Test
    fun `bindFirebaseUserSession matches seeded USR-PMP-001 only when owner email is verified`(): Unit = runBlocking {
        val database = createInMemoryDb()
        val dao = database.pmpDao()
        val repo = PmpRepository(dao, database)

        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-PMP-001",
                fullName = "الإدارة العامة",
                username = "admin",
                phoneOrEmail = "admin@pmp-paints.com",
                pinOrPassword = com.example.util.PasswordSecurityUtil.hashPassword("9876"),
                role = "مدير النظام",
                branch = "كل الفروع (السودان ومصر)",
                permissions = "الخزن,التحويلات,المبيعات,المخازن,المصنع,الأسعار,التقارير,تصدير PDF,المستخدمين,الإعدادات",
                serverSyncToken = "SYNC-PMP-HQ-001",
                remoteServerId = "SYNC-NODE-HQ01",
                syncStatus = "APPROVED_BY_MANAGER",
                active = true
            )
        )

        val unverified = repo.bindFirebaseUserSession(
            uid = "owner-uid-001",
            email = "oaw7ab@gmail.com",
            displayName = "Owner",
            isEmailVerified = false
        )
        assertTrue("Unverified email must NOT bind to seeded USR-PMP-001", unverified is GoogleSignInBindingResult.RejectedUnregistered)

        val verified = repo.bindFirebaseUserSession(
            uid = "owner-uid-001",
            email = "oaw7ab@gmail.com",
            displayName = "Owner",
            isEmailVerified = true
        )
        assertTrue("Verified bootstrap owner email must bind cleanly to seeded USR-PMP-001", verified is GoogleSignInBindingResult.Approved)
        assertEquals("USR-PMP-001", (verified as GoogleSignInBindingResult.Approved).account.userCode)
    }
}



