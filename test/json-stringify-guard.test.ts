// Guard against JSON.stringify returning to compiler analysis code. Analysis builds keys with
// src/keys.ts, compares values with structuralEqual and searches IR by walking it. Cache files,
// content hashes, emitted source, host protocols, printed IR and diagnostics may keep it; those
// files are listed below with the reason.
//
// The scan is textual, line by line: a line whose trimmed text starts with `//`, `*` or `/*` is
// skipped as a comment. It does not parse the source, so an occurrence inside a string literal
// or a trailing comment still counts. Generated parser files under src/frontend are scanned too;
// they contain no occurrences.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'bun:test';

const repoRoot = join(import.meta.dir, '..');
const SRC = join(repoRoot, 'src');

/** Files allowed to call JSON.stringify, grouped by why. */
const ALLOWED_GROUPS: readonly { reason: string; files: readonly string[] }[] = [
    {
        reason: 'Android build tooling: quotes values in diagnostics and writes build configuration',
        files: [
            'src/backend/host.ts',
            'src/backends/c/android-assembly.ts',
            'src/backends/c/android-config.ts',
            'src/backends/c/android-package.ts',
            'src/backends/c/android-run.ts',
        ],
    },
    {
        reason: 'Emitted target source: emitters quote names and literals in generated code, write build records and format backend diagnostics',
        files: [
            'src/backend/boundary-reference.ts',
            'src/backend/boundary-wire.ts',
            'src/backends/c/assembly.ts',
            'src/backends/c/build.ts',
            'src/backends/c/lower/counters.ts',
            'src/backends/c/lower/instructions.ts',
            'src/backends/c/lower/print.ts',
            'src/backends/go/assembly.ts',
            'src/backends/go/build.ts',
            'src/backends/go/lower/hot.ts',
            'src/backends/go/lower/instructions.ts',
            'src/backends/go/lower/native-wrappers.ts',
            'src/backends/go/lower/print.ts',
            'src/backends/js/emit.ts',
            'src/backends/ts/assembly.ts',
            'src/backends/ts/boundary-bindings.ts',
            'src/backends/ts/boundary-host-adapter.ts',
            'src/backends/ts/boundary-reuse.ts',
            'src/backends/ts/boundary.ts',
            'src/backends/ts/build.ts',
            'src/backends/ts/copiers.ts',
            'src/backends/ts/hashers.ts',
            'src/backends/ts/lower/assemble.ts',
            'src/backends/ts/lower/branches.ts',
            'src/backends/ts/lower/calls.ts',
            'src/backends/ts/lower/exports.ts',
            'src/backends/ts/lower/function.ts',
            'src/backends/ts/lower/hosted.ts',
            'src/backends/ts/lower/instructions.ts',
            'src/backends/ts/lower/lenses.ts',
            'src/backends/ts/lower/patterns.ts',
            'src/backends/ts/lower/places.ts',
            'src/backends/ts/reference.ts',
            'src/backends/ts/runtime.ts',
            'src/backends/ts/scalars.ts',
            'src/backends/ts/syntax.ts',
            'src/backends/ts/types.ts',
            'src/backends/ts/wire.ts',
            'src/backends/wasm/assembly.ts',
            'src/backends/wasm/boundary.ts',
            'src/backends/wasm/bridge.ts',
            'src/backends/wasm/build.ts',
            'src/backends/wasm/encode.ts',
            'src/backends/wasm/loader.ts',
            'src/backends/wasm/lower/state.ts',
            'src/backends/wasm/lower/values.ts',
            'src/backends/wasm/print.ts',
            'src/backends/wasm/run.ts',
            'src/default-platform.ts',
            'src/dev/facade.ts',
            'src/frontend/schema-derive.ts',
            'src/schema-js.ts',
        ],
    },
    {
        reason: 'Boundary and platform host protocols: manifests, bindings, wire plans and their validation diagnostics',
        files: [
            'src/boundary/assemble/artifact.ts',
            'src/boundary/assemble/assemble.ts',
            'src/boundary/assemble/inputs.ts',
            'src/boundary/assemble/manifest.ts',
            'src/boundary/assemble/path.ts',
            'src/boundary/assemble/runner.ts',
            'src/boundary/bindings.ts',
            'src/boundary/emit/index.ts',
            'src/boundary/emit/wire-plan.ts',
            'src/boundary/transfer.ts',
            'src/boundary/validate.ts',
            'src/platform-project.ts',
        ],
    },
    {
        reason: 'Cache files, build records and tooling manifests serialized as JSON',
        files: [
            'src/build-cache.ts',
            'src/build.ts',
            'src/cache-command.ts',
            'src/cache-types.ts',
            'src/cache/item-codec.ts',
            'src/cache/item-store.ts',
            'src/dev/host-check.ts',
            'src/emit-cache.ts',
            'src/item-cache.ts',
            'src/unit-cache.ts',
        ],
    },
    {
        reason: 'Content hashes and identity strings: JSON text is hashed or compared as a whole, never used as an analysis key',
        files: [
            'src/boundary/fingerprint.ts',
            'src/constant-keys.ts',
            'src/dev/inputs.ts',
            'src/frontend/check-keyer.ts',
            'src/frontend/item-graph.ts',
            'src/hot/compiled/watch.ts',
            'src/runtime/fingerprint.ts',
            'src/schema/spec.ts',
        ],
    },
    {
        reason: 'Printed IR, diagnostics and error messages',
        files: [
            'src/browser-host-interpreter.ts',
            'src/concrete-ir/print-concrete.ts',
            'src/dev/swap-key.ts',
            'src/entry-boundary.ts',
            'src/go-deps.ts',
            'src/linear-ir/print-linear.ts',
            'src/linear-ir/verify-linear-types.ts',
            'src/optimized-ir/print.ts',
            'src/platform-generated.ts',
            'src/platform/manifest.ts',
            'src/wasm-program.ts',
        ],
    },
];

const ALLOWED_FILES = ALLOWED_GROUPS.flatMap((group) => group.files);

/** Every `.ts` file under src/, as repository-relative POSIX paths. */
function sourceFiles(directory: string = SRC): string[] {
    const found: string[] = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const full = join(directory, entry.name);
        if (entry.isDirectory()) found.push(...sourceFiles(full));
        else if (entry.isFile() && entry.name.endsWith('.ts'))
            found.push(relative(repoRoot, full).split(sep).join('/'));
    }
    return found.sort();
}

/** `path:line` for each line that calls JSON.stringify outside a comment-only line. */
function occurrences(path: string, text: string): string[] {
    const hits: string[] = [];
    text.split(/\r?\n/).forEach((line, index) => {
        if (!line.includes('JSON.stringify')) return;
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
        hits.push(`${path}:${index + 1}`);
    });
    return hits;
}

/** Offending hits not covered by the allowlist, and allowlisted files that have no hit. */
function compare(files: ReadonlyMap<string, string>, allowed: readonly string[]) {
    const listed = new Set(allowed);
    const hitsByFile = new Map<string, string[]>();
    for (const [path, text] of files) {
        const hits = occurrences(path, text);
        if (hits.length > 0) hitsByFile.set(path, hits);
    }
    const unlisted = [...hitsByFile]
        .filter(([path]) => !listed.has(path))
        .flatMap(([, hits]) => hits);
    const stale = [...listed].filter((path) => !hitsByFile.has(path)).sort();
    return { unlisted, stale, hitsByFile };
}

describe('JSON.stringify stays out of compiler analysis code', () => {
    const files = new Map(
        sourceFiles().map((path) => [path, readFileSync(join(repoRoot, path), 'utf8')]),
    );
    const { unlisted, stale, hitsByFile } = compare(files, ALLOWED_FILES);

    it('reads the files it checks', () => {
        expect(files.size).toBeGreaterThan(400);
        expect(files.has('src/keys.ts')).toBe(true);
        // Generated parser files are scanned and currently need no allowlist entry.
        expect(files.has('src/frontend/laminar-parser.ts')).toBe(true);
        expect(files.has('src/frontend/laminar-syntax.ts')).toBe(true);
        expect(hitsByFile.has('src/keys.ts')).toBe(false);
    });

    it('has no JSON.stringify outside the allowlist', () => {
        expect(
            unlisted,
            'JSON.stringify in compiler analysis code: use the key encoder, structuralEqual or an IR walk, or add a serialization file to ALLOWED_GROUPS with its reason',
        ).toEqual([]);
    });

    it('lists every allowed file once, sorted, with a reason, and none is stale', () => {
        for (const group of ALLOWED_GROUPS) {
            expect(group.reason.length).toBeGreaterThan(0);
            expect(group.files).toEqual([...group.files].sort());
        }
        expect(new Set(ALLOWED_FILES).size).toBe(ALLOWED_FILES.length);
        expect(stale).toEqual([]);
    });

    it('the checks fail when they should', () => {
        const guard = (files: Record<string, string>, allowed: string[]) =>
            compare(new Map(Object.entries(files)), allowed);
        const hit = guard(
            {
                'src/frontend/check.ts': 'const a = 1;\nconst k = JSON.stringify(value);\n',
                'src/backends/ts/build.ts': 'const q = JSON.stringify;\n',
            },
            ['src/backends/ts/build.ts'],
        );
        expect(hit.unlisted).toEqual(['src/frontend/check.ts:2']);
        expect(hit.stale).toEqual([]);
        // Comment-only lines are ignored, and an allowlist entry with no occurrence is stale.
        const comments = guard({ 'src/a.ts': '/* JSON.stringify */\n * JSON.stringify\n' }, [
            'src/keys.ts',
        ]);
        expect(comments.unlisted).toEqual([]);
        expect(comments.stale).toEqual(['src/keys.ts']);
        // Limitation: a trailing comment on a code line still counts.
        const trailing = guard({ 'src/a.ts': 'const x = 1; // JSON.stringify\n' }, []);
        expect(trailing.unlisted).toEqual(['src/a.ts:1']);
    });
});
