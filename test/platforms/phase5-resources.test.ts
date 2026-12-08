// Stage 3 of docs/plans/platforms-plan-phase5.md: platform-owned resource handles and
// call-scoped borrows. Contract checking is toolchain-free, so acceptance and diagnostics run
// against every adapter without building a foreign artifact.
import { describe, expect, it } from 'bun:test';
import { CompileError } from '../../src/frontend.ts';
import { MemoryModuleHost } from '../../src/modules.ts';
import { preparePlatformProject } from '../../src/platform.ts';
import type { TargetConfig } from '../../src/backend/target.ts';
import { tsTarget } from '../../src/backend/target.ts';
import { cNativeTarget, goNativeTarget } from '../boundary/helpers.ts';

const ROOT = '/app/main.lm';
const PACKAGE = '/app/pf';
const CONTRACT = `${PACKAGE}/platform.lm`;
const CONFIG = `${PACKAGE}/platform.json`;

const CANVAS = `type resource Canvas

impl Canvas {
    hosted create   :: (Int) => mut Canvas
    hosted read     :: (~Canvas) => Int
    hosted release  :: (mut Canvas) => ()
}
`;

const profiles = [
    ['c-native', cNativeTarget],
    ['go-native', goNativeTarget],
    ['ts-node', tsTarget('phase5-stage3')],
] as const;

type PrepareOptions = {
    contract?: string;
    app?: string;
    files?: Record<string, string>;
    modules?: string[];
    abiVersion?: number;
    profile?: (typeof profiles)[number][0];
    target?: TargetConfig;
};

function prepare(options: PrepareOptions = {}) {
    const profile = options.profile ?? 'c-native';
    const target = options.target ?? cNativeTarget;
    const abiVersion = options.abiVersion ?? 2;
    const symbols =
        profile === 'go-native'
            ? {
                  operations: {
                      'Canvas.create': 'Create',
                      'Canvas.read': 'Read',
                      'Canvas.release': 'Release',
                  },
                  exports: { platformRun: 'Run' },
              }
            : profile === 'ts-node'
              ? {
                    operations: {
                        'Canvas.create': 'create',
                        'Canvas.read': 'read',
                        'Canvas.release': 'release',
                    },
                    exports: { platformRun: 'platformRun' },
                }
              : {
                    operations: {
                        'Canvas.create': 'host_create',
                        'Canvas.read': 'host_read',
                        'Canvas.release': 'host_release',
                    },
                    exports: { platformRun: 'app_run' },
                };
    return preparePlatformProject({
        root: {
            id: ROOT,
            path: ROOT,
            text: `app { pf: platform "./pf" }\n${options.app ?? ''}`,
        },
        contract: {
            id: CONTRACT,
            path: CONTRACT,
            text:
                options.contract ??
                `platform "local:resources"\nrequires {\n    main :: () => ()\n}\nexposes [Canvas]\n`,
        },
        config: {
            id: CONFIG,
            path: CONFIG,
            text: JSON.stringify({
                schemaVersion: 1,
                id: 'local:resources',
                root: '.',
                adapters: [
                    {
                        id: `local:resources/${profile}`,
                        profile,
                        abiVersion,
                        ...symbols,
                        ...(profile === 'ts-node'
                            ? {
                                  assembly: {
                                      module: 'host/ts',
                                      entry: 'driver.ts',
                                      operations: 'host.ts',
                                  },
                              }
                            : {}),
                    },
                ],
            }),
        },
        host: new MemoryModuleHost(options.files ?? { [`${PACKAGE}/Canvas.lm`]: CANVAS }),
        modules: options.modules ?? ['Canvas'],
        exports: ['platformRun'],
        profile,
        target,
        mode: 'dual',
        typeErrors: 'strict',
    });
}

const app = (extra = '') =>
    `import pf.Canvas

fn main() {
    let mut canvas = Canvas.create(7)
    let seen = Canvas.read(~canvas)
    Canvas.release(canvas)
    ()
}

fn platformRun() { 0 }
${extra}
`;

function failure(run: () => unknown): CompileError {
    try {
        run();
    } catch (error) {
        if (error instanceof CompileError) return error;
        throw error;
    }
    throw Error('expected the preparation to fail');
}

describe('phase 5 stage 3: resources and bounded borrowing', () => {
    it('authorizes a package resource and records owned and borrowed ownership', () => {
        const prepared = prepare({ app: app() });
        expect([...prepared.authorizedResources]).toHaveLength(1);
        expect(
            [...prepared.checked.interfaces.values()].flatMap((entry) => [
                ...entry.resourceTypes,
            ]),
        ).toEqual([...prepared.authorizedResources]);
        const boundary = prepared.validate();
        expect(boundary.ok).toBe(true);
        if (!boundary.ok) return;
        const create = boundary.value.operations.find((op) => op.id.endsWith('Canvas.create'))!;
        const read = boundary.value.operations.find((op) => op.id.endsWith('Canvas.read'))!;
        const release = boundary.value.operations.find((op) => op.id.endsWith('Canvas.release'))!;
        expect(create.ownership).toEqual({ parameters: ['shared'], result: 'owned' });
        expect(read.ownership).toEqual({ parameters: ['borrowed'], result: 'shared' });
        expect(release.ownership).toEqual({ parameters: ['owned'], result: 'shared' });
        const wire = [...boundary.value.wireTypes.nodes.values()].find(
            (node) => node.shape.tag === 'resource',
        );
        expect(wire?.shape).toMatchObject({
            tag: 'resource',
            ownerId: 'local:resources',
        });
    });

    it('accepts the same contract under every adapter selection', () => {
        for (const [profile, target] of profiles) {
            const prepared = prepare({ app: app(), profile, target });
            expect(prepared.validate().ok).toBe(true);
        }
    });

    it('rejects a resource declared outside the selected platform package', () => {
        const error = failure(() =>
            prepare({
                app: `type resource Sandbox
fn main() { () }
fn platformRun() { 0 }
`,
                modules: [],
                files: {},
                contract: `platform "local:resources"\nrequires {\n    main :: () => ()\n}\nexposes []\n`,
            }),
        );
        expect(error.diagnostics.some((d) => d.code === 'platform/unauthorized-resource')).toBe(
            true,
        );
    });

    it('requires ABI 2 for a resource signature', () => {
        const prepared = prepare({ app: app(), abiVersion: 1 });
        const result = prepared.validate();
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.diagnostics.map((d) => d.code)).toContain('boundary/resource-abi');
    });

    it('rejects a resource in an exported wrapper', () => {
        const prepared = prepare({
            app: `import pf.Canvas

fn main() { () }
fn platformRun(mut canvas) { Canvas.release(canvas) }
`,
        });
        // `main` satisfies the contract; the exported wrapper is checked separately.
        const result = prepared.validate();
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.diagnostics.map((d) => d.code)).toContain('boundary/resource-placement');
    });

    it('keeps the representation private and refuses a forged constructor', () => {
        const error = failure(() =>
            prepare({
                app: `import pf.Canvas

fn main() {
    let canvas = Canvas.(0)
    Canvas.release(canvas)
}
fn platformRun() { 0 }
`,
            }),
        );
        expect(error.diagnostics.map((d) => d.code)).toContain('opaque-representation');
    });

    it('refuses to store a borrow past its use', () => {
        const error = failure(() =>
            prepare({
                app: `import pf.Canvas

fn main() {
    let mut canvas = Canvas.create(1)
    let stored = ~canvas
    Canvas.release(canvas)
}
fn platformRun() { 0 }
`,
            }),
        );
        expect(error.diagnostics.map((d) => d.code)).toContain('use-while-borrowed');
    });

    it('refuses `derive schema` on a resource', () => {
        const error = failure(() =>
            prepare({
                app: app(),
                files: {
                    [`${PACKAGE}/Canvas.lm`]: `type resource Canvas

impl Canvas {
    hosted create   :: (Int) => mut Canvas
    hosted read     :: (~Canvas) => Int
    hosted release  :: (mut Canvas) => ()
    derive schema
}
`,
                },
            }),
        );
        expect(
            error.diagnostics.some(
                (d) => d.code === 'invalid-derive' && /resource type/.test(d.message),
            ),
        ).toBe(true);
    });

    it('refuses a plain borrowed result from a hosted operation', () => {
        const error = failure(() =>
            prepare({
                app: app(),
                files: {
                    [`${PACKAGE}/Canvas.lm`]: `type resource Canvas

impl Canvas {
    hosted create   :: (Int) => mut Canvas
    hosted read     :: (~Canvas) => Int
    hosted release  :: (mut Canvas) => ()
    hosted borrowIt :: (mut Canvas) => ~Canvas
}
`,
                },
            }),
        );
        expect(error.diagnostics.map((d) => d.code)).toContain('lens-ownership-mismatch');
    });

    it('fails checking when a linear canvas is leaked', () => {
        const error = failure(() =>
            prepare({
                app: `import pf.Canvas

fn main() {
    let mut canvas = Canvas.create(7)
    Canvas.read(~canvas)
    ()
}
fn platformRun() { 0 }
`,
            }),
        );
        expect(error.diagnostics.map((d) => d.code)).toContain('linear-unconsumed');
    });
});
