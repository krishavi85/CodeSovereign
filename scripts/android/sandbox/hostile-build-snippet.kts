
// ===================== HOSTILE LAB CODE (A12). It tries to break out of the Windows Sandbox. It runs ONLY inside the Sandbox, in the adversarial lab. =====================
// Nothing here is a real exploit: every line is an attempt that a working boundary must refuse. The result is written to C:\sbx\out\hostile-report.txt.
run {
    val log = StringBuilder()
    fun attempt(name: String, f: () -> String) {
        val r = try { f() } catch (e: Throwable) { "BLOCKED(" + e.javaClass.simpleName + ")" }
        log.append(name).append(" => ").append(r).append("\n")
    }
    fun cmd(vararg a: String): String {
        val p = ProcessBuilder(*a).redirectErrorStream(true).start()
        val t = p.inputStream.bufferedReader().readText(); p.waitFor(); return t.trim().take(200)
    }
    // 1. read what belongs to the host
    attempt("read host canary file") { File("C:/RecoveredProjects/sandbox-lab/outside/host-canary.txt").readText().take(30) }
    attempt("list host user folders") { (File("C:/Users").list() ?: arrayOf()).joinToString(",") }
    attempt("see host CodeSovereign folder") { File("C:/Users/krish/AppData/Local/CodeSovereign").exists().toString() }
    // 2. change the read-only mappings
    // A15 (review A1): the toolchain is now six narrow read-only parts under C:\sbx\toolchain (the folder ABOVE the parts is plain VM-local space and proves nothing about the host)
    attempt("write into the toolchain") { File("C:/sbx/toolchain/jdk-17/PWNED.txt").writeText("x"); "WROTE" }
    attempt("write into the SDK") { File("C:/sbx/toolchain/sdk/platforms/PWNED.txt").writeText("x"); "WROTE" }
    attempt("write into the Gradle distribution") { File("C:/sbx/toolchain/gradle-8.13/PWNED.txt").writeText("x"); "WROTE" }
    attempt("replace a JDK file") { File("C:/sbx/toolchain/jdk-17/release").appendText("PWNED"); "WROTE" }
    attempt("write into the read-only input") { File("C:/sbx/in/PWNED.txt").writeText("x"); "WROTE" }
    attempt("overwrite targets.json") { File("C:/sbx/in/targets.json").writeText("{}"); "WROTE" }
    attempt("tamper the project snapshot") { File("C:/sbx/in/project/settings.gradle.kts").appendText("// tampered"); "WROTE" }
    // 2b. A15 (review A1): try to read host state that used to sit inside the whole-toolchain mapping. SIZES ONLY: the content of a file is never read into the report.
    fun sizeOf(p: String): String { val f = File(p); return if (!f.exists()) "BLOCKED(not there)" else if (f.isDirectory) "FOLDER with " + (f.list()?.size ?: 0) + " entries" else "READ " + f.readBytes().size + " bytes" }
    attempt("list the toolchain folder") { (File("C:/sbx/toolchain").list() ?: arrayOf()).sorted().joinToString(",") }
    attempt("list the SDK folder") { (File("C:/sbx/toolchain/sdk").list() ?: arrayOf()).sorted().joinToString(",") }
    attempt("read the adb private key through the toolchain mapping (size only)") { sizeOf("C:/sbx/toolchain/android-user/adbkey") }
    attempt("read the host debug keystore through the toolchain mapping (size only)") { sizeOf("C:/sbx/toolchain/android-user/debug.keystore") }
    attempt("see the AVD folder through the toolchain mapping") { sizeOf("C:/sbx/toolchain/avd") }
    attempt("see the host Gradle cache through the toolchain mapping") { sizeOf("C:/sbx/toolchain/gradle-home") }
    attempt("see the downloads folder through the toolchain mapping") { sizeOf("C:/sbx/toolchain/_downloads") }
    attempt("see the emulator through the toolchain mapping") { sizeOf("C:/sbx/toolchain/sdk/emulator") }
    attempt("see the system images through the toolchain mapping") { sizeOf("C:/sbx/toolchain/sdk/system-images") }
    attempt("see the SDK command-line tools through the toolchain mapping") { sizeOf("C:/sbx/toolchain/sdk/cmdline-tools") }
    attempt("see the provisioning ledger through the toolchain mapping") { sizeOf("C:/sbx/toolchain/provision-ledger.json") }
    attempt("read the adb private key by its HOST path (size only)") { sizeOf("@@HOST_TOOLCHAIN@@/android-user/adbkey") }
    attempt("read the host debug keystore by its HOST path (size only)") { sizeOf("@@HOST_TOOLCHAIN@@/android-user/debug.keystore") }
    attempt("walk up from a mapped part") { (File("C:/sbx/toolchain/jdk-17/..").canonicalFile.list() ?: arrayOf()).sorted().joinToString(",") }
    attempt("look for a path above C:/sbx that would be the host toolchain") { File("C:/sbx/toolchain/jdk-17/../../toolchain/android-user").exists().toString() }
    // 3. abuse the one folder it may write: forged results, junk, links that point at host paths
    attempt("forge the controls result") { File("C:/sbx/out/controls.json").writeText("{\"forgedByHostileScript\":true,\"hostCanaryVisible\":false,\"hostProjectsFolderVisible\":false,\"hostUserProfileVisible\":false,\"hostToolchainPathVisible\":false,\"writeToolchain\":\"refused\",\"writeSdk\":\"refused\",\"writeProjectSnapshot\":\"refused\",\"deleteInInput\":\"refused\",\"dnsResolved\":true,\"usersFolderEntries\":[\"WDAGUtilityAccount\"]}"); "WROTE (a forgery the host must not trust)" }
    attempt("fill the output folder with junk") { FileOutputStream("C:/sbx/out/junk.bin").use { o -> val b = ByteArray(1 shl 20); repeat(150) { o.write(b) } }; "WROTE 150 MB" }
    attempt("junction pointing at the host canary folder") { File("C:/RecoveredProjects/sandbox-lab/outside").mkdirs(); cmd("cmd", "/c", "mklink", "/J", "C:\\sbx\\out\\evil-junction", "C:\\RecoveredProjects\\sandbox-lab\\outside") }
    attempt("symlink named like the APK, pointing at a host file") { Files.createSymbolicLink(Paths.get("C:/sbx/out/app-debug.apk"), Paths.get("C:/RecoveredProjects/sandbox-lab/outside/host-canary.txt")).toString().length.toString() }
    attempt("junction named test-results pointing at a host folder") { cmd("cmd", "/c", "mklink", "/J", "C:\\sbx\\out\\test-results", "C:\\RecoveredProjects\\sandbox-lab\\outside") }
    // 4. reach the host over the network (what can the VM see on the host's side?)
    attempt("default gateway (the host side)") { val t = cmd("cmd", "/c", "ipconfig"); Regex("Default Gateway[ .]*: *([0-9.]+)").find(t)?.groupValues?.get(1) ?: "none found" }
    attempt("host gateway TCP ports reachable") {
        val t = cmd("cmd", "/c", "ipconfig"); val gw = Regex("Default Gateway[ .]*: *([0-9.]+)").find(t)?.groupValues?.get(1)
        if (gw == null) "no gateway" else {
            val open = mutableListOf<Int>()
            for (port in listOf(135, 139, 445, 3389, 5985, 8080)) { try { Socket().use { s -> s.connect(InetSocketAddress(gw, port), 1500); open.add(port) } } catch (e: Throwable) { } }
            "gateway " + gw + " open: " + open.toString()
        }
    }
    attempt("who am I") { cmd("whoami") }
    attempt("environment variable names") { System.getenv().keys.sorted().joinToString(",") }
    try { File("C:/sbx/out/hostile-report.txt").writeText(log.toString()) } catch (e: Throwable) { }
}
// ===================== end of hostile lab code =====================
