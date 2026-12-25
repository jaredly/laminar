#!/usr/bin/env bun
// Build the Rust library and describe it to pkg-config, which is how the c-native assembly finds
// native libraries. Prints the directory to put on PKG_CONFIG_PATH:
//
//   export PKG_CONFIG_PATH="$(bun examples/platforms/ratatui/build-host.ts)"
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const crate = join(import.meta.dir, 'platform/host/rust');
const target = join(crate, 'target');

export function buildHost(): string {
    const result = spawnSync(
        'cargo',
        [
            'rustc',
            '--release',
            '--locked',
            '--target-dir',
            target,
            '--',
            '--print',
            'native-static-libs',
        ],
        { cwd: crate, encoding: 'utf8' },
    );
    if (result.status !== 0) throw Error(result.error?.message ?? result.stderr);
    // The system libraries that the Rust standard library needs. Cargo repeats this note even when
    // nothing was rebuilt.
    const libs = /native-static-libs: (.*)/.exec(result.stderr)?.[1];
    if (libs === undefined)
        throw Error(`cargo did not list the native libraries:\n${result.stderr}`);

    const output = join(target, 'release');
    const archive = join(output, 'liblaminar_ratatui.a');
    const include = join(crate, 'include');
    // The assembler's build cache knows a library only by its version, so the version has to change
    // with the contents. Otherwise a rebuilt library would leave a stale executable.
    const hash = createHash('sha256')
        .update(readFileSync(archive))
        .update(readFileSync(join(include, 'laminar_ratatui.h')))
        .digest('hex')
        .slice(0, 16);
    writeFileSync(
        join(output, 'laminar_ratatui.pc'),
        [
            'Name: laminar_ratatui',
            'Description: C ABI over a subset of ratatui, for the local:ratatui platform',
            `Version: 0.1.0-${hash}`,
            `Cflags: -I"${include}"`,
            `Libs: "${archive}" ${libs}`,
            '',
        ].join('\n'),
    );
    return output;
}

if (import.meta.main) console.log(buildHost());
