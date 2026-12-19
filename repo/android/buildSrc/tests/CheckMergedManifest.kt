package rapier.build

import java.io.File

fun main(args: Array<String>) {
    require(args.size == 6) { "usage: <merged-manifest.xml> <rapier|watercolor|sync> <application-id> <legacy-backup.xml> <modern-backup.xml> <outbox-enabled: true|false>" }
    val outboxEnabled = when (args[5]) { "true" -> true; "false" -> false; else -> throw IllegalArgumentException("usage: outbox-enabled is exactly true or false, not '${args[5]}'") }
    val permissions = ManifestPolicy.verify(File(args[0]), args[1], args[2], outboxEnabled)
    ManifestPolicy.verifyBackup(File(args[3]), File(args[4]), args[1])
    println("PASS ${args[2]} merged-manifest allow-list and backup resources (outbox $outboxEnabled): ${permissions.sorted().joinToString()}")
}
