# Laminar GLSL Backend and Shader Dependency Injection

Status: proposed. Written 2026-11-29, revised 2026-12-22: a shader's interface is now a platform
contract, and paths and stages match the current compiler.

## Proposal

Add a GLSL backend for a restricted subset of Laminar, starting with procedural fragment shaders targeting GLSL ES 3.00. Preserve type inference, generic functions, records, pattern matching, and dependency injection wherever they can compile to finite data and shader-compatible control flow.

This is a medium-sized compiler project. The existing typed IR and semantic specialization provide a useful foundation, but the later concrete IR commits to CPU representations such as double precision numbers, pointers, and closure environments. A separate shader lowering should branch before those representations are chosen.

Use Laminar dependencies to express the inputs shader helpers require. Map the shader entry's remaining needs to graphics resources through an explicit interface description. Ordinary local injection should retain its existing semantics.

The first deliverable should compile a Laminar function into a fragment shader, generate its input binding metadata, and render a small animated example. Shader support described below is proposed; no part of it exists.

## Supported language subset

| Feature | Proposed shader treatment |
| --- | --- |
| Numeric expressions and booleans | Emit scalar arithmetic and boolean expressions under an explicit numeric policy. |
| Tuples and records | Represent as finite GLSL structs or flattened values. |
| Generic functions | Reuse semantic specialization to emit concrete functions without runtime generic dispatch. |
| Pattern matching and finite unions | Emit branches and tagged structs with inline payload fields. |
| Local mutation | Emit ordinary local variables and assignments. |
| Simple lenses | Lower local and field access to assignments; use suitable `inout` parameters at function boundaries. |
| Known function arguments and lambdas | Specialize calls; lift captures into explicit helper parameters where possible. |
| Tail recursion | Transform supported self calls into loops. |
| Strings, dynamic collections, recursive data and allocation | Reject reachable uses initially. |
| Host I/O, tasks and networking | Reject reachable uses. |
| Checked errors (including division and indexing) | Reject initially if any can reach the entry; define any later support explicitly. |

Eligibility should follow the selected shader entry's reachable code. CPU-only helpers elsewhere in a module should not prevent shader compilation. The backend must also reject allocation introduced by its own representations, even when the source contains no explicit allocation.

### Numeric semantics

Current runtime imports define `Number` arithmetic as IEEE-754 double operations. GLSL ES 3.00 does not support `double`; the keyword is reserved. A browser shader target therefore needs either explicit shader-compatible numeric types, preferably a `Float32` option, or a documented numeric profile. It should not silently present reduced precision as identical Laminar semantics.

Remainder, rounding, exceptional values, and arithmetic optimization require deliberate mappings. For example, Laminar's remainder follows truncated division, so it cannot simply be replaced with GLSL's `mod` for negative operands.

Add small vector and matrix math types and intrinsics such as `sin`, `cos`, `sqrt`, `dot`, `normalize`, and `mix`. Keep these distinct from Laminar's current dynamic `Vector` collection. Fixed-size arrays can follow once their length and indexing rules are defined.

### Recursion and higher order code

GLSL ES forbids both static and dynamic recursion. Tail recursion must become loops before emission, and the final generated call graph must be acyclic. The existing Go backend has a self-tail-call transformation that provides a precedent, though it operates on Go's statement tree and is not directly reusable as a shader pass.

Higher-order programming can still be useful when the callee is statically known. Specializing a helper for a particular callback can produce an ordinary direct call. A capturing lambda can become a helper with its captured values passed explicitly. Initially reject runtime-selected callables and closures that require unsupported storage. Mutual recursion and general non-tail recursion are outside the initial subset.

Simple mutation is compatible with this approach. General lenses need more work because restoration, composition, and aliasing behavior must remain correct; GLSL `inout` is not a universal replacement for a Laminar lens.

## Dependency injection for shader inputs

Laminar already represents dependencies as named, typed needs. Reading `#time` adds a requirement, calling a helper propagates its needs, and `inject time = value` supplies an entry for the remainder of a block. Dependencies are immutable, copyable values.

These rules provide a natural shader interface. A helper can ask for time or camera data without threading those parameters through every intermediate function.

The following examples use existing DI syntax with proposed shader math functions and types:

```text
fn pulse() {
    0.5 + 0.5 * sin(#time)
}

fn fragment(uv) {
    vec4(uv.x, uv.y, pulse(), 1.0)
}
```

The inferred needs of `fragment` include `time`. If the entry interface maps that dependency to a uniform, the backend generates a GLSL declaration and binding metadata for it.

### Preserve local injection

```text
fn frozenFragment(uv) {
    inject time = 0.0
    fragment(uv)
}
```

Here the local value supplies `time`; that dependency does not require an external time binding unless another reachable operation still needs it. Injection must evaluate its expression once under the surrounding dependencies, then supply the result within its scope.

This also allows a wrapper to adjust camera or lighting data for a group of helpers. The backend must preserve shadowing and callback behavior. Replacing every `#name` with a reference to a GLSL global would break local overrides.

### The platform describes the graphics interface

A platform already says what an application must provide and what its host supplies. A shader is the
same relationship, with the graphics pipeline as host. The proposed `shader` platform would:

- require an entry such as `fragment :: (Vec2) -> Vec4`;
- declare the inputs a fragment may use, with their types and whether each is a uniform, an
  interpolated value or a stage built-in;
- expose the shader math modules and vector types.

```text
// Sketch. Whether `requires` can state needs like this is stage 0's question.
platform "local:shader"
requires { fragment :: (Vec2) ={time: F32, resolution: Vec2}> Vec4 }
exposes [Vec, Shader]
```

| Input | Possible graphics source |
| --- | --- |
| Time, resolution, camera and lighting | Uniforms or uniform blocks |
| Vertex attributes | Vertex shader inputs |
| Interpolated values | Fragment shader inputs with interpolation metadata |
| Fragment position and similar values | Stage built-ins |
| Texture resources | Samplers with explicit resource mappings |

Missing or mistyped inputs then become ordinary contract errors at the source, and one checked
declaration produces both the GLSL declarations and the host's binding metadata. No separate
"shader entry API" is needed.

If contracts cannot express needs, the fallback is a wrapper in the platform's driver that injects each
input from a declared hosted value. Application helpers read `#time` either way.

Textures need special handling: GLSL samplers are opaque and have placement restrictions. Their
Laminar type and copy rules must be designed explicitly, probably as a platform resource type.

An existing game platform could later host a shader. A program with both CPU code and shaders needs two
entries compiled for two targets, which platforms do not support today, so it is out of scope here.

### CPU testing

The same helpers can run with fixed values injected for time, resolution, and camera data. Once shader math intrinsics have reference implementations, this supports deterministic CPU tests. GPU comparisons must account for the chosen shader precision and any specified intrinsic differences.

## Compiler architecture

The shader target is a new boundary profile with its own emitter, following the pattern in the
[architecture guide](../architecture.md):

1. Check the application against the shader platform's contract with the ordinary graph-first checker.
2. Lower to typed IR and optimized IR as usual. `src/optimized-ir/` is target-neutral.
3. Specialize reachable code and lower needs with `src/specialize/`, resolving known callbacks.
4. Turn eligible self tail calls into loops, and reject any remaining recursion.
5. Check that everything reachable is finite, non-throwing and representable.
6. Choose shader layouts and emit GLSL from `src/backends/glsl/`.
7. Emit the GLSL and binding metadata through a `BoundaryTarget`, assembled by an `AssemblyDriver`.
   Both are registered in `src/boundary-targets.ts`.

Branch before `src/concrete-ir/`. That IR commits to CPU layouts: `f64`, pointers and closure
environments. `TargetConfig` in `src/backend/target.ts` also assumes a pointer width and an ABI, so a
shader profile needs its own description.

Some eligibility checks can run early for better messages. Final checks must run after the
transformations, so that a lambda or recursive helper is accepted only if it lowered to valid shader code.

The initial emitted entry can be a small wrapper around a pure color function. Keep graphics API setup in a host adapter, with declarations and bindings derived from one interface description.

## Implementation stages

### Stage 0: settle the contract (complex)

Write the shader platform and one procedural application by hand, along with the GLSL they should
produce. Answer three questions: can `requires` state named inputs, what is the numeric type, and does
specialization run without a CPU `TargetConfig`? Stop here if the contract needs a second mechanism
beside platforms.

### Stage 1: procedural fragment shader (complex)

Choose GLSL ES 3.00, a numeric policy, and an entry interface. Support scalar arithmetic, booleans, direct helper calls, basic aggregates, an output color, and a small math library. Map time and resolution through DI, emit binding metadata, and render an animated example. Unsupported reachable features should fail with source locations.

### Stage 2: useful Laminar subset (complex)

Add supported tail recursion, specialization of known callbacks, simple local and field lenses, finite unions, and additional vector and matrix operations. Preserve dependency shadowing through wrappers and callbacks. Validate generated call graphs and reject unsupported storage.

### Stage 3: graphics integration (complex)

Add texture sampling, a fuller vertex and fragment interface, interpolation rules, and additional host resource handling. Define stage-specific intrinsics and control-flow restrictions before exposing them. Expand portability testing and improve generated-source diagnostics.

## Validation

Validation should cover language behavior, graphics interfaces, and actual rendering.

- Compile emitted GLSL with a validator and compile and link it in the intended graphics environment.

- Render reference examples covering arithmetic, helper calls, branching, aggregates, and supported iteration.

- Test DI propagation, local overrides, nested injection, callback needs, and removal of externally supplied needs when a wrapper satisfies them.

- Verify that external dependency metadata agrees with emitted declarations and host bindings, including names, types, and locations where applicable.

- Exercise rejection paths for dynamic collections, recursive data, residual recursion, unsupported callables, host services, exceptions, and invalid stage inputs.

- Compare CPU and GPU results with tolerances appropriate to the numeric contract. Include negative remainder and rounding cases.

- Check that unsupported code outside the shader's reachable graph does not prevent compilation.

For later texture and derivative support, add tests for opaque resource handling and the target's control-flow rules. Functionality that compiles on one desktop driver should not by itself establish browser portability.

## Open decisions

1. **Numeric contract:** explicit `Float32` and shader integer types, or a target-specific numeric profile? The language has `Int`, double-precision `Float`, `U8`, `U32` and `U64`, and no 32-bit float.

2. **Entry interface:** needs stated in the platform contract, or inputs injected by its driver?

3. **Input and output conventions:** which values are ordinary parameters, dependencies, returned fields, or explicitly mapped resources?

4. **Mutation scope:** which lenses can be supported with proven local storage and function parameter transformations?

5. **Higher-order scope:** how much callback specialization and capture lifting belongs in the first useful subset?

6. **Resource types:** how should samplers participate in Laminar typing and DI while respecting GLSL's opaque-type restrictions?

7. **Failure behavior:** reject all potentially trapping operations initially, or define a small explicit shader failure mechanism?

8. **Target scope:** keep the first implementation focused on fragment shaders, then add vertex shaders and other GLSL profiles as separate stages?

The recommended starting point is a fragment shader with time and resolution supplied through DI, explicit numeric semantics, and a generated host interface. This is small enough to validate the architecture while exercising the feature that makes the design distinctive.

## References

### Laminar implementation

- [`src/boundary-targets.ts`](../../src/boundary-targets.ts), [`src/boundary/target.ts`](../../src/boundary/target.ts): how a profile is registered.
- [`src/specialize/specialize.ts`](../../src/specialize/specialize.ts), [`lower-needs.ts`](../../src/specialize/lower-needs.ts): specialization and dependency passing.
- [`src/backend/imperative/tail-calls.ts`](../../src/backend/imperative/tail-calls.ts): the shared self-tail-call pass, which works on finished statements.
- [`src/scalars.ts`](../../src/scalars.ts), [`src/runtime-imports.ts`](../../src/runtime-imports.ts): numeric types and operations.
- [Dependency injection](../done/dependency-injection-plan.md) and [numeric types](../done/numeric-types-plan.md): the implemented designs.
- [Platform author guide](../platform-author-guide.md).

### Graphics specifications

[OpenGL ES Shading Language 3.00 specification](https://registry.khronos.org/OpenGL/specs/es/3.0/GLSL_ES_Specification_3.00.pdf): §3.8 reserves `double`; §4 describes types and storage qualifiers; §6.1 describes function calling and prohibits recursion; §8 specifies built-in functions.

[WebGL 2 specification](https://registry.khronos.org/webgl/specs/2.0/) defines the browser environment and its GLSL ES requirements.
