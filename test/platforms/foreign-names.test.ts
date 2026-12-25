// docs/plans/platform-config-conventions-plan.md, phases 1 and 3: every symbol comes from the Laminar
// name, and an adapter that still states a table is refused.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { tsTarget } from '@/src/backend/target.ts';
import type { BoundaryProfile } from '@/src/boundary/types.ts';
import { CompileError } from '@/src/core/errors.ts';
import { prepareDefaultPlatform } from '@/src/default-platform.ts';
import { prepareProject, runProject } from '@/src/platform-project.ts';
import { foreignName } from '@/src/platform/foreign-names.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { contractCheckTarget } from '@/src/platform-target.ts';
import { registerBundledPlatform } from '@/web/bundled-platforms.ts';
import { checkPlaygroundSource } from '@/web/platform.ts';
import { backendAvailable } from '../backend/backends.ts';
import { MemoryModuleHost } from '../module-check.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe('the naming rule', () => {
    for (const [name, c, go, camel] of [
        ['Console.print', 'console_print', 'ConsolePrint', 'consolePrint'],
        ['Stmt.columnText', 'stmt_column_text', 'StmtColumnText', 'stmtColumnText'],
        ['Random.nextU32', 'random_next_u32', 'RandomNextU32', 'randomNextU32'],
        ['Http.readHTTPBody', 'http_read_http_body', 'HttpReadHTTPBody', 'httpReadHTTPBody'],
        ['HTTP2.get', 'http2_get', 'HTTP2Get', 'http2Get'],
        ['Hash.sha256Sum', 'hash_sha256_sum', 'HashSha256Sum', 'hashSha256Sum'],
        ['Db.Stmt.run', 'db_stmt_run', 'DbStmtRun', 'dbStmtRun'],
        ['A.foo_bar', 'a_foo_bar', 'AFooBar', 'aFooBar'],
        ['A._foo__bar', 'a_foo_bar', 'AFooBar', 'aFooBar'],
        ['platformRun', 'platform_run', 'PlatformRun', 'platformRun'],
    ] as const)
        test(name, () => {
            expect(foreignName(name, 'c-native')).toBe(c);
            expect(foreignName(name, 'go-native')).toBe(go);
            for (const profile of [
                'ts-node',
                'ts-browser',
                'wasm-direct-node',
                'wasm-direct-browser',
            ] as const)
                expect(foreignName(name, profile)).toBe(camel);
        });

    test('refuses characters it would have to drop', () => {
        for (const name of ["Console.print'", 'Console.__', 'Console.é', 'Console.', ''])
            expect(foreignName(name, 'c-native')).toBeUndefined();
    });
});

type Module = { name: string; body: string };
const contract = (exposed: string) => `platform "local:names"
requires { main :: () => Int }
exposes [${exposed}]
`;
const manifest = (modules: readonly string[], entry: string, adapter: object) =>
    JSON.stringify({
        schemaVersion: 1,
        id: 'local:names',
        root: '.',
        modules,
        entries: [entry],
        adapters: [{ id: 'one', abiVersion: 1, ...adapter }],
    });
const operationsModule = { module: 'host', entry: 'driver.ts', operations: 'host.ts' };

/** Check an application of a platform with these hosted modules, and return its symbols. */
function symbols(
    modules: readonly Module[],
    options: { profile?: BoundaryProfile; entry?: string; adapter?: object } = {},
) {
    const { profile = 'c-native', entry = 'platformRun' } = options;
    const names = modules.map((module) => module.name);
    const source = (path: string, text: string) => ({ id: path, path, text });
    const project = preparePlatformProject({
        root: source(
            '/app/main.lm',
            `app { pf: platform "../pf" }\nfn main() { 0 }\n${entry === 'main' ? '' : `fn ${entry}() { 0 }`}\n`,
        ),
        contract: source('/pf/platform.lm', contract(names[0]!)),
        config: source(
            '/pf/platform.json',
            manifest(names, entry, { profile, assembly: operationsModule, ...options.adapter }),
        ),
        host: new MemoryModuleHost(
            Object.fromEntries(
                modules.map(({ name, body }) => [
                    `/pf/${name}.lm`,
                    `type ${name} := {}\nimpl ${name} {\n${body}\n}\n`,
                ]),
            ),
        ),
        profile,
        target: contractCheckTarget(profile),
    });
    const bindings = project.spec.bindings;
    if (bindings?.kind !== 'parsed') throw Error('expected derived bindings');
    return [...bindings.file.hosted, ...bindings.file.exports].map((entry) => entry.symbol);
}

/** The diagnostics of a refused platform, with the source text each location starts at. */
function refused(...args: Parameters<typeof symbols>) {
    try {
        symbols(...args);
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        const { diagnostics, sources } = error;
        const at = (place: { sourceId?: string; span: { start: number } }) => {
            const { path, text } = sources!.get(place.sourceId!);
            return `${path}: ${text.slice(place.span.start).split('\n')[0]!.trim()}`;
        };
        return diagnostics!.map((d) => ({
            code: d.code,
            message: d.message,
            at: at(d.primary!),
            related: d.related.map(at),
        }));
    }
    throw Error('expected the platform to be refused');
}

describe('derived symbols', () => {
    const modules = [
        { name: 'Console', body: 'hosted print :: (String) => ()' },
        {
            name: 'Db',
            body: 'hosted close :: () => ()\ntype Stmt := {}\nimpl Stmt {\nhosted nextU32 :: () => Int\n}',
        },
    ];

    test('bind every operation, in nested impl blocks too, and every entry', () => {
        expect(symbols(modules)).toEqual([
            'console_print',
            'db_close',
            'db_stmt_next_u32',
            'platform_run',
        ]);
        expect(symbols(modules, { profile: 'go-native' })).toEqual([
            'ConsolePrint',
            'DbClose',
            'DbStmtNextU32',
            'PlatformRun',
        ]);
        for (const profile of ['ts-node', 'wasm-direct-node'] as const)
            expect(symbols(modules, { profile })).toEqual([
                'consolePrint',
                'dbClose',
                'dbStmtNextU32',
                'platformRun',
            ]);
    });

    test('reject the removed tables, and name the rule in the message', () => {
        const one = modules.slice(0, 1);
        const operations = refused(one, { adapter: { operations: { 'Console.print': 'out' } } });
        expect(operations).toHaveLength(1);
        expect(operations[0]!.code).toBe('platform/config');
        expect(operations[0]!.message).toContain('"operations" table was removed');
        expect(operations[0]!.message).toContain('`Console.print` is `console_print` in C');
        const exports = refused(one, { adapter: { exports: { platformRun: 'go' } } });
        expect(exports).toHaveLength(1);
        expect(exports[0]!.code).toBe('platform/config');
        expect(exports[0]!.message).toContain('"exports" table was removed');
        expect(exports[0]!.message).toContain('`platformRun` is `platform_run` in C');
    });

    test('report clashing operations at both declarations', () => {
        const clash = [
            { name: 'Db', body: 'hosted fooBar :: () => Int' },
            { name: 'DbFoo', body: 'hosted bar :: () => ()' },
        ];
        expect(refused(clash)).toEqual([
            {
                code: 'platform/foreign-name',
                message:
                    '`Db.fooBar` and `DbFoo.bar` have the same C name `db_foo_bar`; rename one of them',
                at: '/pf/DbFoo.lm: hosted bar :: () => ()',
                related: ['/pf/Db.lm: hosted fooBar :: () => Int'],
            },
        ]);
    });

    test('report an entry that clashes with an operation at the manifest', () => {
        const found = refused([{ name: 'Db', body: 'hosted run :: () => Int' }], {
            entry: 'dbRun',
            profile: 'go-native',
        });
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({
            code: 'platform/foreign-name',
            message: '`Db.run` and `dbRun` have the same Go name `DbRun`; rename one of them',
            related: ['/pf/Db.lm: hosted run :: () => Int'],
        });
        expect(found[0]!.at).toStartWith('/pf/platform.json: ');
    });

    test('report every unusable or reserved operation at its declaration', () => {
        const found = refused([
            { name: 'Lm', body: "hosted ok :: () => Int\nhosted it's :: () => ()" },
        ]);
        expect(found).toEqual([
            {
                code: 'platform/foreign-name',
                message: 'The C name of `Lm.ok` is `lm_ok`, which is reserved; rename `Lm.ok`',
                at: '/pf/Lm.lm: hosted ok :: () => Int',
                related: [],
            },
            {
                code: 'platform/foreign-name',
                message:
                    "`Lm.it's` has no C name: each part must have a letter or digit and only letters, digits and `_`; rename it",
                at: "/pf/Lm.lm: hosted it's :: () => ()",
                related: [],
            },
        ]);
    });

    test('report reserved entries at the manifest', () => {
        for (const [entry, profile, symbol] of [
            ['main', 'c-native', 'main'],
            ['while', 'c-native', 'while'],
            ['destroy', 'go-native', 'Destroy'],
            ['setHost', 'ts-node', 'setHost'],
            ['delete', 'ts-node', 'delete'],
            ['memory', 'wasm-direct-node', 'memory'],
        ] as const) {
            const found = refused(modules.slice(0, 1), { entry, profile });
            expect(found.map((d) => d.code)).toEqual(['platform/foreign-name']);
            expect(found[0]!.message).toContain(`\`${symbol}\`, which is reserved`);
            expect(found[0]!.at).toStartWith('/pf/platform.json: ');
        }
    });
});

const consoleModule = `type Console := {}
impl Console {
    effect Stdout
    hosted print :: (String) ={!Stdout}> ()
    hosted readHTTPBody :: () => Int
}
`;
const application = `app { pf: platform "./pf" }
import pf.Console
fn main() {
    Console.print("derived")
    Console.readHTTPBody()
}
`;
const tsHost = {
    print: 'export function consolePrint(text: string): void { console.log(text); }\n',
    body: 'export function consoleReadHTTPBody(): number { return 7; }\n',
};
const platformFiles = (adapters: object) => ({
    'platform.lm': `platform "local:derived"
requires { main :: () ={!Console.Stdout}> Int }
exposes [Console]
`,
    'platform.json': JSON.stringify({
        schemaVersion: 1,
        id: 'local:derived',
        root: '.',
        modules: ['Console'],
        entries: ['platformRun'],
        link: { imports: [], source: 'entry.lm' },
        adapters,
    }),
    'entry.lm': 'platformRun :: () ={!Console.Stdout}> Int\nfn platformRun() { main() }\n',
    'Console.lm': consoleModule,
});
const adapters = [
    { id: 'c', profile: 'c-native', abiVersion: 1, assembly: { sources: ['host/c/main.c'] } },
    { id: 'go', profile: 'go-native', abiVersion: 1, assembly: { module: 'host/go' } },
    {
        id: 'ts',
        profile: 'ts-node',
        abiVersion: 1,
        assembly: { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
    },
];
const hostFiles = {
    'host/c/main.c': `#include "bindings.h"
#include <stdio.h>
static lm_status print(void *context, lm_view text, lm_console_print_outcome *out) {
    (void)context;
    *out = (lm_console_print_outcome){0};
    fwrite(text.data, 1, (size_t)text.length, stdout);
    fputc('\\n', stdout);
    return out->status = LM_STATUS_OK;
}
static lm_status body(void *context, lm_console_read_http_body_outcome *out) {
    (void)context;
    *out = (lm_console_read_http_body_outcome){0};
    out->as.ok.value = 7;
    return out->status = LM_STATUS_OK;
}
int main(void) {
    lm_host host = {.console_print = print, .console_read_http_body = body};
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &instance, &failure) != LM_STATUS_OK) return 70;
    lm_platform_run_outcome out = {0};
    int code = platform_run(instance, &out) == LM_STATUS_OK ? (int)out.as.ok.value : 70;
    if (out.owner.release) out.owner.release(out.owner.context);
    return lm_destroy(instance) == LM_STATUS_OK ? code : 70;
}
`,
    'host/go/go.mod': 'module derived\n\ngo 1.24\n',
    'host/go/go.sum': '',
    'host/go/main.go': `package main

import (
	"fmt"
	"os"

	"derived/laminar_generated/bindings"
)

type host struct{}

func (host) ConsolePrint(text string) bindings.LmConsolePrintOutcome {
	fmt.Println(text)
	return bindings.LmConsolePrintOutcome{Status: bindings.StatusOk}
}

func (host) ConsoleReadHTTPBody() bindings.LmConsoleReadHTTPBodyOutcome {
	return bindings.LmConsoleReadHTTPBodyOutcome{Status: bindings.StatusOk, Value: 7}
}

func main() {
	instance, fatal := bindings.New(host{})
	if fatal != nil {
		os.Exit(70)
	}
	os.Exit(int(instance.PlatformRun().Value))
}
`,
    'host/ts/driver.ts': `import { platformRun } from '../../laminar_generated/program.js';
declare const process: { exitCode: number };
try {
    process.exitCode = platformRun();
} catch (error) {
    console.log((error as Error).message);
    process.exitCode = 70;
}
`,
    'host/ts/host.ts': tsHost.print + tsHost.body,
};

function derivedProject(target: string, overrides: Record<string, string> = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-foreign-names-')));
    roots.push(root);
    const files = { ...platformFiles(adapters), ...hostFiles, ...overrides };
    for (const [name, text] of Object.entries(files)) {
        const path = join(root, 'pf', name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
    }
    const file = join(root, 'main.lm');
    writeFileSync(file, application);
    return prepareProject({
        file,
        text: application,
        sourceId: file,
        target,
        typeErrors: 'strict',
    });
}
const run = (project: ReturnType<typeof derivedProject>) =>
    runProject(project, { cache: { mode: 'disabled' } });

describe('hosts written against derived names', () => {
    for (const [target, available] of [
        ['native', backendAvailable('native')],
        ['go', backendAvailable('go')],
        ['ts', !!Bun.which('node')],
    ] as const)
        test.skipIf(!available)(
            `compile and run on ${target}`,
            () => {
                expect(run(derivedProject(target))).toMatchObject({
                    status: 7,
                    stdout: 'derived\n',
                });
            },
            60_000,
        );

    test.skipIf(!Bun.which('node'))(
        'a ts-node host is told every operation it does not export, at the first entry call',
        () => {
            const none = run(derivedProject('ts', { 'host/ts/host.ts': 'export {};\n' }));
            expect(none.stdout).toBe(
                'the host does not export `consolePrint` for `Console.print`; ' +
                    'the host does not export `consoleReadHTTPBody` for `Console.readHTTPBody`\n',
            );
            expect(none.status).toBe(70);
            // Nothing of the program runs, so the operation that is present is not called.
            const one = run(derivedProject('ts', { 'host/ts/host.ts': tsHost.print }));
            expect(one.stdout).toBe(
                'the host does not export `consoleReadHTTPBody` for `Console.readHTTPBody`\n',
            );
        },
        60_000,
    );

    test.skipIf(!Bun.which('node'))(
        'a host module may import the program back and enter it',
        () => {
            const project = derivedProject('ts', {
                'host/ts/driver.ts': "import './host.js';\n",
                'host/ts/host.ts': `import { platformRun } from '../../laminar_generated/program.js';
declare const process: { exitCode: number };
${tsHost.print}${tsHost.body}process.exitCode = platformRun();
`,
            });
            expect(run(project)).toMatchObject({ status: 7, stdout: 'derived\n' });
        },
        60_000,
    );

    test('compiled playground programs keep their host functions', () => {
        registerBundledPlatform('derived-names', platformFiles(adapters));
        const checked = checkPlaygroundSource(
            application.replace('./pf', './platforms/derived-names'),
        );
        expect([...checked.hosted!.hostOperations!.values()]).toEqual([
            'consolePrint',
            'consoleReadHTTPBody',
        ]);
    });
});

test('the default platform keeps its entry symbol when an application defines laminarDefaultRun', () => {
    const text =
        'fn laminarDefaultRun() { "mine" }\nfn main() { Console.print(laminarDefaultRun()) }\n';
    const root = { id: '/app/main.lm', path: '/app/main.lm', text };
    const prepared = prepareDefaultPlatform(root, { profile: 'c-native' });
    const { platformConfig, consoleModule, driverModule } = prepared.packageContents;
    expect(platformConfig.entries).toEqual(['laminarDefaultRunInternal']);

    const { packageRoot, packageContents, linkStart } = prepared;
    const at = (name: string, text: string) => {
        const path = `${packageRoot}/${name}`;
        return { id: path, path, text };
    };
    for (const [profile, symbol] of [
        ['c-native', 'platform_run'],
        ['go-native', 'PlatformRun'],
        ['ts-node', 'platformRun'],
    ] as const) {
        const { spec } = preparePlatformProject({
            root: prepared.root,
            contract: at('platform.lm', packageContents.contract),
            config: at('platform.json', JSON.stringify(platformConfig)),
            bundledDefault: {
                linkImports: new Map([['Driver', 'DefaultDriverlaminarDefaultRunInternal']]),
                entryName: 'platformRun',
            },
            profile,
            target: profile === 'ts-node' ? tsTarget('test') : contractCheckTarget(profile),
            host: new MemoryModuleHost({
                [`${packageRoot}/Console.lm`]: consoleModule,
                [`${packageRoot}/Driver.lm`]: driverModule,
            }),
            linkStart,
        });
        if (spec.bindings?.kind !== 'parsed') throw Error('expected derived bindings');
        expect(spec.bindings.file.exports.map((entry) => entry.symbol)).toEqual([symbol]);
        expect(spec.bindings.file.exports[0]!.definition).toContain('laminarDefaultRunInternal');
    }
});
