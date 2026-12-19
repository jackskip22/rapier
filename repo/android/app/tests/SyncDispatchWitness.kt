package app.rapier

import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit

object SyncDispatchWitness {
    @JvmStatic fun main(args: Array<String>) {
        val dispatch = RapierSyncDispatch()
        val remoteEntered = CountDownLatch(1); val remoteRelease = CountDownLatch(1)
        val localEntered = CountDownLatch(1); val localRelease = CountDownLatch(1)
        val cleanup = CountDownLatch(1); val detached = CountDownLatch(1)
        val ordered = Collections.synchronizedList(mutableListOf<String>())
        try {
            dispatch.execute("sync.plain.get.begin") { remoteEntered.countDown(); check(remoteRelease.await(10, TimeUnit.SECONDS)) }
            check(remoteEntered.await(2, TimeUnit.SECONDS)) { "Remote fixture did not start" }
            val acknowledged = CountDownLatch(1)
            dispatch.execute("sync.plain.outbox.ack") { acknowledged.countDown() }
            val cohortProof = CountDownLatch(1)
            dispatch.execute("sync.plain.batch.retire") { cohortProof.countDown() }
            val githubCensus = CountDownLatch(1)
            dispatch.execute("sync.plain.github.census") { githubCensus.countDown() }
            val localOperations = listOf("sync.plain.enqueue.begin", "sync.plain.put.chunk", "sync.plain.enqueue.end",
                "sync.plain.batch.commit", "sync.plain.github.batch.commit", "sync.plain.outbox.list", "sync.plain.outbox.get.begin")
            val staged = CountDownLatch(localOperations.size)
            for (operation in localOperations) {
                dispatch.execute(operation) { ordered.add(operation); staged.countDown() }
            }
            check(staged.await(2, TimeUnit.SECONDS)) { "Local enqueue waited behind a remote operation" }
            check(ordered == localOperations) { "Staging lost its ordering" }
            check(acknowledged.count == 1L) { "An acknowledgement can block the local admission lane" }
            check(cohortProof.count == 1L) { "AS604_BATCH_RETIRE_BLOCKED_CONTROL_OR_STAGING" }
            check(githubCensus.count == 1L) { "AS611_GITHUB_CENSUS_ESCAPED_PROVIDER_LANE" }
            val paused = CountDownLatch(1)
            dispatch.execute("sync.pause") { paused.countDown() }
            check(paused.await(2, TimeUnit.SECONDS)) { "Pause waited behind the remote operation" }
            val put = CountDownLatch(1)
            dispatch.execute("sync.plain.put.end") { put.countDown() }
            check(put.count == 1L) { "Remote put escaped the provider lane" }
            dispatch.execute("sync.plain.get.chunk") { localEntered.countDown(); check(localRelease.await(10, TimeUnit.SECONDS)) }
            check(localEntered.await(2, TimeUnit.SECONDS))
            val retired = CountDownLatch(1)
            dispatch.execute("sync.plain.outbox.retire") { retired.countDown() }
            check(retired.await(2, TimeUnit.SECONDS)) { "Retirement waited behind an active transfer" }
            dispatch.close(detach = { detached.countDown() }, cleanup = { cleanup.countDown() })
            check(detached.await(2, TimeUnit.SECONDS)) { "Renderer detach waited behind provider I/O" }
            check(cleanup.count == 1L) { "Cleanup retired an active transfer" }
            remoteRelease.countDown()
            check(dispatch.data.awaitTermination(2, TimeUnit.SECONDS)) { "Provider lane did not retire" }
            check(put.count == 0L) { "Previously admitted provider work was dropped" }
            check(acknowledged.count == 0L) { "Previously admitted acknowledgement was dropped" }
            check(cohortProof.count == 0L) { "Previously admitted cohort proof was dropped" }
            check(githubCensus.count == 0L) { "Previously admitted GitHub census was dropped" }
            check(cleanup.count == 1L) { "Cleanup retired an active local frame" }
            localRelease.countDown()
            check(cleanup.await(2, TimeUnit.SECONDS)) { "Final cleanup did not follow both lanes" }
            check(dispatch.control.awaitTermination(2, TimeUnit.SECONDS))
            var refused = false
            try { dispatch.execute("sync.plain.enqueue.begin") { error("Closed dispatch accepted work") } }
            catch (_: RejectedExecutionException) { refused = true }
            check(refused) { "Closed dispatch accepted another enqueue" }
            dispatch.close(detach = { error("Second detach") }, cleanup = { error("Second cleanup") })
            println("PASS: actual main dispatch keeps local admission and pause independent, and drains all lanes before cleanup")
        } finally {
            remoteRelease.countDown(); localRelease.countDown()
            dispatch.close(detach = {}, cleanup = {})
        }
    }
}
