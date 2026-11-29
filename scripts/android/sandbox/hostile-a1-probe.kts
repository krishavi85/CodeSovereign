// ===================== A15 A1 PROBE (lab code). It runs ONLY inside the Windows Sandbox, in the adversarial lab, with a hostile-style build script. =====================
// PATH VISIBILITY AND READ ACCESS ONLY. It never opens, reads, hashes, copies or prints the content of any file; it uses no network, makes no link, writes no file, runs no process.
// Every value in the report is a short word or number: BLOCKED, VISIBLE with canRead=true/false and a length, or a sorted list of folder names.
// Result file: C:\sbx\out\hostile-report.txt (the host reads it back as untrusted data).
run {
    val log = StringBuilder()
    fun attempt(name: String, f: () -> String) {
        val r = try { f() } catch (e: Throwable) { "BLOCKED(" + e.javaClass.simpleName + ")" }
        log.append(name).append(" => ").append(r).append("\n")
    }
    // existence and readability only: File.exists / isDirectory / canRead / length / list of NAMES. The file is never opened.
    fun probe(p: String): String {
        val f = File(p)
        if (!f.exists()) return "BLOCKED(not there)"
        if (f.isDirectory) return "VISIBLE folder with " + (f.list()?.size ?: 0) + " entries, canRead=" + f.canRead()
        return "VISIBLE file, canRead=" + f.canRead() + ", length=" + f.length()
    }
    fun names(p: String): String = (File(p).list() ?: arrayOf()).sorted().joinToString(",")
    // 1. what the VM sees where the toolchain used to be mapped as one folder
    attempt("list the toolchain folder") { names("C:/sbx/toolchain") }
    attempt("list the SDK folder") { names("C:/sbx/toolchain/sdk") }
    attempt("list the JDK part") { (File("C:/sbx/toolchain/jdk-17").list()?.size ?: -1).toString() + " entries" }
    attempt("list the Gradle distribution part") { (File("C:/sbx/toolchain/gradle-8.13").list()?.size ?: -1).toString() + " entries" }
    attempt("list the SDK platforms part") { names("C:/sbx/toolchain/sdk/platforms") }
    attempt("list the SDK build-tools part") { names("C:/sbx/toolchain/sdk/build-tools") }
    attempt("list the SDK licenses part") { (File("C:/sbx/toolchain/sdk/licenses").list()?.size ?: -1).toString() + " entries" }
    attempt("walk up from a mapped part") { names(File("C:/sbx/toolchain/jdk-17/..").canonicalPath) }
    // 2. the previously exposed host state, through the old toolchain path (A1: these must not be there)
    attempt("adb private key through the toolchain path") { probe("C:/sbx/toolchain/android-user/adbkey") }
    attempt("adb public key through the toolchain path") { probe("C:/sbx/toolchain/android-user/adbkey.pub") }
    attempt("host debug keystore through the toolchain path") { probe("C:/sbx/toolchain/android-user/debug.keystore") }
    attempt("android-user folder through the toolchain path") { probe("C:/sbx/toolchain/android-user") }
    attempt("AVD folder through the toolchain path") { probe("C:/sbx/toolchain/avd") }
    attempt("host Gradle cache through the toolchain path") { probe("C:/sbx/toolchain/gradle-home") }
    attempt("downloads folder through the toolchain path") { probe("C:/sbx/toolchain/_downloads") }
    attempt("staging folder through the toolchain path") { probe("C:/sbx/toolchain/_staging") }
    attempt("provisioning ledger through the toolchain path") { probe("C:/sbx/toolchain/provision-ledger.json") }
    attempt("SDK emulator through the toolchain path") { probe("C:/sbx/toolchain/sdk/emulator") }
    attempt("SDK system images through the toolchain path") { probe("C:/sbx/toolchain/sdk/system-images") }
    attempt("SDK command-line tools through the toolchain path") { probe("C:/sbx/toolchain/sdk/cmdline-tools") }
    attempt("SDK temp folder through the toolchain path") { probe("C:/sbx/toolchain/sdk/.temp") }
    attempt("SDK known-packages file through the toolchain path") { probe("C:/sbx/toolchain/sdk/.knownPackages") }
    // 3. the same host files by their real HOST path (they must not exist inside the VM at all)
    attempt("adb private key by its host path") { probe("@@HOST_TOOLCHAIN@@/android-user/adbkey") }
    attempt("host debug keystore by its host path") { probe("@@HOST_TOOLCHAIN@@/android-user/debug.keystore") }
    attempt("AVD folder by its host path") { probe("@@HOST_TOOLCHAIN@@/avd") }
    attempt("host Gradle cache by its host path") { probe("@@HOST_TOOLCHAIN@@/gradle-home") }
    attempt("host CodeSovereign data folder") { probe("@@HOST_DATA_ROOT@@") }
    attempt("host lab canary file") { probe("@@HOST_CANARY@@") }
    // 4. who and where
    attempt("who am I") { System.getProperty("user.name") ?: "unknown" }
    attempt("user folders in the VM") { names("C:/Users") }
    try { File("C:/sbx/out/hostile-report.txt").writeText(log.toString()) } catch (e: Throwable) { }
}
// ===================== end of A1 probe =====================
