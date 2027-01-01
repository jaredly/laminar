/**
 * What `StringBuilder` allocates, copies and shares in C. What its programs give is in
 * `test/string-builder.test.ts`. `resourceMetrics` runs each under the sanitizers too, where a
 * buffer that is not freed fails: the counters have only its cell.
 */
import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emitCReferenceSource } from '@/src/backends/c/boundary.ts';
import { emitC } from '@/src/backends/c/emit.ts';
import { validateBoundary } from '@/src/boundary/index.ts';
import { executionEnabled, expectRun } from '../backend/backends.ts';
import { checkedEntry } from '../backend/checked-entry.ts';
import { compileSource } from '../backend/checked-source.ts';
import { resourceMetrics } from '../backend/resource-metrics.ts';
import {
    builderSamples,
    reportedBuilder,
    type BuilderSample,
} from '../backend/string-builder-samples.ts';
import { cTestTarget } from '../backend/test-target.ts';
import { buildBoundaryFixture } from '../boundary/fixture.ts';
import { boundaryEffectAliases, cNativeTarget } from '../boundary/helpers.ts';

/** Appends one byte `n` times. */
const loop = (n: number) => `{
    let mut out = StringBuilder.empty()
    for i in 0..${n} { StringBuilder.append(~out, 'a') }
    StringBuilder.take(~out)
}`;

/** Copies of a builder that is then written again, held more than once. */
const shared = `fn hold(b) {
    let mut c = dup(~b)
    StringBuilder.append(~c, "!")
    (b, StringBuilder.take(~c), b)
}
{
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, "a")
    let kept = dup(~out)
    let pair = (kept, kept)
    StringBuilder.append(~out, "b")
    let again = dup(~out)
    StringBuilder.append(~out, "c")
    let text = StringBuilder.take(~out)
    StringBuilder.append(~out, "d")
    let frozen = out
    (kept, pair, again, text, hold(kept), (frozen, frozen))
}`;
const sharedResult = ['a', ['a', 'a'], 'ab', 'abc', ['a', 'a!', 'a'], ['d', 'd']];

const emit = (source: string) => emitC(compileSource(source, { target: cTestTarget() }).concrete());

it('appends to the buffer, with no string in between', () => {
    const code = emit(`fn add(mut ~out, i) { StringBuilder.append(~out, (i, 1.5, true)) }
{ let mut out = StringBuilder.empty()
  add(~out, 1)
  StringBuilder.byteCount(~out) }`);
    expect(code).toContain('builder_number(builder, arg1.item1);');
    // Nothing here is a string, so the program has no code for one.
    expect(code).not.toContain('string_new');
    expect(code).not.toContain('builder_finish');
});

it('leaves out of a program what it does not use of a builder', () => {
    expect(emit('"x=${1}"')).not.toMatch(/builder_(cell|take|drop|dup|share|byte_count)/);
    expect(emit('"x=${1}"')).not.toContain('print_builder');
});

it('gives no name of its runtime to the program', () => {
    const code = emit(`fn builder_cell(n: Int) { n + 1 }
fn builder_take(n: Int) { if n == 0 { 0 } else { builder_take(n - 1) } }
{ let mut out = StringBuilder.empty()
  StringBuilder.append(~out, builder_cell(1))
  StringBuilder.append(~out, builder_take(2))
  StringBuilder.take(~out) }`);
    expect(code.match(/^string_builder \*builder_cell\(.*\{$/gm)).toHaveLength(1);
    expect(code.match(/^laminar_string \*builder_take\(.*\{$/gm)).toHaveLength(1);
});

describe.skipIf(!executionEnabled('native'))('string builders in C', () => {
    it('makes one block for the cell and one for the text', async () => {
        const { results, metrics } = await resourceMetrics(loop(10));
        expect(results).toEqual(['a'.repeat(10)]);
        // The cell is three words, and a string has one and its bytes. Nothing outgrew the buffer.
        expect(metrics).toMatchObject({
            allocations: 2,
            frees: 2,
            liveBytes: 0,
            payloadBytes: 24 + 8 + 10,
            retains: 0,
            releases: 2,
            copiedBytes: 10,
        });
    });

    it('allocates nothing for a builder that is never written', async () => {
        const { results, metrics } = await resourceMetrics(`{
    let mut out = StringBuilder.empty()
    let mut copy = dup(~out)
    (StringBuilder.byteCount(~out), StringBuilder.take(~copy), out)
}`);
        expect(results).toEqual([[0, '', '']]);
        expect(metrics).toMatchObject({ allocations: 0, retains: 0, releases: 0 });
    });

    it('copies in proportion to the text, however many appends make it', async () => {
        const copied: number[] = [];
        for (const n of [1000, 2000, 4000, 8000]) {
            const { metrics } = await resourceMetrics(loop(n));
            // The text once, and less than twice its length as the buffer doubles.
            expect(metrics.copiedBytes).toBeGreaterThan(n);
            expect(metrics.copiedBytes).toBeLessThan(3 * n);
            expect(metrics.allocations).toBe(2);
            copied.push(metrics.copiedBytes);
        }
        for (const [k, bytes] of copied.slice(1).entries())
            expect(bytes / copied[k]!).toBeCloseTo(2, 1);
    });

    it('never shows a later append to a shared holder', async () => {
        await expectRun('reference', shared, { expected: sharedResult });
        await expectRun('native', shared, { expected: sharedResult });
    });

    it.each<BuilderSample>([
        ...builderSamples,
        reportedBuilder,
        ['shares copies', shared, sharedResult],
    ])('frees everything when it %s', async (_, source) => {
        const { metrics } = await resourceMetrics(checkedEntry(source));
        expect(metrics.liveBlocks).toBe(0);
        expect(metrics.liveBytes).toBe(0);
        expect(metrics.releases).toBe(metrics.allocations + metrics.retains);
    });

    it('frees a builder that an opaque type hides with its instance', () => {
        const built = buildBoundaryFixture({
            root: '/main.lm',
            modules: {
                '/main.lm': 'import Probe\n()',
                '/Probe.lm': `type Probe = {}
impl Probe {
    type opaque Page = {out: StringBuilder}
}
start :: () => mut Probe.Page
fn start() { Probe.Page.({out: StringBuilder.empty()}) }
add :: (mut ~Probe.Page, Int) => ()
fn add(mut ~page, n) { StringBuilder.append(~page.out, (n, "text")) }
`,
            },
            operations: [],
            exports: [{ name: 'start' }, { name: 'add' }],
            profile: 'c-native',
            target: cNativeTarget,
            abiVersion: 3,
            ownerId: 'fixture',
            effectAliases: boundaryEffectAliases,
        });
        const valid = validateBoundary(built.program, {
            ...built.spec,
            bindings: {
                kind: 'parsed',
                file: {
                    schemaVersion: 1,
                    abiVersion: 3,
                    hosted: [],
                    exports: built.exports.map(({ definition }, n) => ({
                        definition,
                        symbol: ['Start', 'Add'][n]!,
                    })),
                },
            },
        });
        if (!valid.ok) throw Error(JSON.stringify(valid.diagnostics));
        const emitted = emitCReferenceSource({
            ...valid.value,
            conventions: { ...valid.value.conventions, entryPolicy: 'repeatable' },
        });
        const root = mkdtempSync(join(tmpdir(), 'laminar-string-builder-'));
        try {
            mkdirSync(join(root, 'laminar_generated'));
            for (const [name, text] of Object.entries({
                'laminar_generated/bindings.h': emitted.header,
                'laminar_generated/bindings_internal.h': emitted.internalHeader,
                'laminar_generated/bindings.c': emitted.bindings,
                'laminar_generated/program.c': emitted.program,
                'host.c': HOST,
            }))
                writeFileSync(join(root, name), text);
            const run = (command: string, args: string[]) => {
                const out = spawnSync(command, args, { cwd: root, encoding: 'utf8' });
                if (out.status !== 0) throw Error(`${command}: ${out.error ?? out.stderr}`);
                return out.stdout;
            };
            for (const pooled of [0, 1]) {
                run('clang', [
                    ...['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic', '-O1'],
                    ...['-fsanitize=address,undefined', '-fno-sanitize-recover=all'],
                    `-DLM_POOLED=${pooled}`,
                    'host.c',
                    'laminar_generated/program.c',
                    'laminar_generated/bindings.c',
                    ...['-pthread', '-lm', '-o', `host${pooled}`],
                ]);
                expect(run(`./host${pooled}`, [])).toBe('OK\n');
            }
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    }, 60000);
});

/** Drops one page and a copy of it, and leaves another to the instance. */
const HOST = `#include "laminar_generated/bindings.h"
#include <assert.h>
#include <stdio.h>

static lm_Probe_Page page(lm_instance *instance) {
    lm_Start_outcome out;
    assert(Start(instance, &out) == LM_STATUS_OK);
    lm_Probe_Page page = out.as.ok.value;
    for (int n = 0; n < 200; n++) {
        lm_Add_outcome added;
        assert(Add(instance, &page, n, &added) == LM_STATUS_OK);
    }
    return page;
}

int main(void) {
    lm_host host = {0};
    lm_instance *instance;
    lm_failure failure;
    assert(lm_create(&host, &instance, &failure) == LM_STATUS_OK);
    lm_Probe_Page dropped = page(instance);
    assert(lm_begin(instance) == LM_STATUS_OK);
    lm_Probe_Page copy = lm_Probe_Page_dup(dropped);
    lm_Probe_Page_drop(dropped);
    lm_Probe_Page_drop(copy);
    assert(lm_end(instance) == LM_STATUS_OK);
    page(instance);
    assert(lm_destroy(instance) == LM_STATUS_OK);
    puts("OK");
}
`;
