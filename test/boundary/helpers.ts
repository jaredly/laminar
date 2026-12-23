import { targetConfig, goTarget, type TargetConfig } from '@/src/backend/target.ts';
import { declarationIdentity } from '@/src/frontend/identity.ts';

/** Short effect spellings these low-level fixtures write, with fixed test identities. */
export const boundaryEffectAliases: ReadonlyMap<string, string> = new Map([
    ['Stdout', declarationIdentity('package/test-boundary/Console.lm', ['Console', 'Stdout'])],
    ['Sleep', declarationIdentity('package/test-boundary/Clock.lm', ['Clock', 'Sleep'])],
]);
import {
    type BindingFileInput,
    type Validation,
    type ValidatedBoundary,
} from '@/src/boundary/index.ts';
import {
    buildBoundaryFixture,
    type BoundaryFixture,
    type BuildBoundaryFixtureInput,
} from './fixture.ts';

export const cNativeTarget: TargetConfig = targetConfig({
    schemaVersion: 1,
    triple: 'x86_64-unknown-linux-gnu',
    pointerBits: 64,
    byteOrder: 'little',
    abi: 'c11',
    toolchain: { compiler: 'clang', version: 'test' },
    runtime: 'native',
    features: [],
});

export const goNativeTarget: TargetConfig = goTarget('test');

export const CONSOLE_MODULE = `type Console := {}
impl Console {
    line :: (mut String) ={!Stdout}> mut ()
    fn line(mut text) { () }
}`;

export const MAIN_MODULE = `import Console
fn main() {
    Console.line("hi")
}
()`;

export function buildFixture(
    overrides: Partial<BuildBoundaryFixtureInput> & Pick<BuildBoundaryFixtureInput, 'operations'>,
): BoundaryFixture {
    return buildBoundaryFixture({
        root: '/app/main.lm',
        modules: {
            '/app/Console.lm': CONSOLE_MODULE,
            '/app/main.lm': MAIN_MODULE,
        },
        exports: [{ name: 'main' }],
        profile: 'c-native',
        target: cNativeTarget,
        effectAliases: boundaryEffectAliases,
        ...overrides,
    });
}

/** A parsed binding file with one entry per selected operation/wrapper. */
export function bindingFile(
    fixture: BoundaryFixture,
    options: {
        abiVersion?: number;
        hostedSymbols?: readonly string[];
        exportSymbols?: readonly string[];
        drop?: readonly string[];
        extraHosted?: readonly { operation: string; symbol: string }[];
    } = {},
): BindingFileInput {
    const drop = new Set(options.drop ?? []);
    return {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: options.abiVersion ?? 1,
            hosted: [
                ...fixture.operations.flatMap((operation, index) =>
                    drop.has(operation.id)
                        ? []
                        : [
                              {
                                  operation: operation.id,
                                  symbol: options.hostedSymbols?.[index] ?? `host_${index}`,
                              },
                          ],
                ),
                ...(options.extraHosted ?? []),
            ],
            exports: fixture.exports.flatMap((wrapper, index) =>
                drop.has(wrapper.definition)
                    ? []
                    : [
                          {
                              definition: wrapper.definition,
                              symbol: options.exportSymbols?.[index] ?? `app_${index}`,
                          },
                      ],
            ),
        },
    };
}

/** Validate with generated symbols unless a test supplies its own binding input. */
export function validateFixture(
    fixture: BoundaryFixture,
    overrides: Parameters<typeof bindingFile>[1] = {},
): Validation<ValidatedBoundary> {
    fixture.spec.bindings = bindingFile(fixture, overrides);
    return fixture.validate();
}
