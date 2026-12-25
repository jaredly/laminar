# Some signatures with no implementation were accepted

**Status:** fixed (2026-12-23). Found while removing the second checking path
([phase 7](architecture-review-steps-2-4.md)).

A signature that nothing implements was reported only when a test or an expression came right after it.
At the end of a file, or before another signature, checking dropped it without a diagnostic. `analyze` in
`src/frontend/unit-check.ts` now reports `orphan-declaration` for these too.

A type between a signature and its function does not part them: the signature applies.
