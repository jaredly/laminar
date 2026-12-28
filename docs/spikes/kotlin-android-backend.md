# Kotlin backend for Android

> Research spike, 2026-12-26. This is an architecture assessment, not an implementation
> plan. No Kotlin emitter, Android application, performance measurement or device test was
> built for this spike.

## Recommendation

A Kotlin/JVM source backend looks feasible and is a promising route to Android support, but
its feasibility is not yet demonstrated. Emit Kotlin consumed by an ordinary Android Gradle
project, and use a Kotlin host adapter for Android APIs. First prove a small vertical slice:
generated pure code, a checked host boundary, and an Android app that retains a model and
updates a screen. Do not commit to full language or Android platform support until that
slice passes semantic and device tests.

The main benefit is a managed-language integration path: Android Studio supports Kotlin in
Android projects, and generated Kotlin can live beside the host's Kotlin code. Android still
owns startup, lifecycle, threads, permissions and UI; generating `.kt` files alone does not
provide those things. [Android's Kotlin integration guide](https://developer.android.com/kotlin/add-kotlin)
and [activity lifecycle documentation](https://developer.android.com/guide/components/activities/activity-lifecycle)
describe the host environment.

An alternative worth measuring is the existing C backend compiled with the
Android NDK, with a Kotlin/JNI host. JNI is Android's managed-to-native interface, not an
existing Laminar Android adapter; it adds boundary, packaging and lifetime work of its own.
[Android's JNI guidance](https://developer.android.com/ndk/guides/jni-tips) recommends
careful boundary and threading design. A Kotlin backend avoids JNI for its own calls, but has
its own emitter, runtime and performance costs. Neither path has been benchmarked here.

## Starting point in this repository

- The frontend, typed IR, reference evaluator and optimized IR are shared. C, Go and direct
  Wasm use specialization and representation selection before concrete IR; the generic TS
  emitter uses optimized IR. See [the compiler map](../../CLAUDE.md) and
  [architecture guide](../architecture.md).
- The Go implementation in [`src/backends/go`](../../src/backends/go) is a useful concrete-IR
  source-emitter reference, including lowering, storage, writeback, types and boundary code.
  [`src/backends/ts`](../../src/backends/ts) provides a managed-runtime comparison. Neither
  should be assumed to map mechanically to Kotlin.
- Platform contracts and hosted operations are separate from targets. The
  [platform author guide](../platform-author-guide.md) describes the manifest, entry wrappers
  and host adapter; [`src/platform-project.ts`](../../src/platform-project.ts) coordinates
  the project. Existing boundary validation and marshalling plans in
  [`src/boundary`](../../src/boundary) are useful foundations, not a Kotlin implementation.
  The [host bindings API](../host-bindings-api.md) describes C/Go native profiles and TS
  reference bindings; there is no Kotlin profile today.
- [`tea-ui`](../../examples/platforms/tea-ui) is a useful example of a host-held model and
  application-defined types. Its TS reference interface cannot simply be assumed to work on
  Kotlin; its ownership and integration choices need an explicit Kotlin design.

## Proposed shape

Start with a `kotlin-jvm` target that emits deterministic Kotlin source and a small runtime,
without Android dependencies. A normal JVM test harness should compile and run this output
before Android is involved. An Android adapter would supply host implementations and place
the generated sources in an Android module through Gradle's generated-source integration.
The first proof can use a hand-written Gradle fixture; a general assembly driver and CLI
integration are subsequent work, not prerequisites for proving the semantics. Android
documents [registering generated source directories](https://developer.android.com/build/migrate-to-built-in-kotlin).

Prefer investigating concrete IR first: it already supplies specialized callables and
representation decisions used by the Go and C targets. Check whether its selected layouts,
ownership operations and control flow can be represented efficiently and correctly on a
garbage-collected JVM; if not, compare lowering from optimized IR as the TS backend does.
That is a design hypothesis, not a claim that the existing native layouts are JVM-ready.
Keep Android-specific types out of the core emitter and runtime.

An Android platform would declare its own hosted operations and entry wrappers. Its Kotlin
host owns an instance, calls generated entries in response to Android events, and implements
the operations permitted by the platform contract. Start with synchronous entries, scalar
and data-only values, and a small UI. Define a Kotlin boundary profile, generated facade and
marshalling against the existing checked transfer rules; add resource handles only after
their ownership and cleanup are specified. A managed reference interface analogous to TS
ABI 3 might avoid copies, but requires a separate checked representation and lifetime design.
Do not expose internal generated objects as a stable public API by accident.

## Semantic and integration risks

| Area | What must be established |
| --- | --- |
| Values and lenses | Map records, tuples, variants, vectors and closures without changing value semantics. Lower lens focus and writeback, aliasing, moves and cleanup correctly; a lens is access to a place with a duty to finish, not a value to store in a Kotlin object graph. Garbage collection does not replace Laminar's ownership rules. |
| Numbers and strings | Match the reference for integer widths, overflow, division, shifts, float edge cases, conversions, string encoding and indexing. Kotlin's unsigned types exist, but their representation and APIs require care; [unsigned arrays are documented as experimental](https://kotlinlang.org/docs/unsigned-integer-types.html). Choose mappings based on tested Laminar semantics, not Kotlin defaults. |
| Control and failures | Preserve evaluation order, checked errors, deferred type-error traps, pattern matching, recursive and tail calls, and callable captures. Kotlin exceptions or sealed classes are implementation options, not automatically equivalent semantics. |
| Runtime and tasks | Decide how much of the runtime, including collections, resources, scheduling and channels, the target supports. Kotlin coroutines do not automatically implement Laminar scheduling, cancellation or lens restoration. Reject unsupported effects explicitly until tested. |
| Host boundary | Generate names, validate signatures and marshal the supported transfer subset in both directions. Specify instance isolation, resource lifetimes, errors, reentrancy and host callbacks. Kotlin profile registration, target selection, artifact assembly and cache fingerprints all require work. |
| Android lifecycle | Android creates and destroys components and can kill the process. Decide where the model lives across configuration changes, how state is saved/restored, and when the Laminar instance and host resources are closed. Do not retain an Activity accidentally. |
| Threading and UI | Define which thread owns an instance and serialize events initially. Keep blocking work off the main thread; specify dispatch, cancellation and callbacks before allowing asynchronous hosted operations. Choose Views or Compose in the host without baking either into the language backend. |
| Toolchain and size | Pin a tested JDK, Kotlin, Android Gradle plugin, SDK, minimum API and emulator matrix for the fixture. Measure build time, generated source size, method/class limits, allocations, startup and runtime under Android's actual toolchain, including a minified release build. |

## Experiments and decision gates

1. **Semantics on the JVM.** Implement a throwaway emitter for a deliberately bounded
   concrete-IR subset: scalars, calls, branches, aggregates, a variant, and a mutation through
   a lens including writeback. Compile emitted Kotlin with a pinned toolchain and compare
   results and failure behavior with `src/eval-typed.ts` on targeted cases. Include nested
   updates, alias-sensitive cases, numeric edges and repeated calls. Record unsupported IR
   nodes as diagnostics. Gate: no unexplained differences in the selected corpus.
2. **Boundary and Android slice.** Generate a data-only entry and hosted operation, wire a
   small Kotlin Android host, and run a counter or equivalent on an emulator. Exercise repeated
   events, instance isolation, rotation/recreation, cleanup, and a deliberately failing host
   operation. Verify both debug and minified release builds. Gate: observable behavior matches
   the reference and no lifecycle leak or duplicate event is observed in the tested scenarios.
3. **Cost comparison.** Build the same narrow app using C plus a hand-written JNI bridge if
   practical. Measure clean/incremental build, APK contribution, startup, event latency and
   allocation on the same emulator/device and workload; include boundary crossings. Record
   toolchain versions, ABI, API level, sample counts and caveats. Gate: choose a direction
   based on measured integration and maintenance costs as well as runtime performance.
4. **Production scope.** If the slice succeeds, inventory concrete IR operations and language
   features against existing backend conformance tests; specify target and boundary profiles,
   unsupported diagnostics, packaging, reproducibility, CI toolchains and Android platform
   ownership. Run targeted backend tests per [CONTRIBUTING.md](../../CONTRIBUTING.md), and
   add emulator coverage for lifecycle and host integration. A full backend requires coverage
   beyond the sample; success of the slice is not full language conformance.

## Open decisions

- Is the first product goal shared business logic in a host-written Android UI, or a Laminar
  UI platform? The former needs a smaller host contract and is the recommended first gate.
- Which IR and runtime representations best preserve semantics without excessive allocations?
  What are the generated-code size and Kotlin compiler limits on real programs?
- What stable facade and transfer types should Kotlin callers see, and is copying ABI 1 data
  adequate for an interactive model? How should resources and callbacks be scoped?
- Which task, channel and asynchronous host behaviors are required for the first supported
  Android release? How are lifecycle cancellation and process restoration expressed?
- Is NDK/JNI cheaper for the intended workloads and team, once packaging and boundary costs
  are measured? A WebView/TS host is another possible prototype, but is a different UI and
  integration tradeoff and is not established Android support in this repository.
