package rapier.build

import java.io.File

fun main(args: Array<String>) {
    require(args.size == 3) { "usage: <rapier|watercolor|sync> <application-id> <apkanalyzer-permissions.txt>" }
    val names = File(args[2]).readLines().map { it.trim() }.filter { it.isNotEmpty() }
    val permissions = ManifestPolicy.verifyPermissionList(args[0], args[1], names)
    println("PASS packaged ${args[1]} permission allow-list: ${permissions.sorted().joinToString()}")
}
