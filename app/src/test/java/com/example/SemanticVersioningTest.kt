package com.example

import com.example.core.architecture.PmpAppVersionContract
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class SemanticVersioningTest {

    @Test
    fun testBase10RolloverTransitions() {
        assertEquals("v0.0.2", PmpAppVersionContract.nextVersionName("v0.0.1"))
        assertEquals("v0.0.3", PmpAppVersionContract.nextVersionName("v0.0.2"))
        assertEquals("v0.1.0", PmpAppVersionContract.nextVersionName("v0.0.9"))
        assertEquals("v0.2.0", PmpAppVersionContract.nextVersionName("v0.1.9"))
        assertEquals("v1.0.0", PmpAppVersionContract.nextVersionName("v0.9.9"))
        assertEquals("v1.1.0", PmpAppVersionContract.nextVersionName("v1.0.9"))
        assertEquals("v2.0.0", PmpAppVersionContract.nextVersionName("v1.9.9"))
    }

    @Test
    fun testPrefixNormalizationAndNoDoubleV() {
        assertEquals("v0.0.2", PmpAppVersionContract.nextVersionName("0.0.1"))
        assertEquals("v0.0.2", PmpAppVersionContract.formatVersionName("0.0.2"))
        assertEquals("v0.0.2", PmpAppVersionContract.formatVersionName("v0.0.2"))
        assertEquals("v0.0.2", PmpAppVersionContract.formatVersionName("vv0.0.2"))
        assertEquals("v0.0.2", PmpAppVersionContract.formatVersionName("VV0.0.2"))
        assertEquals("0.0.2", PmpAppVersionContract.stripVersionPrefix("vv0.0.2"))
        assertEquals("v0.0.1", PmpAppVersionContract.formatVersionName("  v0.0.1  "))
    }

    @Test
    fun testParseSemanticVersionHandlesThreePartAndLegacyTwoPart() {
        val threePart = PmpAppVersionContract.parseSemanticVersion("v1.2.9")
        assertEquals(1, threePart.major)
        assertEquals(2, threePart.minor)
        assertEquals(9, threePart.patch)
        assertEquals("v1.2.9", threePart.formatPrefixed())
        assertEquals("v1.3.0", threePart.nextBase10Version().formatPrefixed())

        val twoPart = PmpAppVersionContract.parseSemanticVersion("v4.2")
        assertEquals(4, twoPart.major)
        assertEquals(2, twoPart.minor)
        assertEquals(0, twoPart.patch)
        assertEquals("v4.2.1", twoPart.nextBase10Version().formatPrefixed())
    }

    @Test
    fun testMonotonicVersionCodeAndRollbackPrevention() {
        assertEquals(23, PmpAppVersionContract.nextVersionCode(22))
        assertEquals(26, PmpAppVersionContract.nextVersionCode(currentVersionCode = 22, highestPublishedVersionCode = 25))

        // Valid forward release transition
        assertTrue(
            PmpAppVersionContract.isValidReleaseTransition(
                currentVersionCode = 22,
                currentVersionName = "v0.0.1",
                nextVersionCode = 23,
                nextVersionName = "v0.0.2"
            )
        )

        // Duplicate versionCode rejected
        assertFalse(
            PmpAppVersionContract.isValidReleaseTransition(
                currentVersionCode = 22,
                currentVersionName = "v0.0.1",
                nextVersionCode = 22,
                nextVersionName = "v0.0.2"
            )
        )

        // VersionCode rollback rejected
        assertFalse(
            PmpAppVersionContract.isValidReleaseTransition(
                currentVersionCode = 22,
                currentVersionName = "v0.0.1",
                nextVersionCode = 21,
                nextVersionName = "v0.0.2"
            )
        )

        // Duplicate or rollback versionName rejected
        assertFalse(
            PmpAppVersionContract.isValidReleaseTransition(
                currentVersionCode = 22,
                currentVersionName = "v0.0.2",
                nextVersionCode = 23,
                nextVersionName = "v0.0.2"
            )
        )
        assertFalse(
            PmpAppVersionContract.isValidReleaseTransition(
                currentVersionCode = 22,
                currentVersionName = "v0.1.0",
                nextVersionCode = 23,
                nextVersionName = "v0.0.9"
            )
        )
    }

    @Test
    fun testIsRemoteUpdateNewerPrioritizesVersionCode() {
        assertTrue(
            PmpAppVersionContract.isRemoteUpdateNewer(
                installedVersionCode = 22,
                installedVersionName = "v0.0.1",
                remoteVersionCode = 23,
                remoteVersionName = "v0.0.2"
            )
        )
        assertFalse(
            "Older versionCode must never be offered as an update even with higher versionName",
            PmpAppVersionContract.isRemoteUpdateNewer(
                installedVersionCode = 22,
                installedVersionName = "v0.0.1",
                remoteVersionCode = 21,
                remoteVersionName = "v9.9.9"
            )
        )
        assertFalse(
            "Same versionCode and versionName must not trigger update",
            PmpAppVersionContract.isRemoteUpdateNewer(
                installedVersionCode = 22,
                installedVersionName = "v0.0.1",
                remoteVersionCode = 22,
                remoteVersionName = "v0.0.1"
            )
        )
    }

    @Test
    fun testBuildConfigVersionFormatAndWorkflowIntegration() {
        assertTrue(
            "BuildConfig.VERSION_NAME (${BuildConfig.VERSION_NAME}) must match vMAJOR.MINOR.PATCH",
            Regex("""^v\d+\.\d+\.\d+$""").matches(BuildConfig.VERSION_NAME)
        )
        assertTrue("BuildConfig.VERSION_CODE must be >= 22", BuildConfig.VERSION_CODE >= 22)

        val scriptFile = listOf(
            File("scripts/version_manager.py"),
            File("../scripts/version_manager.py")
        ).firstOrNull { it.exists() }
        assertTrue("scripts/version_manager.py must exist", scriptFile != null)

        val workflowFile = listOf(
            File(".github/workflows/build-release.yml"),
            File("../.github/workflows/build-release.yml")
        ).firstOrNull { it.exists() }
        assertTrue(".github/workflows/build-release.yml must exist", workflowFile != null)
        val workflowText = workflowFile!!.readText(Charsets.UTF_8)
        assertTrue("Workflow must invoke scripts/version_manager.py resolve", workflowText.contains("scripts/version_manager.py resolve"))
        assertTrue("Workflow must persist version via update-gradle", workflowText.contains("scripts/version_manager.py update-gradle"))
        assertTrue("Workflow must use body_path for dynamic release notes", workflowText.contains("body_path: /tmp/release_notes_full.txt"))
        assertTrue("Workflow must skip CI loop on automated bump commit", workflowText.contains("[skip ci]"))
    }
}
