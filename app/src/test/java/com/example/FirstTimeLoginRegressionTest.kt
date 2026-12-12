package com.example

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.DeletedAccountsRegistry
import com.example.data.local.DeletedRecordsRegistry
import com.example.data.local.PmpDatabase
import com.example.data.local.UserAccountEntity
import com.example.data.remote.CloudErpSyncRepository
import com.example.data.repository.GoogleSignInBindingResult
import com.example.data.repository.PmpRepository
import com.example.util.PasswordSecurityUtil
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class FirstTimeLoginRegressionTest {

    private var db: PmpDatabase? = null

    @Before
    fun setUp() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        File(context.filesDir, "pmp_deleted_accounts.json").delete()
        DeletedAccountsRegistry.init(context)
        DeletedRecordsRegistry.resetForTesting()
    }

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
    fun `isGenuineFirebaseUid filters placeholder sync IDs and accepts real Firebase UIDs`() {
        assertFalse(CloudErpSyncRepository.isGenuineFirebaseUid(null))
        assertFalse(CloudErpSyncRepository.isGenuineFirebaseUid(""))
        assertFalse(CloudErpSyncRepository.isGenuineFirebaseUid("   "))
        assertFalse(CloudErpSyncRepository.isGenuineFirebaseUid("SYNC-NODE-HQ01"))
        assertFalse(CloudErpSyncRepository.isGenuineFirebaseUid("SRV-NODE-SD02"))
        assertFalse(CloudErpSyncRepository.isGenuineFirebaseUid("CLOUD-12345678901234567890"))
        assertFalse(CloudErpSyncRepository.isGenuineFirebaseUid("SRV-12345678901234567890"))
        assertFalse(CloudErpSyncRepository.isGenuineFirebaseUid("SYNC-12345678901234567890"))
        assertFalse(CloudErpSyncRepository.isGenuineFirebaseUid("USR-12345678901234567890"))
        assertFalse(CloudErpSyncRepository.isGenuineFirebaseUid("REQ-12345678901234567890"))
        assertFalse(CloudErpSyncRepository.isGenuineFirebaseUid("shortUid12345"))

        assertTrue(CloudErpSyncRepository.isGenuineFirebaseUid("AbCdEfGhIjKlMnOpQrStUvWxYz12"))
        assertTrue(CloudErpSyncRepository.isGenuineFirebaseUid("9xK2mP7qR4sT8vW1yZ3aB6cD"))
    }

    @Test
    fun `bindFirebaseUserSession binds verified serverVerifiedAccountCode for phone and corporate aliases`(): Unit = runBlocking {
        val database = createInMemoryDb()
        val dao = database.pmpDao()
        val repo = PmpRepository(dao, database)

        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-CSH-09",
                fullName = "سلمى أمينة الصندوق",
                username = "salma_cashier",
                phoneOrEmail = "0912345678",
                pinOrPassword = PasswordSecurityUtil.hashPassword("2580"),
                role = "محاسب خزنة",
                branch = "الخرطوم",
                permissions = "الخزن,المبيعات",
                serverSyncToken = "SYNC-CSH-09",
                remoteServerId = "SYNC-NODE-SD02",
                syncStatus = "APPROVED_BY_MANAGER",
                active = true
            )
        )
        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-ACC-10",
                fullName = "أحمد المحاسب",
                username = "ahmed_acc",
                phoneOrEmail = "ahmed@pmp-paints.com",
                pinOrPassword = PasswordSecurityUtil.hashPassword("3690"),
                role = "محاسب عام",
                branch = "بورتسودان",
                permissions = "المحاسبة,الخزن,التقارير",
                serverSyncToken = "SYNC-ACC-10",
                remoteServerId = "OtherGenuineFirebaseUid12345678",
                syncStatus = "APPROVED_BY_MANAGER",
                active = true
            )
        )
        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-DIS-11",
                fullName = "حساب موقوف",
                username = "disabled_emp",
                phoneOrEmail = "disabled@pmp-paints.com",
                pinOrPassword = PasswordSecurityUtil.hashPassword("1111"),
                role = "مندوب مبيعات",
                branch = "الخرطوم",
                permissions = "المبيعات",
                serverSyncToken = "SYNC-DIS-11",
                remoteServerId = "",
                syncStatus = "APPROVED_BY_MANAGER",
                active = false
            )
        )
        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-PND-12",
                fullName = "حساب قيد الموافقة",
                username = "pending_emp",
                phoneOrEmail = "pending@pmp-paints.com",
                pinOrPassword = PasswordSecurityUtil.hashPassword("2222"),
                role = "مندوب مبيعات",
                branch = "الخرطوم",
                permissions = "المبيعات",
                serverSyncToken = "SYNC-PND-12",
                remoteServerId = "",
                syncStatus = "PENDING_MANAGER_APPROVAL",
                active = true
            )
        )
        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-DEL-13",
                fullName = "حساب محذوف",
                username = "deleted_emp",
                phoneOrEmail = "deleted@pmp-paints.com",
                pinOrPassword = PasswordSecurityUtil.hashPassword("3333"),
                role = "مندوب مبيعات",
                branch = "الخرطوم",
                permissions = "المبيعات",
                serverSyncToken = "SYNC-DEL-13",
                remoteServerId = "",
                syncStatus = "APPROVED_BY_MANAGER",
                active = true
            )
        )
        DeletedAccountsRegistry.registerDeleted("USR-DEL-13", "deleted_emp", "deleted@pmp-paints.com", "admin")

        // Phone-only account MUST bind over SYNC-NODE-* placeholder when email is verified and code is server-verified
        val salmaApproved = repo.bindFirebaseUserSession(
            uid = "SalmaRealFirebaseUid12345678",
            email = "salma.personal@gmail.com",
            displayName = "Salma",
            isEmailVerified = true,
            serverVerifiedAccountCode = "USR-CSH-09"
        )
        assertTrue(salmaApproved is GoogleSignInBindingResult.Approved)
        assertEquals("USR-CSH-09", (salmaApproved as GoogleSignInBindingResult.Approved).account.userCode)

        // Unverified email MUST NOT bind even when serverVerifiedAccountCode is supplied
        val salmaUnverified = repo.bindFirebaseUserSession(
            uid = "SalmaRealFirebaseUid12345678",
            email = "salma.personal@gmail.com",
            displayName = "Salma",
            isEmailVerified = false,
            serverVerifiedAccountCode = "USR-CSH-09"
        )
        assertTrue(salmaUnverified is GoogleSignInBindingResult.RejectedUnregistered)

        // Account already bound to a different genuine Firebase UID MUST resist hijacking from another email
        val ahmedHijack = repo.bindFirebaseUserSession(
            uid = "AttackerFirebaseUid9876543210",
            email = "attacker.other@gmail.com",
            displayName = "Attacker",
            isEmailVerified = true,
            serverVerifiedAccountCode = "USR-ACC-10"
        )
        assertTrue(ahmedHijack is GoogleSignInBindingResult.RejectedUnregistered)

        // Disabled, pending, and deleted accounts MUST be rejected even with serverVerifiedAccountCode
        assertTrue(
            repo.bindFirebaseUserSession(
                uid = "DisabledUid123456789012345678",
                email = "disabled.personal@gmail.com",
                displayName = "Disabled",
                isEmailVerified = true,
                serverVerifiedAccountCode = "USR-DIS-11"
            ) is GoogleSignInBindingResult.RejectedUnregistered
        )
        assertTrue(
            repo.bindFirebaseUserSession(
                uid = "PendingUid1234567890123456789",
                email = "pending.personal@gmail.com",
                displayName = "Pending",
                isEmailVerified = true,
                serverVerifiedAccountCode = "USR-PND-12"
            ) is GoogleSignInBindingResult.RejectedUnregistered
        )
        assertTrue(
            repo.bindFirebaseUserSession(
                uid = "DeletedUid1234567890123456789",
                email = "deleted.personal@gmail.com",
                displayName = "Deleted",
                isEmailVerified = true,
                serverVerifiedAccountCode = "USR-DEL-13"
            ) is GoogleSignInBindingResult.RejectedUnregistered
        )
    }

    @Test
    fun `multi-user credential switching isolates CEO, Accountant, Cashier and rejects disabled or invalid`(): Unit = runBlocking {
        val database = createInMemoryDb()
        val dao = database.pmpDao()
        val repo = PmpRepository(dao, database)

        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-PMP-001",
                fullName = "المدير العام",
                username = "admin",
                phoneOrEmail = "admin@pmp-paints.com",
                pinOrPassword = PasswordSecurityUtil.hashPassword("9988"),
                role = "مدير النظام",
                branch = "كل الفروع (السودان ومصر)",
                permissions = "الخزن,المبيعات,المستخدمين,الإعدادات",
                serverSyncToken = "SYNC-HQ-1",
                active = true
            )
        )
        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-ACC-2",
                fullName = "محاسب الفرع",
                username = "acc_sd",
                phoneOrEmail = "acc@pmp-paints.com",
                pinOrPassword = PasswordSecurityUtil.hashPassword("5544"),
                role = "محاسب عام",
                branch = "الخرطوم",
                permissions = "المحاسبة,الخزن",
                serverSyncToken = "SYNC-ACC-2",
                active = true
            )
        )
        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-EMP-3",
                fullName = "أمين الصندوق",
                username = "cashier_sd",
                phoneOrEmail = "0911223344",
                pinOrPassword = PasswordSecurityUtil.hashPassword("7766"),
                role = "محاسب خزنة",
                branch = "الخرطوم",
                permissions = "الخزن,المبيعات",
                serverSyncToken = "SYNC-EMP-3",
                active = true
            )
        )
        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-OFF-4",
                fullName = "موقوف",
                username = "blocked_user",
                phoneOrEmail = "blocked@pmp-paints.com",
                pinOrPassword = PasswordSecurityUtil.hashPassword("1234"),
                role = "موظف",
                branch = "الخرطوم",
                permissions = "المبيعات",
                serverSyncToken = "SYNC-OFF-4",
                active = false
            )
        )

        val ceo = repo.authenticateUserCredentials("admin", "9988")
        assertTrue(ceo.isSuccess)
        assertEquals("USR-PMP-001", ceo.getOrThrow().userCode)

        val accountant = repo.authenticateUserCredentials("acc_sd", "5544")
        assertTrue(accountant.isSuccess)
        assertEquals("USR-ACC-2", accountant.getOrThrow().userCode)

        val cashier = repo.authenticateUserCredentials("cashier_sd", "7766")
        assertTrue(cashier.isSuccess)
        assertEquals("USR-EMP-3", cashier.getOrThrow().userCode)

        assertTrue(repo.authenticateUserCredentials("blocked_user", "1234").isFailure)
        assertTrue(repo.authenticateUserCredentials("cashier_sd", "0000").isFailure)
        assertTrue(repo.authenticateUserCredentials("nonexistent_user", "9988").isFailure)
    }

    @Test
    fun `first-time login architectural guards stay consistent across Android, Web, and Firestore rules`() {
        val cloudErp = resolveRepoFile("app/src/main/java/com/example/data/remote/CloudErpSyncRepository.kt").readText(Charsets.UTF_8)
        val verifyStart = cloudErp.indexOf("suspend fun verifyWhitelistedGoogleUserInCloud(")
        val verifyEnd = cloudErp.indexOf("suspend fun pullSingleUserAccountFromCloud(", verifyStart)
        assertTrue(verifyStart >= 0 && verifyEnd > verifyStart)
        val verifySlice = cloudErp.substring(verifyStart, verifyEnd)
        val claimIdx = verifySlice.indexOf("ensureOwnClusterMemberRegistration(")
        val userReadIdx = verifySlice.indexOf("cRef.collection(\"user_accounts\").document(")
        assertTrue("claim cluster_members must run before reading user_accounts/{userCode}", claimIdx in 0 until userReadIdx)
        assertTrue(verifySlice.contains("docIsCorporateOrPhone"))

        val sessionMgr = resolveRepoFile("app/src/main/java/com/example/util/UserSessionManager.kt").readText(Charsets.UTF_8)
        val fetchStart = sessionMgr.indexOf("suspend fun fetchAndSyncUserProfileFromFirestore(")
        assertTrue(fetchStart >= 0)
        val fetchSlice = sessionMgr.substring(fetchStart)
        val memberIdx = fetchSlice.indexOf("cluster_members")
        val legacyIdx = fetchSlice.indexOf("collection(\"linked_accounts\")")
        assertTrue("UserSessionManager must resolve cluster_members before legacy linked_accounts", memberIdx in 0 until legacyIdx)

        val loginScreen = resolveRepoFile("app/src/main/java/com/example/ui/screens/LoginScreen.kt").readText(Charsets.UTF_8)
        assertTrue(loginScreen.contains("fun Context.findActivityOrNull()"))
        assertTrue(loginScreen.contains("UserSessionManager.suppressDestructiveResetOnSwitch = true"))

        val webAccSvc = resolveRepoFile("web/src/services/AccountService.ts").readText(Charsets.UTF_8)
        assertTrue(webAccSvc.contains("fullName"))
        assertTrue(webAccSvc.contains("username"))

        val rules = resolveRepoFile("firestore.rules").readText(Charsets.UTF_8)
        val edRuleStart = rules.indexOf("function isValidEmailDirectoryWrite()")
        assertTrue(edRuleStart >= 0)
        val edRuleSlice = rules.substring(edRuleStart, minOf(rules.length, edRuleStart + 600))
        assertTrue(edRuleSlice.contains("optStr(d, 'fullName', 160)"))

        // Prohibited Firebase auth flows must remain absent from app/src/main
        val mainDir = resolveRepoFile("app/src/main")
        val forbiddenHits = mainDir.walkTopDown()
            .filter { it.isFile && (it.extension == "kt" || it.extension == "java") }
            .filter { file ->
                val text = file.readText(Charsets.UTF_8)
                text.contains("signInAnonymously") ||
                    text.contains("signInWithEmailAndPassword") ||
                    text.contains("createUserWithEmailAndPassword")
            }
            .map { it.path }
            .toList()
        assertTrue("Forbidden auth calls found in app/src/main: $forbiddenHits", forbiddenHits.isEmpty())
    }
}
