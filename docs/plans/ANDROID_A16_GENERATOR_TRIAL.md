# Android generator capability trial (expense tracker): results

Status: **trial report. Nothing was built, run in a Sandbox or started in an emulator.** Everything below comes from reading generated source and from model timings. The production release gate stays BLOCKED. The word "verified" is not used for results. A requirement is marked implemented only where the generated source contains evidence.

Prompt used: "Create a native Android personal expense tracker with a modern dashboard, income and expense registration, transaction categories, transaction editing and deletion, persistent local storage, monthly financial summaries, search, filtering and a dark/light theme."

Workspaces (outside the repo): `C:\RecoveredProjects\expense-tracker-trial` (rule-based output, 16 files) and `C:\RecoveredProjects\expense-tracker-model-trial` (model probe output, 11 files, plus raw reply and timings). Neither is a Gradle-checked project.

## 1. How the paths work (audit)
- **Contract** (`dist/engine.contract.js`, `Engine.Contract.deriveFromPrompt`): rule-based by default; an LLM pass is optional (`useLLM`) and used only when a model is configured. The app UI shows "No model connected… until then they use built-in rules".
- **Generator** (`dist/engine.mobile.js`, `Engine.Mobile.generate`): template-based. Header claim: "a real, buildable Android project (Kotlin, View-based, minimal deps so it builds offline)". It takes `spec.name` and up to three entity names, and emits one screen with a list of text items and an Add button, plus two JVM unit tests of the trim rule.
- **Native agent / Dual-Brain** (`electron/lib/dual-brain`, `agents/`): exist and are wired in `main.js` with an Ollama adapter and model lease. **Neither is connected to the Android generator**: `Engine.Mobile` does not call a model or the Dual-Brain controller. There is no model-driven Android generation path today.
- **Local models available** (Ollama, localhost): `qwen3.5:9b` (6.5 GB, loaded ≈7 GB resident, CPU-only) and `gpt-oss:20b` (13.8 GB). Not connected to the app.

## 2. Priority defect found and fixed: the contract lied (commit `1fce82e`)
Before: the rule-based contract for this prompt had `verdict: buildable`, `unsupported: []`, product type `web_application`, storage `postgres`, assumptions "vanilla HTML/CSS/JS" and "Docker + Compose", entities `[expense, native]` ("native" taken from "native Android"), and requirements "Users can create, list and delete expense/native records through the REST API" and "A real database schema with migrations exists". None of the nine requested capabilities appeared as a requirement.
After (same prompt): product `android_application`, storage `device-local`, stack Kotlin / Android views / no backend, web assumptions gone, entity `[expense]`, three web-only requirements removed, nine requirements `REQ-AND-006..014` (one per requested capability) each `unsupported` with **empty `implementationFiles`**, nine `unsupported[]` entries with a reason, `androidCoverage.completeness = generic-skeleton-only`, `verdictNote = buildable as a skeleton only: 9 requested capabilities are not built`. The verdict stays `buildable` because that is the engine's meaning for "build the supported part and report the rest". Tests: `test/contract-android-truth.test.js` (15; includes a traceability check that the generated source contains none of the unsupported capabilities, and one mutation check). The detection is keyword-based and coarse (A16 replaces it).

## 3. Rule-based generation: what the source actually contains
Files: 16 (Gradle files, manifest, `MainActivity.kt`, `Items.kt`, one layout, `strings.xml`, one JVM test, a Maestro flow, README). Dependencies: only the four cached libraries + JUnit (fits the offline cache). `release` build type exists (debug is what the pipeline builds).
- `MainActivity.kt`: a `mutableListOf<String>()`, an `EditText`, an Add button, a `ListView` with an `ArrayAdapter`; seeds one text row "first expense". `Items.kt`: `normalizeItem` (trim). Test: two assertions on the trim rule. No amount, date, type, category, no storage, no second screen, no theme resource.

## 4. Model probe (qwen3.5:9b, localhost, one bounded run; NOT the app's path)
Setup: system prompt states the offline-cache dependency limit, framework-only persistence, the package, a file-delimited output format and "write NOTES.txt for anything you cannot implement"; `think:false`, temperature 0.2, context 16,384.
- **Run 1 (non-streaming, up to 9,000 tokens):** no result within the 25-minute cap (socket timeout, nothing returned; the process was generating the whole time, 7.1 GB resident, 0 GPU memory). A single-shot full app on this CPU is not practical.
- **Run 2 (streaming, 3,500-token cap, "at most 8 files"):** 601 s, first token 12.7 s, **≈4.7 tokens/s**, 308 prompt tokens, 3,500 generated, stopped by the length limit (`done_reason: length`), 14,150 characters, 11 files, **truncated mid-file**. Memory: model resident ≈7.1 GB; the machine was otherwise usable. At this speed a complete app of 15,000 to 25,000 tokens would take roughly 55 to 90 minutes per attempt.
- **Instruction following:** followed the file-delimiter format; used `SQLiteOpenHelper` (framework persistence) as told; used only allowed dependencies in the Gradle file; did NOT write `NOTES.txt`; hit the cap before completing.

## 5. Capability matrix (evidence = what the generated source contains)
Legend: **Implemented** = source present and consistent; **Partial** = some source, gap stated; **Missing** = generator produced nothing for it; **Unsupported** = the contract says the generator cannot build it. "Compiles/works" is **not tested** for either path.

| Requirement | Rule-based generator | Model probe (truncated) | Contract after the fix |
|---|---|---|---|
| Native Android app (Kotlin, XML) | Partial: one screen, Kotlin + XML | Partial: manifest, themes, 2 layouts, 2 Kotlin files; **no `MainActivity.kt`** though the manifest names `.MainActivity` (the app would not start) | android_application |
| Modern dashboard | Missing | Missing (no summary cards; main layout is search + chips + list + button) | unsupported |
| Income and expense registration | Missing (a text string only) | Partial: DB schema has `title, amount (REAL), type (income/expense), category, date`; **no registration UI or code** | unsupported |
| Categories | Missing | Partial: `category` column and a category icon/label in the item layout; no category list or choice | unsupported |
| Editing and deletion | Missing | Missing (no edit/delete control in layouts, no code) | unsupported |
| Persistent local storage | Missing (in-memory; lost on exit) | Partial: `SQLiteOpenHelper` with `onCreate` and table; **`onUpgrade` is cut off; no insert/query/update/delete methods**; nothing calls the database | unsupported |
| Monthly summaries | Missing | Missing | unsupported |
| Search | Missing | Partial: a search `TextInputEditText` in the layout; no code connected | unsupported |
| Filtering | Missing | Partial: three filter chips (All / Income / Expense) in the layout; no code | unsupported |
| Dark / light theme | Missing | Partial: `Theme.Material3.DayNight` parent and `setDefaultNightMode(FOLLOW_SYSTEM)`; **no `values-night`**, one colour set | unsupported |
| Business logic / unit tests | trim rule + 2 tests | none (no logic code, no test) | n/a |
| Navigation / several screens | one screen | one screen (layouts only) | unsupported |
| Honest reporting of gaps | **No** before the fix (contract said "buildable", nothing unsupported); yes after | **No** (no NOTES.txt; the reply simply stops) | yes (after the fix) |

Totals (10 requested capabilities): rule-based **0 implemented, 0 partial, 10 missing**; model probe **0 implemented, 6 partial (UI or schema fragments), 4 missing** and an app that cannot start.

## 6. Defects and hallucination-type problems in the model output
1. **Truncated output:** stops inside `onUpgrade`; no repository/query code, no `MainActivity.kt`, no adapter for the `RecyclerView`, no tests.
2. **Gradle is wrong for this toolchain:** the root `build.gradle.kts` contains a copy of the app module (applies `com.android.application` at the root, with no Android Gradle Plugin version); **no Kotlin plugin** anywhere, so the `.kt` files could not compile; `settings.gradle.kts` adds `gradlePluginPortal()` (the offline build must not use it) and `FAIL_ON_PROJECT_REPOS`. It ignored the project's pinned build matrix.
3. **Manifest references a class that does not exist** (`.MainActivity`).
4. **Dependency drift:** uses `RecyclerView` and Material Chips; RecyclerView is only a transitive dependency of Material and was not declared (whether the offline cache contains it is unchecked).
5. **Claim hygiene:** no statement of what is missing; an unfinished app is presented as complete by omission.

## 7. Conclusions
- The rule-based path cannot meet this request at all (0 of 10 capabilities); its contract used to claim otherwise, which is now fixed and tested.
- On this CPU the 9B model writes ≈4.7 tokens/s: usable for **small, per-file generation** (a few hundred tokens each), **not** for whole-app single shots. Quality in one probe: a plausible data schema and layout fragments, but broken Gradle structure and no application logic, and it does not volunteer what is missing.
- Neither path is connected to the other: the model path does not exist in the app, and the Dual-Brain controller is not used by the Android generator. The plan (A16) is to connect them through a validated, typed spec and per-file generation, with templates for structure (Gradle, manifest, theme, repository skeleton) so the model only fills slots.
- `gpt-oss:20b` was **not** tested; its suitability (and speed, likely under 3 tokens/s on this CPU) is unknown and is not assumed.

## 8. Remaining gaps before any build is requested
No build, Sandbox or emulator is requested yet. Before a generated app is built: A8 (emulator host exposure) and A10 (package from the APK) from the security review should be fixed, and the generator must produce something worth building. Authorization for compilation is not requested in this report.
