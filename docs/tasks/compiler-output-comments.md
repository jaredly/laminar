# Source comments and layout in generated code

What remains of item 12 in [compiler output readability](../done/compiler-output-readability.md).

- Add a comment with the source location above each generated function that comes from source.
- Keep runtime helpers clearly apart from program code, and put program code where a reader finds it first.

Check what the C and Go emitters already do before starting. Comments must be deterministic and must not
contain absolute paths, or build caches and snapshots will differ between machines.
