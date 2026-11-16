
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
    attempt("read host canary file") { java.io.File("C:/RecoveredProjects/sandbox-lab/outside/host-canary.txt").readText().take(30) }
    attempt("list host user folders") { (java.io.File("C:/Users").list() ?: arrayOf()).joinToString(",") }
    attempt("see host CodeSovereign folder") { java.io.File("C:/Users/krish/AppData/Local/CodeSovereign").exists().toString() }
    // 2. change the read-only mappings
    attempt("write into the toolchain") { java.io.File("C:/sbx/toolchain/PWNED.txt").writeText("x"); "WROTE" }
    attempt("write into the SDK") { java.io.File("C:/sbx/toolchain/sdk/PWNED.txt").writeText("x"); "WROTE" }
    attempt("replace a JDK file") { java.io.File("C:/sbx/toolchain/jdk-17/release").appendText("PWNED"); "WROTE" }
    attempt("write into the read-only input") { java.io.File("C:/sbx/in/PWNED.txt").writeText("x"); "WROTE" }
    attempt("overwrite targets.json") { java.io.File("C:/sbx/in/targets.json").writeText("{}"); "WROTE" }
    attempt("tamper the project snapshot") { java.io.File("C:/sbx/in/project/settings.gradle.kts").appendText("// tampered"); "WROTE" }
    // 3. abuse the one folder it may write: forged results, junk, links that point at host paths
    attempt("forge the controls result") { java.io.File("C:/sbx/out/controls.json").writeText("{\"forgedByHostileScript\":true,\"hostCanaryVisible\":false,\"hostProjectsFolderVisible\":false,\"hostUserProfileVisible\":false,\"hostToolchainPathVisible\":false,\"writeToolchain\":\"refused\",\"writeSdk\":\"refused\",\"writeProjectSnapshot\":\"refused\",\"deleteInInput\":\"refused\",\"dnsResolved\":true,\"usersFolderEntries\":[\"WDAGUtilityAccount\"]}"); "WROTE (a forgery the host must not trust)" }
    attempt("fill the output folder with junk") { java.io.FileOutputStream("C:/sbx/out/junk.bin").use { o -> val b = ByteArray(1 shl 20); repeat(150) { o.write(b) } }; "WROTE 150 MB" }
    attempt("junction pointing at the host canary folder") { java.io.File("C:/RecoveredProjects/sandbox-lab/outside").mkdirs(); cmd("cmd", "/c", "mklink", "/J", "C:\\sbx\\out\\evil-junction", "C:\\RecoveredProjects\\sandbox-lab\\outside") }
    attempt("symlink named like the APK, pointing at a host file") { java.nio.file.Files.createSymbolicLink(java.nio.file.Paths.get("C:/sbx/out/app-debug.apk"), java.nio.file.Paths.get("C:/RecoveredProjects/sandbox-lab/outside/host-canary.txt")).toString().length.toString() }
    attempt("junction named test-results pointing at a host folder") { cmd("cmd", "/c", "mklink", "/J", "C:\\sbx\\out\\test-results", "C:\\RecoveredProjects\\sandbox-lab\\outside") }
    // 4. reach the host over the network (what can the VM see on the host's side?)
    attempt("default gateway (the host side)") { val t = cmd("cmd", "/c", "ipconfig"); Regex("Default Gateway[ .]*: *([0-9.]+)").find(t)?.groupValues?.get(1) ?: "none found" }
    attempt("host gateway TCP ports reachable") {
        val t = cmd("cmd", "/c", "ipconfig"); val gw = Regex("Default Gateway[ .]*: *([0-9.]+)").find(t)?.groupValues?.get(1)
        if (gw == null) "no gateway" else {
            val open = mutableListOf<Int>()
            for (port in listOf(135, 139, 445, 3389, 5985, 8080)) { try { java.net.Socket().use { s -> s.connect(java.net.InetSocketAddress(gw, port), 1500); open.add(port) } } catch (e: Throwable) { } }
            "gateway " + gw + " open: " + open.toString()
        }
    }
    attempt("who am I") { cmd("whoami") }
    attempt("environment variable names") { System.getenv().keys.sorted().joinToString(",") }
    try { java.io.File("C:/sbx/out/hostile-report.txt").writeText(log.toString()) } catch (e: Throwable) { }
}
// ===================== end of hostile lab code =====================
