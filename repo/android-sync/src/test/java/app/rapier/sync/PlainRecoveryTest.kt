package app.rapier.sync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlainRecoveryTest {
    @Test fun interruptedSignInOffersFinishAndCancel() {
        for (phase in listOf(ProviderCustodyPhase.WAITING, ProviderCustodyPhase.STALE, ProviderCustodyPhase.ISSUING,
                ProviderCustodyPhase.ENROLLING, ProviderCustodyPhase.RECOVERY)) assertEquals(UnfinishedKind.SIGN_IN, PlainRecovery.kind(phase, false))
        assertEquals(UnfinishedKind.SIGN_IN, PlainRecovery.kind(ProviderCustodyPhase.ENROLLED, true))
        assertEquals(UnfinishedKind.SIGN_IN, PlainRecovery.cloudflareKind(CloudflarePhase.WAITING, revoking = false, approved = false))
        assertEquals(UnfinishedKind.SIGN_IN, PlainRecovery.cloudflareKind(CloudflarePhase.ACTIVE, revoking = false, approved = false))
        assertEquals(UnfinishedKind.SIGN_IN, PlainRecovery.workspaceKind("authorizing", approved = false))
        assertEquals(UnfinishedKind.SIGN_IN, PlainRecovery.workspaceKind("signed-in", approved = false))
        val row = PlainRecovery.rows(listOf(Unfinished("dropbox", "c1", UnfinishedKind.SIGN_IN, "Notes"))).single()
        assertEquals("Dropbox sign-in did not finish.", row.words)
        assertEquals(listOf(RecoveryAction.FINISH_SIGN_IN to "Finish sign-in", RecoveryAction.CANCEL_SIGN_IN to "Cancel sign-in"), row.actions)
    }

    @Test fun interruptedForgetOffersForgetAgain() {
        assertEquals(UnfinishedKind.FORGET, PlainRecovery.kind(ProviderCustodyPhase.REVOKING, true))
        assertEquals(UnfinishedKind.FORGET, PlainRecovery.driveKind("revoking"))
        assertEquals(UnfinishedKind.FORGET, PlainRecovery.cloudflareKind(CloudflarePhase.RECOVERY, revoking = true, approved = true))
        assertEquals(UnfinishedKind.FORGET, PlainRecovery.workspaceKind("revocation-pending", approved = true))
        val row = PlainRecovery.rows(listOf(Unfinished("drive", "c2", UnfinishedKind.FORGET, "Notes"))).single()
        assertEquals("Forgetting Notes on Google Drive did not finish. Nothing syncs there.", row.words)
        assertEquals(listOf(RecoveryAction.FORGET_AGAIN to "Forget again"), row.actions)
    }

    @Test fun cloudflareAndWorkspaceRowsCarryServiceLabels() {
        val cfSignIn = PlainRecovery.rows(listOf(Unfinished("cloudflare", "c4", UnfinishedKind.SIGN_IN, "Notes"))).single()
        assertEquals("Cloudflare sign-in did not finish.", cfSignIn.words)
        val wsForget = PlainRecovery.rows(listOf(Unfinished("workspace", "workspace", UnfinishedKind.FORGET, "notes"))).single()
        assertEquals("Forgetting notes on Cloudflare workspace did not finish. Nothing syncs there.", wsForget.words)
    }

    @Test fun oneDriveSaysWhereToRemoveAccess() {
        val row = PlainRecovery.rows(listOf(Unfinished("onedrive", "c3", UnfinishedKind.FORGET, "Notes"))).single()
        assertTrue(row.words.endsWith("Remove Rapier Sync from your Microsoft account's apps."))
    }

    @Test fun nothingPendingShowsNothing() {
        assertNull(PlainRecovery.kind(ProviderCustodyPhase.ENROLLED, false))
        assertNull(PlainRecovery.kind(ProviderCustodyPhase.EMPTY, false))
        assertNull(PlainRecovery.driveKind("enrolled"))
        assertNull(PlainRecovery.cloudflareKind(CloudflarePhase.EMPTY, revoking = false, approved = false))
        assertNull(PlainRecovery.cloudflareKind(CloudflarePhase.ACTIVE, revoking = false, approved = true))
        assertNull(PlainRecovery.workspaceKind("unselected", approved = false))
        assertNull(PlainRecovery.workspaceKind("signed-in", approved = true))
        assertTrue(PlainRecovery.rows(emptyList()).isEmpty())
        assertTrue(PlainRecovery.rows(listOf(Unfinished("dropbox", "live", UnfinishedKind.SIGN_IN)), setOf("live")).isEmpty())
    }
}
