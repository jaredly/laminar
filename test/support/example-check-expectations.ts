// Data-only classifications for the examples corpus gate. Paths are relative to `examples/`.
// The compiler never reads this table; `scripts/check-examples.ts` and its test enforce it.

/** Single-file teaching examples checked with `--pure` instead of plain `check`. */
export const pureExamples = [
    'pure/1-plain-fns.lm',
    'pure/2-little-lens.lm',
    'pure/mandelbrot-pure.lm',
    'pure/tic-tac-toe-pure.lm',
] as const;

/**
 * Deliberate failures (hostile/leaky/trap/abort fixtures) and the exact diagnostic codes their
 * check must report. They are expected to stay rejected; do not repair these files.
 */
export const expectedErrorExamples: Readonly<Record<string, readonly string[]>> = {
    // Trap applications and transaction aborts built with deferred type errors.
    'platforms/go-http/apps/trap.lm': ['type-mismatch'],
    'platforms/sqlite-repl/apps/trap.lm': ['type-mismatch'],
    'platforms/sqlite/apps/bank-abort.lm': ['type-mismatch'],
    'platforms/tea-ui/apps/fatal/main.lm': ['type-mismatch'],
    'platforms/worker-queue/apps/trap.lm': ['type-mismatch'],

    // Cross-platform libraries rejected under a platform that does not expose `Fs`.
    'platforms/restricted/cross/fs-portable.lm': ['import-path'],
    'platforms/restricted/cross/fs-walkthrough.lm': ['import-path'],

    // Hostile fixtures: attempted escapes from the restricted platform's authority.
    'platforms/restricted/hostile/first-class-let/main.lm': ['undeclared-effect'],
    'platforms/restricted/hostile/first-class-param/main.lm': ['undeclared-effect'],
    'platforms/restricted/hostile/inject-launder/main.lm': ['undeclared-effect'],
    'platforms/restricted/hostile/legacy-builtin/Lib.lm': ['platform/unauthorized-operation'],
    'platforms/restricted/hostile/legacy-builtin/main.lm': ['platform/unauthorized-operation'],
    'platforms/restricted/hostile/lib-effect-decl/Lib.lm': ['platform/unauthorized-effect'],
    'platforms/restricted/hostile/lib-effect-decl/main.lm': ['platform/unauthorized-effect'],
    'platforms/restricted/hostile/lib-hosted-decl/Lib.lm': ['platform/unauthorized-hosted'],
    'platforms/restricted/hostile/lib-hosted-decl/main.lm': ['platform/unauthorized-hosted'],
    'platforms/restricted/hostile/lib-own-platform/Lib.lm': ['module-expression'],
    'platforms/restricted/hostile/lib-own-platform/main.lm': ['platform/header-context'],
    'platforms/restricted/hostile/lib-private-import/Lib.lm': ['import-path'],
    'platforms/restricted/hostile/lib-private-import/main.lm': ['import-path'],
    'platforms/restricted/hostile/lib-pure-annotated/Lib.lm': ['undeclared-effect'],
    'platforms/restricted/hostile/lib-pure-annotated/main.lm': ['undeclared-effect'],
    'platforms/restricted/hostile/lib-resource-decl/Handle.lm': [
        'module-type',
        'platform/unauthorized-resource',
    ],
    'platforms/restricted/hostile/lib-resource-decl/main.lm': [
        'module-type',
        'platform/unauthorized-resource',
    ],
    'platforms/restricted/hostile/lib-shadow-fs/Fs.lm': ['platform/unauthorized-hosted'],
    'platforms/restricted/hostile/lib-shadow-fs/main.lm': ['platform/unauthorized-hosted'],
    'platforms/restricted/hostile/lib-transitive/Inner.lm': ['import-path'],
    'platforms/restricted/hostile/lib-transitive/main.lm': ['import-path'],
    'platforms/restricted/hostile/lib-unknown-package/Lib.lm': ['import-path'],
    'platforms/restricted/hostile/lib-unknown-package/main.lm': ['import-path'],
    'platforms/restricted/hostile/main-hosted-decl/main.lm': ['platform/unauthorized-hosted'],
    'platforms/restricted/hostile/needs-ambient-unannotated/main.lm': ['needs-mismatch'],
    'platforms/restricted/hostile/needs-ambient/main.lm': ['missing-dependency'],
    'platforms/restricted/hostile/no-write-operation/main.lm': ['unknown-member'],
    'platforms/restricted/hostile/private-alias/main.lm': ['import-path'],
    'platforms/restricted/hostile/private-import/main.lm': ['import-path'],
    'platforms/restricted/hostile/private-via-driver/main.lm': ['unknown-member'],
    'platforms/restricted/hostile/reexport-launder/main.lm': ['undeclared-effect'],
    'platforms/restricted/hostile/slash-escape/main.lm': ['import-path'],

    // SQLite ownership/linearity leaky variants.
    'platforms/sqlite/leaky/capture-db.lm': ['borrowed-capture'],
    'platforms/sqlite/leaky/capture-statement.lm': ['borrowed-capture'],
    'platforms/sqlite/leaky/close-borrowed-db.lm': ['unrestored-lens'],
    'platforms/sqlite/leaky/double-finalize.lm': ['use-after-move'],
    'platforms/sqlite/leaky/dup-db.lm': ['dup-linear'],
    'platforms/sqlite/leaky/finalize-borrowed-statement.lm': ['unrestored-lens'],
    'platforms/sqlite/leaky/leaked-connection.lm': ['linear-unconsumed'],
    'platforms/sqlite/leaky/leaked-statement.lm': ['linear-unconsumed'],
    'platforms/sqlite/leaky/owned-db-across-throw.lm': ['linear-live-at-throw'],
    'platforms/sqlite/leaky/return-borrowed-db.lm': ['unrestored-lens'],
    'platforms/sqlite/leaky/return-statement.lm': ['unrestored-lens'],
    'platforms/sqlite/leaky/statement-across-throw.lm': ['linear-live-at-throw'],
    'platforms/sqlite/leaky/statement-in-record.lm': ['linear-unconsumed'],
};

/**
 * A library intentionally shared across platforms that disagree on what it imports. Pin its
 * inferred context to the consumer under which it is valid.
 */
export const applicationAnchors: Readonly<Record<string, string>> = {
    'platforms/restricted/cross/FsReport.lm': 'platforms/restricted/cross/fs-restricted.lm',
};
