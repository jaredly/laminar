// Phase 2 of docs/done/ts-boundary-functions-plan.md: the generated TypeScript declarations for
// function types on the reference interface (ABI 3). Validation and planning produce a `fn` type
// plan; the bindings module prints it as an ordinary TypeScript function type, `LmOnce<F>` for
// `once`, `LmBorrow<T>` for `mut ~T` and `null` for unit. Boundaries without functions must emit
// byte-identical declarations.
//
//   1. printing       parameter, result, nested, borrow, unit and once spellings
//   2. conversion     functions are carried unchanged by toHost / fromHost
//   3. comments       decisions 3 to 5 appear only when the boundary has functions
//   4. byte identity  a boundary without functions generates unchanged declarations
//   5. typecheck      a strict host imports View, calls a handler and fails on the wrong state
import { afterAll, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
    emitBoundary,
    type BoundaryDiagnostic,
    type BoundaryProfile,
    type ValidatedBoundary,
} from '@/src/boundary/index.ts';
import { defaultBoundaryTargets, hostInterpreterSource } from '@/src/boundary-targets.ts';
import { validateBoundary } from '@/src/boundary/index.ts';
import { planReferenceBoundary } from '@/src/backends/ts/boundary-plan.ts';
import { generateTsReferenceBindings } from '@/src/backends/ts/boundary-bindings.ts';
import {
    referenceNames,
    referenceShape,
    referenceShapeTable,
} from '@/src/backend/boundary-reference.ts';
import type { ReferenceBoundaryPlan, ReferenceTypePlan } from '@/src/backend/boundary-plan.ts';
import { tsTarget } from '@/src/backend/target.ts';
import { buildBoundaryFixture } from './fixture.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = (prefix: string): string => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    return root;
};

type Options = {
    /** Declarations inside `impl Probe`. */
    types?: string;
    /** `name :: signature` of hosted operations, with a body. */
    hosted?: Readonly<Record<string, string>>;
    /** Exported wrappers, outside `Probe`. */
    exports?: Readonly<Record<string, string>>;
    profile?: BoundaryProfile;
};

function validate(options: Options) {
    const hosted = Object.entries(options.hosted ?? {});
    const exported = Object.entries(options.exports ?? {});
    const profile = options.profile ?? 'ts-node';
    const probe = `type Probe = {}
impl Probe {
${options.types ?? ''}
${hosted.map(([, source]) => source).join('\n')}
}
${exported.map(([, source]) => source).join('\n')}
`;
    const built = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Probe\n()', '/Probe.lm': probe },
        operations: hosted.map(([name]) => ({
            module: '/Probe.lm',
            name: `Probe.${name}`,
            ownerId: 'fixture',
        })),
        exports: exported.map(([name]) => ({ name })),
        profile,
        target: tsTarget(
            'function-bindings',
            profile === 'ts-browser' ? { features: ['browser'] } : {},
        ),
        abiVersion: 3,
        ownerId: 'fixture',
    });
    return validateBoundary(built.program, {
        ...built.spec,
        bindings: {
            kind: 'parsed',
            file: {
                schemaVersion: 1,
                abiVersion: 3,
                hosted: built.operations.map((operation, index) => ({
                    operation: operation.id,
                    symbol: hosted[index]![0],
                })),
                exports: built.exports.map((entry, index) => ({
                    definition: entry.definition,
                    symbol: exported[index]![0],
                })),
            },
        },
    });
}

const accepted = (options: Options): ValidatedBoundary => {
    const result = validate(options);
    if (!result.ok)
        throw Error(
            result.diagnostics
                .map((entry: BoundaryDiagnostic) => `${entry.code} ${entry.message}`)
                .join('\n'),
        );
    return result.value;
};

const planFor = (options: Options): ReferenceBoundaryPlan =>
    planReferenceBoundary(accepted(options));
const bindingsOf = (options: Options, exact = false): string =>
    generateTsReferenceBindings(planFor(options), exact);

const VIEW_TYPES = `    type View(s) = [Text(String), Column(List(View(s))), Button(String, (mut ~s) ={![]}> ())]
    type Model = {n: Int}
    type Other = {m: Int}`;
const viewOptions: Options = {
    types: VIEW_TYPES,
    exports: {
        viewOf: 'viewOf :: (Probe.Model) => Probe.View(Probe.Model)\nfn viewOf(m) { Text("x") }',
        roundOther: 'roundOther :: (Probe.Other) => Probe.Other\nfn roundOther(o) { o }',
    },
};

/** The single `fn` plan in a plan, found by walking its exports. */
const firstFunction = (plan: ReferenceBoundaryPlan): ReferenceTypePlan & { kind: 'fn' } => {
    const found = plan.exports.flatMap((entry) =>
        entry.signature.parameters
            .map((parameter) => parameter.plan)
            .concat(entry.signature.result.plan),
    );
    const visit = (type: ReferenceTypePlan): (ReferenceTypePlan & { kind: 'fn' }) | undefined => {
        if (type.kind === 'fn') return type;
        if (type.kind === 'tuple') {
            for (const item of type.items) {
                const inner = visit(item);
                if (inner) return inner;
            }
        }
        if (type.kind === 'record') {
            for (const field of type.fields) {
                const inner = visit(field.plan);
                if (inner) return inner;
            }
        }
        if (type.kind === 'union') {
            for (const entry of type.cases)
                for (const payload of entry.payload) {
                    const inner = visit(payload);
                    if (inner) return inner;
                }
        }
        if (type.kind === 'list' || type.kind === 'vector') return visit(type.element);
        return undefined;
    };
    for (const type of found) {
        const inner = visit(type);
        if (inner) return inner;
    }
    for (const declaration of plan.declarations) {
        if (declaration.kind === 'record') {
            for (const field of declaration.fields) {
                const inner = visit(field.plan);
                if (inner) return inner;
            }
        } else if (declaration.kind === 'union') {
            for (const entry of declaration.cases)
                for (const payload of entry.payload) {
                    const inner = visit(payload);
                    if (inner) return inner;
                }
        }
    }
    throw Error('no function type in the plan');
};

// ---------------------------------------------------------------------------------------------
// 1. Printing
// ---------------------------------------------------------------------------------------------

describe('the generated declarations print function types', () => {
    it('prints a function parameter and result with the runtime types of its positions', () => {
        const bindings = bindingsOf({
            exports: {
                takeFn: 'takeFn :: ((Int, String) ={![]}> Bool) => Bool\nfn takeFn(g) { true }',
                giveFn: 'giveFn :: (Int) => (String) ={![]}> ()\nfn giveFn(n) { fn (s) { () } }',
            },
        });
        expect(bindings).toContain('takeFn(a0: (a0: number, a1: string) => boolean): boolean;');
        expect(bindings).toContain('giveFn(a0: number): (a0: string) => null;');
    });

    it('prints a hosted operation taking and returning a function', () => {
        const bindings = bindingsOf({
            hosted: {
                watch: 'watch :: (((String) ={![]}> Bool) => (Int) ={![]}> ())\nfn watch(f) { fn (n) { () } }',
            },
            exports: {
                viaWatch:
                    'viaWatch :: (String) => (Int) ={![]}> ()\nfn viaWatch(s) { fn (n) { () } }',
            },
        });
        expect(bindings).toContain('watch(a0: (a0: string) => boolean): (a0: number) => null;');
    });

    it('prints `mut ~T` inside a function as LmBorrow<T>', () => {
        const bindings = bindingsOf({
            types: '    type Model = {n: Int}',
            exports: {
                nudge: 'nudge :: ((mut ~Probe.Model) ={![]}> ()) => ()\nfn nudge(g) { () }',
            },
        });
        expect(bindings).toContain('nudge(a0: (a0: LmBorrow<Model>) => null): null;');
    });

    it('prints unit positions as null', () => {
        const bindings = bindingsOf({
            types: '    type Model = {n: Int}',
            exports: {
                onModel: 'onModel :: ((Probe.Model, ()) ={![]}> ()) => ()\nfn onModel(g) { () }',
            },
        });
        expect(bindings).toContain('onModel(a0: (a0: Model, a1: null) => null): null;');
    });

    it('prints a recursive View type whose Button handler borrows the view state', () => {
        const bindings = bindingsOf(viewOptions);
        expect(bindings).toMatch(
            /export type View =[\s\S]*readonly tag: "Button"; readonly items: readonly \[string, \(a0: LmBorrow<Model>\) => null\]/,
        );
        expect(bindings).toMatch(/readonly items: readonly \[LmList<View>\]/);
        expect(bindings).toContain('(a0: LmBorrow<Model>) => null');
    });

    it('prints nested function types inside data and inside other functions', () => {
        const bindings = bindingsOf({
            types: `    type Handler = {run: (Int) ={![]}> Bool}
    type Model = {n: Int}`,
            exports: {
                nested: 'nested :: (((Probe.Model) ={![]}> (Int) ={![]}> Bool) ={![]}> ()) => ()\nfn nested(f) { () }',
                held: 'held :: (Probe.Handler) => (Probe.Handler)\nfn held(h) { h }',
            },
        });
        expect(bindings).toContain(
            'nested(a0: (a0: (a0: Model) => (a0: number) => boolean) => null): null;',
        );
        expect(bindings).toMatch(/readonly run: \(a0: number\) => boolean/);
        // The host shape carries the function unchanged, so the same type there too.
        expect(bindings).toContain(
            'export type HandlerHost = { readonly run: (a0: number) => boolean };',
        );
    });

    it('prints `once` as LmOnce<F>', () => {
        const bindings = bindingsOf({
            exports: {
                runOnce: 'runOnce :: (mut once (Int) ={![]}> ()) => ()\nfn runOnce(mut g) { () }',
            },
        });
        expect(bindings).toContain('runOnce(a0: LmOnce<(a0: number) => null>): null;');
    });
});

// ---------------------------------------------------------------------------------------------
// 2. Conversion shapes
// ---------------------------------------------------------------------------------------------

describe('toHost / fromHost carry a function unchanged', () => {
    const options: Options = {
        types: '    type Model = {run: (Int) ={![]}> Bool, n: Int}',
        exports: {
            held: 'held :: (Probe.Model) => Probe.Model\nfn held(m) { m }',
        },
    };
    const plan = planFor(options);
    const names = referenceNames(plan.declarations);

    it('gives a function the `id` conversion shape, like a resource or opaque value', () => {
        const fn = firstFunction(plan);
        expect(referenceShape(fn, names)).toBe('id');
    });

    it('describes the record holding it as a record of ids', () => {
        const table = referenceShapeTable(plan);
        expect(table.Model).toEqual({
            t: 'box',
            tag: '@%2FProbe%2Elm@Probe.Model',
            r: {
                t: 'rec',
                f: [
                    ['n', 'int'],
                    ['run', 'id'],
                ],
            },
        });
    });

    it('keeps the runtime function type in the host shape', () => {
        const bindings = bindingsOf(options);
        expect(bindings).toContain(
            'export type ModelFields = { readonly n: number; readonly run: (a0: number) => boolean };',
        );
        expect(bindings).toContain(
            'export type ModelHost = { readonly n: number; readonly run: (a0: number) => boolean };',
        );
    });
});

// ---------------------------------------------------------------------------------------------
// 3. The trusted-host comment
// ---------------------------------------------------------------------------------------------

describe('the trusted-host comment', () => {
    const bindings = bindingsOf({
        exports: {
            apply: 'apply :: ((Int) ={![]}> Int) => Int\nfn apply(g) { g(1) }',
        },
    });

    it('states decisions 3 to 5 when the boundary has functions', () => {
        expect(bindings).toContain(
            'Function values cross as themselves, with no handle, wrapper or registry.',
        );
        expect(bindings).toContain('A host may keep a');
        expect(bindings).toContain('Reusable and `once` functions cross; `linear` ones do not.');
        expect(bindings).toContain(
            '`LmOnce<F>`, an alias of `F` documenting that it may be called at most once or dropped',
        );
        expect(bindings).toContain('Direct calls skip the entry guard');
    });
});

// ---------------------------------------------------------------------------------------------
// 4. LmOnce only when used, and byte-identical output without functions
// ---------------------------------------------------------------------------------------------

const DATA_OPTIONS: Options = {
    types: `    type Model = {n: Int}
    type Msg = [Add(Int), Done, Remove(String)]
    type View = [Text(String), Button(String, Msg)]`,
    hosted: {
        step: 'step :: (Probe.Model, Probe.Msg) => Probe.Model\n    fn step(m, g) { m }',
    },
    exports: {
        appStep:
            'appStep :: (Probe.Model, Probe.Msg) => Probe.Model\nfn appStep(m, g) { Probe.step(m, g) }',
    },
};

describe('LmOnce and unchanged declarations', () => {
    it('emits LmOnce only when a `once` function is used', () => {
        const noFunctions = bindingsOf(DATA_OPTIONS);
        expect(noFunctions).not.toContain('LmOnce');
        const reusable = bindingsOf({
            exports: { apply: 'apply :: ((Int) ={![]}> Int) => Int\nfn apply(g) { g(1) }' },
        });
        expect(reusable).not.toContain('export type LmOnce');
        const once = bindingsOf({
            exports: {
                runOnce: 'runOnce :: (mut once (Int) ={![]}> ()) => ()\nfn runOnce(mut g) { () }',
            },
        });
        expect(once.match(/export type LmOnce<F> = F;/g)).toHaveLength(1);
        expect(once).toContain('/**\n * A \`once\` function');
    });

    it('emits byte-identical bindings for a boundary without functions', () => {
        const bindings = bindingsOf(DATA_OPTIONS);
        // The pre-phase-2 header and declarations, unchanged.
        expect(bindings).not.toContain('Function values cross as themselves');
        expect(bindings).not.toContain('Direct calls skip the entry guard');
        expect(bindings).toContain(
            '//   - Garbage collection does not run resource or lens cleanup; call the legal cleanup operation.\n' +
                '// Declared opaque types stay opaque: they are carried and passed back, never inspected.',
        );
        // Also emitted by the full boundary pipeline and identical across the TypeScript profiles.
        const emitted = emitBoundary(accepted(DATA_OPTIONS), defaultBoundaryTargets, {
            hostInterpreterSource,
        });
        const file = emitted.files.find(
            (entry) => entry.path === 'host/laminar_generated/bindings.ts',
        )!;
        expect(file.text).toBe(bindings);
        const browser = emitBoundary(
            accepted({ ...DATA_OPTIONS, profile: 'ts-browser' }),
            defaultBoundaryTargets,
            {
                hostInterpreterSource,
            },
        );
        expect(
            browser.files.find((entry) => entry.path === 'host/laminar_generated/bindings.ts')!
                .text,
        ).toBe(bindings);
        // Pinned digest of the unchanged output, without the `LmHot` declaration that `laminar dev`
        // later added to every bindings module.
        const hot = /\/\*\*\n \* What `laminar dev` gives[^]*?\n}\n\n/;
        expect(bindings).toMatch(hot);
        expect(createHash('sha256').update(bindings.replace(hot, '')).digest('hex')).toBe(
            'cc58ecb165aa2ffc249c399fa27bdb309a4356d348b7ef54aa1d5c049758ccd6',
        );
    });
});

// ---------------------------------------------------------------------------------------------
// 5. A strict host typechecks the generated View
// ---------------------------------------------------------------------------------------------

describe('a strict host typechecks the generated functions declarations', () => {
    const tsc = join(
        dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
        'bin',
        'tsc',
    );
    const stage = (files: Record<string, string>) => {
        const root = temp('function-bindings-');
        for (const [path, text] of Object.entries(files)) {
            const target = join(root, path);
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, text);
        }
        writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
        writeFileSync(
            join(root, 'tsconfig.json'),
            JSON.stringify({
                compilerOptions: {
                    target: 'ES2022',
                    module: 'NodeNext',
                    moduleResolution: 'NodeNext',
                    strict: true,
                    noImplicitReturns: true,
                    skipLibCheck: true,
                    types: [],
                },
                include: ['host.ts', 'bindings.ts'],
            }),
        );
        return root;
    };

    it('accepts host lists of readonly tuples and nested readonly lists', () => {
        const root = stage({
            'bindings.ts': bindingsOf({
                types: '    type Attributes = {pairs: List((String, String)), groups: List(List(String))}',
                exports: {
                    echo: 'echo :: (Probe.Attributes) => Probe.Attributes\nfn echo(attributes) { attributes }',
                },
            }),
            'host.ts': `import type { AttributesHost } from './bindings.js';
export const attributes: AttributesHost = { pairs: [['id', 'row']], groups: [['button']] };
`,
        });
        const result = spawnSync(
            process.execPath,
            [tsc, '--project', join(root, 'tsconfig.json'), '--noEmit'],
            { cwd: root, encoding: 'utf8' },
        );
        expect(result.status, result.stdout + result.stderr).toBe(0);
    }, 120000);

    it('accepts a host pressing a Button with a place of the view state', () => {
        const root = stage({
            'bindings.ts': bindingsOf(viewOptions),
            'host.ts': `import { View, Model, type LmBorrow, type LmHostOperations } from './bindings.js';

declare const place: LmBorrow<Model>;

export function press(view: View): null {
    if (view.tag === 'Button') return view.items[1](place);
    return null;
}

export function makeButton(onPress: (place: LmBorrow<Model>) => null): View {
    return View.Button('press', onPress);
}

export const onPress = (view: View, place: LmBorrow<Model>): null =>
    View.Button('x', (p) => {
        const fields = p.peek().items[0];
        void fields.n;
        return null;
    }) && press(view);

export type _Ops = LmHostOperations;
`,
        });
        const result = spawnSync(
            process.execPath,
            [tsc, '--project', join(root, 'tsconfig.json'), '--noEmit'],
            { cwd: root, encoding: 'utf8' },
        );
        expect(result.status, result.stdout + result.stderr).toBe(0);
    }, 120000);

    it('rejects calling a handler with the wrong state type', () => {
        const root = stage({
            'bindings.ts': bindingsOf(viewOptions),
            'host.ts': `import { View, Model, Other, type LmBorrow } from './bindings.js';

declare const view: View;
declare const model: LmBorrow<Model>;
declare const other: LmBorrow<Other>;

export function call(view: View): null {
    if (view.tag === 'Button') {
        view.items[1](model);
        view.items[1](other);
        return view.items[1](model.items);
    }
    return null;
}
`,
        });
        const result = spawnSync(
            process.execPath,
            [tsc, '--project', join(root, 'tsconfig.json'), '--noEmit'],
            { cwd: root, encoding: 'utf8' },
        );
        expect(result.status).not.toBe(0);
        expect(result.stdout.match(/host\.ts\(\d+,/g)?.length).toBe(2);
    }, 120000);
});
