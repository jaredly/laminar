// Derives the vendored SQLite sources (platform/host/c/vendor) from an unmodified amalgamation.
//
//   bun tools/vendor-sqlite.ts <directory holding sqlite3.c and sqlite3.h> <output directory>
//
// The platform assembler scans every file under an include root and accepts only literal
// `#include <x>` / `#include "x"` lines that resolve inside the declared roots, with no trailing
// text. The stock amalgamation breaks all three rules, in branches this platform never compiles
// (Windows, MinGW, Tcl, autoconf and a user-supplied include). This script applies exactly the
// following mechanical, semantics-preserving rewrites and nothing else, and refuses to run on
// input other than the pinned original:
//
//   1. `#include <x> /* comment */`      ->  `#include <x>`
//   2. `#include "x"` for a header that is not shipped (mingw.h, _mingw.h, sqlite_cfg.h,
//      windows.h, tclsqlite.h, sqlite3rtree.h)  ->  `#include <x>` (system-header form)
//   3. `# include INC_STRINGIFY(SQLITE_CUSTOM_INCLUDE)`  ->  `# error ...` (a non-literal include;
//      the macro is never defined by this platform)
//
// The pinned input is the amalgamation of SQLite 3.53.3 (source id 2026-06-26 d4c0e51e...)
// shipped in the better-sqlite3 13.0.1 npm package (deps/sqlite3/), npm shasum
// 7e537f7ec14f0bb419b6cd666b666d6bc00bbc1e. See host/c/vendor/Readme.md.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const ORIGINAL: Record<string, string> = {
    'sqlite3.c': '05740b9b59faec55fa8fff99c4a5e4b166c96ff15700afac814d248babf477ce',
    'sqlite3.h': '4ff81af4849acabc76fc8349abb926814395072617ca18e08800abf734ab7612',
};

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const UNSHIPPED = new Set([
    'mingw.h',
    '_mingw.h',
    'sqlite_cfg.h',
    'windows.h',
    'tclsqlite.h',
    'sqlite3rtree.h',
]);

/** The transformed text of one file. Pure, so the test can re-derive it. */
export function rewrite(text: string): string {
    return text
        .split('\n')
        .map((line) => {
            if (/^\s*#\s*include\s+INC_STRINGIFY\(SQLITE_CUSTOM_INCLUDE\)\s*$/.test(line))
                return '# error SQLITE_CUSTOM_INCLUDE is not supported by the Laminar vendoring';
            const angle = /^(\s*#\s*include\s+<[^>]+>)\s*\/\*.*\*\/\s*$/.exec(line);
            if (angle) return angle[1]!;
            const quoted = /^(\s*#\s*include\s+)"([^"]+)"\s*(\/\*.*\*\/)?\s*$/.exec(line);
            if (quoted && UNSHIPPED.has(quoted[2]!)) return `${quoted[1]}<${quoted[2]}>`;
            return line;
        })
        .join('\n');
}

if (import.meta.main) {
    const [from, to] = process.argv.slice(2);
    if (!from || !to) throw Error('usage: vendor-sqlite.ts <input directory> <output directory>');
    mkdirSync(to, { recursive: true });
    for (const [name, expected] of Object.entries(ORIGINAL)) {
        const text = readFileSync(join(from, name), 'utf8');
        if (sha(text) !== expected) throw Error(`${name} is not the pinned SQLite 3.53.3 original`);
        const out = rewrite(text);
        writeFileSync(join(to, name), out);
        console.log(`${name} ${sha(out)}`);
    }
}
