package com.example

import com.example.data.local.MovementEntity
import com.example.util.AuthErrorHandler
import com.example.util.PasswordSecurityUtil
import com.example.util.TreasuryBalanceNormalizer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LoginCredentialsFixTest {

    @Test
    fun arabicIndicDigitsAndBiDiMarksVerifyAgainstStoredPassword() {
        val pbkdf2Hash = PasswordSecurityUtil.hashPassword("1234")
        val legacyHash = PasswordSecurityUtil.legacySha256Hash("1234")

        // Arabic-Indic numerals with surrounding BiDi marks & whitespace
        assertTrue(PasswordSecurityUtil.verifyPassword(" \u200F١٢٣٤\u200E ", pbkdf2Hash))
        assertTrue(PasswordSecurityUtil.verifyPassword("١٢٣٤", legacyHash))
        assertTrue(PasswordSecurityUtil.verifyPassword("١٢٣٤", "1234"))

        // Persian digits
        assertTrue(PasswordSecurityUtil.verifyPassword("۱۲۳۴", pbkdf2Hash))

        // Wrong PIN still strictly fails
        assertFalse(PasswordSecurityUtil.verifyPassword("١٢٣٥", pbkdf2Hash))
    }

    @Test
    fun identitiesMatchHandlesCaseWhitespaceArabicDigitsAndPhones() {
        assertTrue(PasswordSecurityUtil.identitiesMatch("  ADMIN  ", "admin"))
        assertTrue(PasswordSecurityUtil.identitiesMatch("usr-pmp-٠٠١", "USR-PMP-001"))
        assertTrue(PasswordSecurityUtil.identitiesMatch("\u200Fadmin@pmp-paints.com\uFEFF", "admin@pmp-paints.com"))
        assertTrue(PasswordSecurityUtil.identitiesMatch("+249 912-345-678", "0912345678"))
        assertTrue(PasswordSecurityUtil.identitiesMatch("٠٠٢٤٩٩١٢٣٤٥٦٧٨", "0912345678"))
        assertFalse(PasswordSecurityUtil.identitiesMatch("sudan_acc", "admin"))
    }

    @Test
    fun authErrorHandlerTranslatesInvalidApiKeyErrorToArabic() {
        val msg = AuthErrorHandler.getReadableErrorMessage(
            Exception("API key not valid. Please pass a valid API key.")
        )
        assertTrue("Expected Arabic API key message, got: $msg", msg.contains("Firebase API"))
        assertFalse("Should not leak raw English API key error", msg.contains("Please pass a valid API key"))
    }

    @Test
    fun localDemoSeedMovementsAreExcludedFromCloudPush() {
        val demoSeed = MovementEntity(
            id = 1L,
            txDate = "2026-10-20",
            cashbox = "خزنة السودان",
            currency = "SDG",
            direction = "وارد",
            amount = 45000000.0,
            description = "رصيد افتتاحي الخزنة",
            reference = "OP-SDG-01",
            cloudDocId = "",
            syncUuid = ""
        )
        val realUserMovement = MovementEntity(
            id = 2L,
            txDate = "2026-11-20",
            cashbox = "خزنة السودان",
            currency = "SDG",
            direction = "وارد",
            amount = 500000.0,
            description = "تحصيل مبيعات",
            reference = "REC-1001",
            cloudDocId = "MOV-1700000000-abcd1234",
            syncUuid = "uuid-real-1"
        )
        assertTrue(TreasuryBalanceNormalizer.isLocalDemoSeedMovement(demoSeed))
        assertFalse(TreasuryBalanceNormalizer.isLocalDemoSeedMovement(realUserMovement))
        assertEquals("SDG", TreasuryBalanceNormalizer.resolveCanonicalCurrency("سوداني", "خزنة السودان"))
    }

    @Test
    fun cloudSyncRepositoryDoesNotFallbackBlankPasswordsTo1234OrDeleteDuringPull() {
        val candidates = listOf(
            java.io.File("app/src/main/java/com/example/data/remote/CloudErpSyncRepository.kt"),
            java.io.File("../app/src/main/java/com/example/data/remote/CloudErpSyncRepository.kt")
        )
        val cloudFile = candidates.firstOrNull { it.exists() }
            ?: error("Could not locate CloudErpSyncRepository.kt")
        val content = cloudFile.readText(Charsets.UTF_8)

        assertFalse(
            "findAndAuthenticateUserInCloud must not default missing server password to 1234",
            content.contains("?: \"1234\"")
        )
        val pullIdx = content.indexOf("private suspend fun internalPullAndMergeCloudUsers(")
        assertTrue(pullIdx >= 0)
        val pullSlice = content.substring(pullIdx, minOf(content.length, pullIdx + 3500))
        assertFalse(
            "Pull loop must not proactively delete Firestore documents based on local tombstone",
            pullSlice.contains("doc.reference.delete()")
        )
    }

    @Test
    fun cloudAccountLookupMatchesAuthEmailUsesSafeStringAndPropagatesTransientErrors() {
        val candidates = listOf(
            java.io.File("app/src/main/java/com/example/data/remote/CloudErpSyncRepository.kt"),
            java.io.File("../app/src/main/java/com/example/data/remote/CloudErpSyncRepository.kt")
        )
        val cloudFile = candidates.firstOrNull { it.exists() }
            ?: error("Could not locate CloudErpSyncRepository.kt")
        val cloudSrc = cloudFile.readText(Charsets.UTF_8)
        val findStart = cloudSrc.indexOf("suspend fun findAndAuthenticateUserInCloud(")
        assertTrue(findStart >= 0)
        val findSlice = cloudSrc.substring(findStart, minOf(cloudSrc.length, findStart + 10000))

        assertTrue("Must match authEmail in docMatchesIdentity", findSlice.contains("doc.safeString(\"authEmail\")"))
        assertTrue("Must match doc.id in docMatchesIdentity", findSlice.contains("identitiesMatch(cleanIdentity, doc.id)"))
        assertTrue("Must use safeString for pinOrPassword", findSlice.contains("safeString(\"pinOrPassword\")"))
        assertTrue("Must validate authorized directory/member lookup", findSlice.contains("authorizedDirectDocMatches("))
        assertTrue("Must capture transient Firestore errors across lookups", findSlice.contains("captureTransientError(err)"))

        val vmCandidates = listOf(
            java.io.File("app/src/main/java/com/example/ui/viewmodel/PmpViewModel.kt"),
            java.io.File("../app/src/main/java/com/example/ui/viewmodel/PmpViewModel.kt")
        )
        val vmSrc = vmCandidates.firstOrNull { it.exists() }?.readText(Charsets.UTF_8)
            ?: error("Could not locate PmpViewModel.kt")
        val checkStart = vmSrc.indexOf("fun checkPendingAccountApprovalAndLogin(")
        assertTrue(checkStart >= 0)
        val checkSlice = vmSrc.substring(checkStart, minOf(vmSrc.length, checkStart + 2600))
        assertTrue("checkPendingAccountApprovalAndLogin must pass clusterCode", checkSlice.contains("clusterCode = serverClusterCode.value"))

        val rulesCandidates = listOf(
            java.io.File("firestore.rules"),
            java.io.File("../firestore.rules")
        )
        val rulesSrc = rulesCandidates.firstOrNull { it.exists() }?.readText(Charsets.UTF_8)
            ?: error("Could not locate firestore.rules")
        assertTrue("isValidUserAccountDoc must allow authEmail", rulesSrc.contains("optStr(d, 'authEmail', 160)"))
        assertTrue(
            "canGetUserAccount must allow verified email match against authEmail",
            rulesSrc.contains("hasVerifiedEmail() && ('authEmail' in resource.data)")
        )
    }
}
