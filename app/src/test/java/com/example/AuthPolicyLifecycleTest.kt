package com.example

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.CustomerEntity
import com.example.data.local.DeletedAccountsRegistry
import com.example.data.local.DeletedRecordsRegistry
import com.example.data.local.PmpDatabase
import com.example.data.local.UserAccountEntity
import com.example.data.remote.CloudErpSyncRepository
import com.example.data.repository.GoogleSignInBindingResult
import com.example.data.repository.PmpRepository
import com.example.util.PasswordSecurityUtil
import kotlinx.coroutines.flow.first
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
class AuthPolicyLifecycleTest {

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
    fun `explicit email and blocked status helpers enforce official policy`() {
        assertTrue(CloudErpSyncRepository.isExplicitEmailAddress("employee@company.com"))
        assertTrue(CloudErpSyncRepository.isExplicitEmailAddress("  Employee.One@gmail.com  "))
        assertFalse(CloudErpSyncRepository.isExplicitEmailAddress("0912345678"))
        assertFalse(CloudErpSyncRepository.isExplicitEmailAddress("ahmed_username"))
        assertFalse(CloudErpSyncRepository.isExplicitEmailAddress("ahmed@"))
        assertFalse(CloudErpSyncRepository.isExplicitEmailAddress("@gmail.com"))
        assertFalse(CloudErpSyncRepository.isExplicitEmailAddress("bad email@gmail.com"))
        assertFalse(CloudErpSyncRepository.isExplicitEmailAddress(""))
        assertFalse(CloudErpSyncRepository.isExplicitEmailAddress(null))

        val blocked = listOf(
            "PENDING_MANAGER_APPROVAL",
            "pending_manager_approval",
            "SUSPENDED",
            "suspended",
            "DISABLED",
            "REJECTED",
            "DELETED"
        )
        for (status in blocked) {
            assertTrue("Expected blocked status: $status", CloudErpSyncRepository.isBlockedAccountStatus(status))
            assertFalse("Blocked status must not pass access check: $status", CloudErpSyncRepository.isAccountApprovedForAccess(true, status, false))
        }
        assertTrue(CloudErpSyncRepository.isAccountApprovedForAccess(true, "APPROVED_BY_MANAGER", false))
        assertTrue(CloudErpSyncRepository.isAccountApprovedForAccess(true, "SYNCED", false))
        assertFalse(CloudErpSyncRepository.isAccountApprovedForAccess(false, "APPROVED_BY_MANAGER", false))
        assertFalse(CloudErpSyncRepository.isAccountApprovedForAccess(true, "APPROVED_BY_MANAGER", true))
    }

    @Test
    fun `complete employee authentication lifecycle preserves company data and blocks revoked states`(): Unit = runBlocking {
        val database = createInMemoryDb()
        val dao = database.pmpDao()
        val repo = PmpRepository(dao, database)

        // Seed existing company record that must survive account switches
        dao.insertCustomer(CustomerEntity(name = "شركة النيل للطلاء"))

        // 1. Newly requested employee starts PENDING_MANAGER_APPROVAL -> must be rejected
        val empId = dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-LIFE-01",
                fullName = "خالد المحاسب",
                username = "khaled_acc",
                phoneOrEmail = "khaled.official@gmail.com",
                pinOrPassword = PasswordSecurityUtil.hashPassword("4455"),
                role = "محاسب عام",
                branch = "فرع السودان (SD-001)",
                permissions = "المحاسبة,الخزن",
                serverSyncToken = "SYNC-LIFE-01",
                remoteServerId = "SYNC-NODE-TMP1",
                syncStatus = "PENDING_MANAGER_APPROVAL",
                active = true
            )
        )
        assertTrue(
            repo.bindFirebaseUserSession(
                uid = "KhaledRealFirebaseUid1234567",
                email = "khaled.official@gmail.com",
                displayName = "Khaled",
                isEmailVerified = true,
                serverVerifiedAccountCode = "USR-LIFE-01"
            ) is GoogleSignInBindingResult.RejectedUnregistered
        )

        // 2. Administrator approves employee -> verified Google email signs in independently without owner account
        val pendingRow = dao.getUserById(empId)!!
        dao.updateUserAccount(pendingRow.copy(syncStatus = "APPROVED_BY_MANAGER", active = true))

        val approved = repo.bindFirebaseUserSession(
            uid = "KhaledRealFirebaseUid1234567",
            email = "khaled.official@gmail.com",
            displayName = "Khaled",
            isEmailVerified = true,
            serverVerifiedAccountCode = "USR-LIFE-01"
        )
        assertTrue(approved is GoogleSignInBindingResult.Approved)
        val approvedAcc = (approved as GoogleSignInBindingResult.Approved).account
        assertEquals("محاسب عام", approvedAcc.role)
        assertEquals("فرع السودان (SD-001)", approvedAcc.branch)
        assertEquals("المحاسبة,الخزن", approvedAcc.permissions)

        // 3. Unverified email or mismatched Google account cannot bind
        assertTrue(
            repo.bindFirebaseUserSession(
                uid = "KhaledRealFirebaseUid1234567",
                email = "khaled.official@gmail.com",
                displayName = "Khaled",
                isEmailVerified = false,
                serverVerifiedAccountCode = "USR-LIFE-01"
            ) is GoogleSignInBindingResult.RejectedUnregistered
        )

        // 4. Switch to a second authorized employee -> company data in Room stays intact
        dao.insertUserAccount(
            UserAccountEntity(
                userCode = "USR-LIFE-02",
                fullName = "سارة المبيعات",
                username = "sara_sales",
                phoneOrEmail = "0912999888",
                pinOrPassword = PasswordSecurityUtil.hashPassword("6677"),
                role = "مندوب مبيعات",
                branch = "بورتسودان",
                permissions = "المبيعات,العملاء",
                serverSyncToken = "SYNC-LIFE-02",
                remoteServerId = "",
                syncStatus = "APPROVED_BY_MANAGER",
                active = true
            )
        )
        // Phone-only account must NOT link without verified server-approved Google mapping
        assertTrue(
            repo.bindFirebaseUserSession(
                uid = "SaraRealFirebaseUid123456789",
                email = "0912999888",
                displayName = "Sara",
                isEmailVerified = true,
                serverVerifiedAccountCode = null
            ) is GoogleSignInBindingResult.RejectedUnregistered
        )
        // With verified admin email_directory mapping (serverVerifiedAccountCode), Sara signs in cleanly
        val saraApproved = repo.bindFirebaseUserSession(
            uid = "SaraRealFirebaseUid123456789",
            email = "sara.company@gmail.com",
            displayName = "Sara",
            isEmailVerified = true,
            serverVerifiedAccountCode = "USR-LIFE-02"
        )
        assertTrue(saraApproved is GoogleSignInBindingResult.Approved)
        assertEquals(1, dao.getAllCustomers().first().size)
        assertEquals("شركة النيل للطلاء", dao.getAllCustomers().first().first().name)

        // 5. Suspended, disabled, rejected, and deleted statuses must all deny access immediately
        for (status in listOf("SUSPENDED", "DISABLED", "REJECTED", "DELETED")) {
            val current = dao.getUserById(empId)!!
            dao.updateUserAccount(current.copy(syncStatus = status, active = true))
            assertTrue(
                "Status $status must be rejected",
                repo.bindFirebaseUserSession(
                    uid = "KhaledRealFirebaseUid1234567",
                    email = "khaled.official@gmail.com",
                    displayName = "Khaled",
                    isEmailVerified = true,
                    serverVerifiedAccountCode = "USR-LIFE-01"
                ) is GoogleSignInBindingResult.RejectedUnregistered
            )
        }

        // Restore status to APPROVED then mark deleted via registry -> must stay blocked
        dao.updateUserAccount(dao.getUserById(empId)!!.copy(syncStatus = "APPROVED_BY_MANAGER", active = true))
        DeletedAccountsRegistry.registerDeleted("USR-LIFE-01", "khaled_acc", "khaled.official@gmail.com", "admin")
        assertTrue(
            repo.bindFirebaseUserSession(
                uid = "KhaledRealFirebaseUid1234567",
                email = "khaled.official@gmail.com",
                displayName = "Khaled",
                isEmailVerified = true,
                serverVerifiedAccountCode = "USR-LIFE-01"
            ) is GoogleSignInBindingResult.RejectedUnregistered
        )

        // 6. UID collision / account takeover check on Sara's account once bound to a genuine UID
        val saraRow = dao.getUserAccountsDirect().first { it.userCode == "USR-LIFE-02" }
        dao.updateUserAccount(saraRow.copy(remoteServerId = "SaraRealFirebaseUid123456789"))
        assertTrue(
            repo.bindFirebaseUserSession(
                uid = "AttackerFirebaseUid999999999",
                email = "attacker@gmail.com",
                displayName = "Attacker",
                isEmailVerified = true,
                serverVerifiedAccountCode = "USR-LIFE-02"
            ) is GoogleSignInBindingResult.RejectedUnregistered
        )
    }

    @Test
    fun `source policy guards prohibit synthetic email_directory aliases and fail closed on unverified emails`() {
        val cloudErp = resolveRepoFile("app/src/main/java/com/example/data/remote/CloudErpSyncRepository.kt").readText(Charsets.UTF_8)
        val syncDirStart = cloudErp.indexOf("suspend fun syncRbacDirectoryForAccount(")
        val syncDirEnd = cloudErp.indexOf("private fun parseClusterMemberAccess(", syncDirStart)
        assertTrue(syncDirStart >= 0 && syncDirEnd > syncDirStart)
        val syncDirSlice = cloudErp.substring(syncDirStart, syncDirEnd)
        assertFalse(
            "syncRbacDirectoryForAccount must not register synthetic resolveCorporateAuthEmail aliases into email_directory",
            syncDirSlice.contains("resolveCorporateAuthEmail(")
        )
        assertTrue(syncDirSlice.contains("isExplicitEmailAddress("))
        assertTrue(syncDirSlice.contains("isAccountApprovedForAccess("))

        val verifyStart = cloudErp.indexOf("suspend fun verifyWhitelistedGoogleUserInCloud(")
        val verifyEnd = cloudErp.indexOf("suspend fun pullSingleUserAccountFromCloud(", verifyStart)
        assertTrue(verifyStart >= 0 && verifyEnd > verifyStart)
        val verifySlice = cloudErp.substring(verifyStart, verifyEnd)
        assertTrue(verifySlice.contains("!isEmailVerified"))
        assertTrue(verifySlice.contains("isBlockedAccountStatus("))

        val vm = resolveRepoFile("app/src/main/java/com/example/ui/viewmodel/PmpViewModel.kt").readText(Charsets.UTF_8)
        val bindStart = vm.indexOf("fun bindFirebaseGoogleUser(")
        assertTrue(bindStart >= 0)
        val bindHeader = vm.substring(bindStart, minOf(vm.length, bindStart + 250))
        assertTrue(
            "bindFirebaseGoogleUser must fail closed with isEmailVerified: Boolean = false",
            bindHeader.contains("isEmailVerified: Boolean = false")
        )

        val sessionMgr = resolveRepoFile("app/src/main/java/com/example/util/UserSessionManager.kt").readText(Charsets.UTF_8)
        assertTrue(sessionMgr.contains("isBlockedAccountStatus("))
        assertTrue(sessionMgr.contains("docLinkedUid != uid"))
    }
}
