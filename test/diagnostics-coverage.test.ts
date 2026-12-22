/**
 * Every code the front end can report has a program in `diagnostics/codes/`, so that what it
 * says is reviewed, unless it is listed here with why no program reaches it.
 */
import { expect, it } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Graph/host failures require multiple files or explicit hosts. Reviewed behavior is covered
// in modules.test.ts rather than single-source diagnostic fixtures.
const moduleDiagnostics = new Set([
    'import-conflict',
    'private-type-leak',
    // Representation access needs an importer; opaque-representation.test.ts audits its routes.
    'opaque-representation',
    'unknown-exposure',
    'import-path',
    'import-not-found',
    'import-case',
    'import-cycle',
    'import-program',
    'import-position',
    'module-type',
    'module-expression',
    'integer-policy-mismatch',
    'unknown-mode',
    'unknown-ints',
    // `derive schema` needs the injected Schema module, which only a program host provides.
    'schema-mode',
]);
const unreachable: Record<string, string> = {
    // Legacy pure checker only. Remove these with the policy branches in phase 8.
    'dual-only': 'the pure rewrite reports pure-syntax instead',
    'pure-constant': 'the pure rewrite reports pure-syntax instead',
    'function-copy': 'reusable functions are copyable',
    'local-function-dependency': 'injecting a captured mutable binding reports shared-closure',
    'alias-shape': 'guards an invariant of aliases that other checks keep first',
    'invalid-ir': 'the typed IR verifier, which only a fault in the compiler fails',
    'open-import': 'lowering, which only a fault in the checker fails',
    'open-signature': 'checks signatures that come from outside the source',
    'record-erasure': 'a pass for the legacy decomposition',
    'resource-parameterized':
        'guards an invariant of `type resource`, whose grammar takes no type parameters',
    'row-kind': 'no program found: other row rules refuse one first',
    'typed-lowering': 'lowering, which only a fault in the checker fails',
    'union-erasure': 'a pass for the legacy decomposition',
    'unnamed-definition': 'only `Checker.define` reports it, which no source reaches',
    'unsupported-alias': 'no program found: other lens rules refuse one first',
    'unsupported-lens-case': 'no program found: borrowed matches are rewritten first',
    'unsupported-lens-pattern': 'no program found: borrowed matches are rewritten first',
    'unsupported-owned-lens': 'a limit of lowering, with no known program that meets it',
    'method-not-callable':
        'only the phase-1 method lookup reports it; inference selects the member in phase 2',
    'invalid-elaboration':
        'guards the retained elaboration metadata; only a fault in the checker or a backend fails it',
    'invalid-signature':
        'only `elaborateSignature` reports it, for a platform contract signature whose parse already succeeded',
    // These say why a `rejects` block failed; `testing.test.ts` has them.
    'early-rejection': 'only a `rejects` block reports it',
    'wrong-code': 'only a `rejects` block reports it',
    'wrong-message': 'only a `rejects` block reports it',
};

const root = join(import.meta.dir, '..');
const files = [
    ...readdirSync(join(root, 'src/frontend'))
        .filter((f) => f.endsWith('.ts') && f !== 'laminar-parser.ts')
        .map((f) => `src/frontend/${f}`),
    'src/frontend.ts',
    'src/modules.ts',
    'src/module-check.ts',
    'src/module-path.ts',
    'src/module-filesystem.ts',
    'src/throws.ts',
    'src/typed-ir/lower-typed.ts',
    'src/typed-ir/verify-ir.ts',
];

const code = '[a-z]+(?:-[a-z]+)+';
/** The ways the sources name a code where they raise it. */
const raised = [
    // `this.error('code', ...)`, `new TypeDiagnostic('code', ...)` and the like.
    new RegExp(`(?:\\berror|Diagnostic|ModuleHostError|\\bfail)\\(\\s*'(${code})'`, 'g'),
    // A code kept with its message, to be raised later.
    new RegExp(`\\[\\s*'(${code})',\\s*['\`]`, 'g'),
    // One of two codes.
    new RegExp(`\\?\\s*'(${code})'\\s*:\\s*'${code}'`, 'g'),
    new RegExp(`\\?\\s*'${code}'\\s*:\\s*'(${code})'`, 'g'),
];

it('has a program for every code, or says why none reaches it', () => {
    const found = new Set<string>();
    for (const file of files) {
        const source = readFileSync(join(root, file), 'utf8');
        for (const pattern of raised)
            for (const match of source.matchAll(pattern)) found.add(match[1]!);
    }
    const directory = join(import.meta.dir, 'diagnostics/codes');
    const covered = new Set(
        readdirSync(directory)
            .filter((f) => f.endsWith('.txt'))
            .filter((f) =>
                readFileSync(join(directory, f), 'utf8').includes(` error [${f.slice(0, -4)}]:`),
            )
            .map((f) => f.slice(0, -4)),
    );
    expect(found.size).toBeGreaterThan(90);
    expect(
        [...found]
            .filter((c) => !covered.has(c) && !moduleDiagnostics.has(c) && !(c in unreachable))
            .sort(),
    ).toEqual([]);
    // Nothing is listed that now has a program.
    expect([...covered].filter((c) => c in unreachable)).toEqual([]);
});
