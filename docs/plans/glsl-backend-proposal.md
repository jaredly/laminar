# Laminar GLSL Backend and Shader Dependency Injection

## Proposal

Add a GLSL backend for a restricted subset of Laminar, starting with procedural fragment shaders targeting GLSL ES 3.00. Preserve type inference, generic functions, records, pattern matching, and dependency injection wherever they can compile to finite data and shader-compatible control flow.

This is a medium-sized compiler project. The existing typed IR and semantic specialization provide a useful foundation, but the later concrete IR commits to CPU representations such as double precision numbers, pointers, and closure environments. A separate shader lowering should branch before those representations are chosen.

Use Laminar dependencies to express the inputs shader helpers require. Map the shader entry's remaining needs to graphics resources through an explicit interface description. Ordinary local injection should retain its existing semantics.

The first deliverable should compile a Laminar function into a fragment shader, generate its input binding metadata, and render a small animated example. Shader support described below is proposed; the compiler currently emits C and Go.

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
| Exceptions and runtime traps | Reject initially; define any later support explicitly. |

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

### Describe the graphics source separately

A need expresses which value code requires. The entry interface describes where the graphics pipeline supplies it.

| Dependency role | Possible graphics source |
| --- | --- |
| Time, resolution, camera and lighting | Uniforms or uniform blocks |
| Vertex attributes | Vertex shader inputs |
| Interpolated values | Fragment shader inputs with interpolation metadata |
| Fragment position and similar values | Stage built-ins |
| Texture resources | Samplers with explicit resource mappings |

A value being injected does not imply that it is uniform across shader invocations. Stage legality, interpolation qualifiers, and resource restrictions belong to the shader interface and validation rules.

Two interface designs remain plausible: map ordinary names such as `time` through entry configuration, or group values under entries such as `#uniforms.time` and `#fragment.position`. Entry configuration keeps helpers less coupled to a particular graphics source. Grouping makes the source more visible. Neither requires changing the meaning of `inject`.

Prefer returning shader outputs from the entry function. A generated wrapper can assign the returned fields to fragment outputs, vertex position, and other supported stage outputs.

### Resolve needs at the host boundary

Current executable entries must need nothing, and C library exports reject unresolved needs. Introduce a dedicated shader entry API that accepts external dependencies only when its interface supplies them. Missing mappings and incompatible types should produce source-level diagnostics.

The compiler should retain the entry's named requirements before DI lowering erases them. The generated GLSL wrapper can read shader inputs, construct the dependency arguments, and invoke the lowered function. The same interface description should generate host metadata containing original dependency names, generated symbols, resource kinds, shader types, and applicable binding or location information.

Textures need special handling: GLSL samplers are opaque resources with placement restrictions. They cannot automatically use the same ordinary-record representation as scalar dependency values. Their Laminar type, copyability rules, and shader lowering must be designed explicitly.

### CPU testing

The same helpers can run with fixed values injected for time, resolution, and camera data. Once shader math intrinsics have reference implementations, this supports deterministic CPU tests. GPU comparisons must account for the chosen shader precision and any specified intrinsic differences.

## Compiler architecture

Reuse the parser, inference, ownership checks, typed IR, and the applicable parts of semantic specialization. Add a shader target profile and a dedicated entry interface instead of treating GLSL as a renamed C target.

The proposed pipeline is:

1. Check the source and select an explicitly named shader entry.

2. Resolve and retain its named needs and graphics interface metadata.

3. Specialize reachable generic code and lower dependency passing.

4. Resolve supported higher-order calls, lift captures, and eliminate supported tail recursion.

5. Validate reachable operations, finite data representations, stage rules, numeric types, and the resulting call graph.

6. Lower to a shader representation and emit GLSL declarations, helpers, and the entry wrapper.

7. Return GLSL source together with host binding metadata and source mappings.

Some eligibility checks can run early for better diagnostics; final checks must run after transformations so a source lambda or recursive helper is accepted only when it actually lowers to supported shader code.

Current `specializeProgram` invokes target validation and includes dependency lowering in its work. Reusing it therefore requires extending or separating its CPU-oriented target configuration. The current `TargetConfig` also assumes pointer width, byte order, and a C or Go ABI; shader profiles should describe their own meaningful properties.

Avoid feeding the shader emitter the existing concrete IR unchanged. That IR includes `f64` layouts, pointer fields, and callable ABIs with opaque environment pointers. Reuse analyses where useful, but choose shader data layouts before those CPU assumptions become mandatory.

The initial emitted entry can be a small wrapper around a pure color function. Keep graphics API setup in a host adapter, with declarations and bindings derived from one interface description.

## Implementation stages

### Procedural fragment shader

Choose GLSL ES 3.00, a numeric policy, and an entry interface. Support scalar arithmetic, booleans, direct helper calls, basic aggregates, an output color, and a small math library. Map time and resolution through DI, emit binding metadata, and render an animated example. Unsupported reachable features should fail with source locations.

### Useful Laminar subset

Add supported tail recursion, specialization of known callbacks, simple local and field lenses, finite unions, and additional vector and matrix operations. Preserve dependency shadowing through wrappers and callbacks. Validate generated call graphs and reject unsupported storage.

### Graphics integration

Add texture sampling, a fuller vertex and fragment interface, interpolation rules, and additional host resource handling. Define stage-specific intrinsics and control-flow restrictions before exposing them. Expand portability testing and improve generated-source diagnostics.

### Effort estimate

For someone familiar with this compiler, a procedural demo could take several focused days to two weeks. A useful subset with tail recursion, static higher-order functions, math types, DI bindings, and good diagnostics would likely take several weeks. A polished graphics target with textures, stage interfaces, portability, and debugging could take a few months.

These are rough engineering estimates. Explicit numeric types, general lens support, and runtime callable support could materially expand the work. The initial demo should establish the compilation path and DI behavior before broadening the subset.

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

1. **Numeric contract:** explicit `Float32` and shader integer types, or a target-specific numeric profile? How does this fit the existing numeric-types proposal, which currently proposes a double precision `Float`?

2. **Entry interface:** configuration-based mappings for ordinary dependency names, grouped dependency records, or a combination?

3. **Input and output conventions:** which values are ordinary parameters, dependencies, returned fields, or explicitly mapped resources?

4. **Mutation scope:** which lenses can be supported with proven local storage and function parameter transformations?

5. **Higher-order scope:** how much callback specialization and capture lifting belongs in the first useful subset?

6. **Resource types:** how should samplers participate in Laminar typing and DI while respecting GLSL's opaque-type restrictions?

7. **Failure behavior:** reject all potentially trapping operations initially, or define a small explicit shader failure mechanism?

8. **Target scope:** keep the first implementation focused on fragment shaders, then add vertex shaders and other GLSL profiles as separate stages?

The recommended starting point is a fragment shader with time and resolution supplied through DI, explicit numeric semantics, and a generated host interface. This is small enough to validate the architecture while exercising the feature that makes the design distinctive.

## References

### Laminar implementation

Paths below refer to the current local TypeScript implementation.

- `ts/src/compiler.ts` — compilation entry points, C and Go dispatch, and host export restrictions.

- `ts/src/typed-ir.ts` — typed operations, functions, dependency reads, injection, and source origins.

- `ts/src/specialize.ts` — reachable semantic specialization and dependency lowering integration.

- `ts/src/lower-needs.ts` — conversion of needs into explicit dependency records and parameters.

- `ts/src/concrete-ir.ts` — CPU-oriented layouts, pointers, and callable ABIs.

- `ts/src/backend/target.ts` — current target configuration and validation.

- `ts/src/runtime-imports.ts` — numeric semantics and runtime capability declarations.

- `ts/src/go/tail-calls.ts` — existing self-tail-call transformation.

- `ts/docs/done/dependency-injection-plan.md` — implemented DI design and recorded differences.

- `ts/docs/plans/numeric-types-plan.md` — proposed numeric types, distinct from current implementation.

### Graphics specifications

[OpenGL ES Shading Language 3.00 specification](https://registry.khronos.org/OpenGL/specs/es/3.0/GLSL_ES_Specification_3.00.pdf): §3.8 reserves `double`; §4 describes types and storage qualifiers; §6.1 describes function calling and prohibits recursion; §8 specifies built-in functions.

[WebGL 2 specification](https://registry.khronos.org/webgl/specs/2.0/) defines the browser environment and its GLSL ES requirements.
