# Reproducibility test signing key (NOT SECRET, NEVER FOR RELEASE)

`repro-debug.keystore` is a publicly known test fixture (passwords are the Android debug convention, `android`).
It exists only so that two disposable debug APKs built in Windows Sandbox are signed with the SAME key and can be compared byte for byte (A15).

* Anyone can sign with it. An APK signed with it proves nothing about who built it.
* It is never the default: it is used only when a Sandbox run is started with the explicit reproducibility option.
* It must never sign a release or published app. The host refuses the option for projects that define their own signing, and the fixed build commands are debug-only.
* It was generated for this purpose with `keytool`; no real developer signing credentials were copied.
