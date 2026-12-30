import { expect, test } from 'bun:test';
import type { BoundaryProfile } from '@/src/abi-profiles.ts';
import { preparePlatformProject, type PlatformProjectInput } from '@/src/platform/prepare.ts';
import { contractCheckTarget } from '@/src/platform-target.ts';
import { MemoryModuleHost } from '@/test/module-check.ts';

const moduleWithOperation = (name: string) => `type ${name} = []
impl ${name} {
    hosted read :: () => Int
}
`;

function project(
    options: {
        profile?: BoundaryProfile;
        consumerAbi?: number;
        providerAbi?: number;
        providerProfile?: BoundaryProfile;
        reuseOperations?: string[];
        earlierAlias?: boolean;
        listed?: string;
        exposed?: string;
        providerUses?: boolean;
        providerRuntimeServices?: boolean;
    } = {},
): PlatformProjectInput {
    const {
        profile = 'ts-node',
        consumerAbi = 2,
        providerAbi = consumerAbi,
        providerProfile = 'ts-node',
        reuseOperations = ['store'],
        earlierAlias = false,
        listed = 'Db, Extra',
        exposed = 'Db, Extra',
        providerUses = false,
        providerRuntimeServices = false,
    } = options;
    const files: Record<string, string> = {
        '/consumer/platform.lm': `platform "local:consumer"
uses {
    ${earlierAlias ? 'earlier: "../provider" [Db]\n    ' : ''}store: "../provider" [${listed}]
}
requires { main :: () => Int }
exposes [store.Db as Data, Log]
`,
        '/consumer/platform.json': JSON.stringify({
            schemaVersion: 2,
            id: 'local:consumer',
            modules: ['Log'],
            entries: ['platformRun'],
            adapters: { [profile]: { abiVersion: consumerAbi, reuseOperations } },
        }),
        '/consumer/Log.lm': moduleWithOperation('Log'),
        '/provider/platform.lm': `platform "local:provider"
${providerUses ? 'uses { other: "../other" [Other] }\n' : ''}requires {}
exposes [${exposed}]
`,
        '/provider/platform.json': JSON.stringify({
            schemaVersion: 2,
            id: 'local:provider',
            modules: ['Db', 'Extra', 'PrivateData'],
            adapters: {
                [providerProfile]: {
                    abiVersion: providerAbi,
                    assembly: { module: 'impl', operations: 'operations.ts' },
                    ...(providerRuntimeServices && {
                        runtimeServices: { schemaVersion: 1, operations: {} },
                    }),
                },
            },
        }),
        '/provider/Db.lm': moduleWithOperation('Db'),
        '/provider/Extra.lm': moduleWithOperation('Extra'),
        '/provider/PrivateData.lm': 'type PrivateData = []\n',
        '/other/platform.lm': 'platform "local:other"\nrequires {}\nexposes [Other]\n',
        '/other/platform.json': JSON.stringify({
            schemaVersion: 2,
            id: 'local:other',
            modules: ['Other'],
            adapters: {},
        }),
        '/other/Other.lm': 'type Other = []\n',
        '/app/main.lm': `app { pf: platform "../consumer" }
fn main() { 0 }
fn platformRun() { () }
`,
    };
    const unit = (path: string) => ({ id: path, path, text: files[path]! });
    return {
        root: unit('/app/main.lm'),
        contract: unit('/consumer/platform.lm'),
        config: unit('/consumer/platform.json'),
        host: new MemoryModuleHost(files),
        loadPackage: (root) =>
            files[`${root}/platform.lm`] === undefined
                ? undefined
                : { contract: unit(`${root}/platform.lm`), config: unit(`${root}/platform.json`) },
        profile,
        target: contractCheckTarget(profile),
    };
}

test.each([1, 2])(
    'copy ABI %i maps the complete provider API to the composite binding names',
    (consumerAbi) => {
        const prepared = preparePlatformProject(project({ consumerAbi }));
        expect(prepared.reusedOperations).toEqual([
            {
                alias: 'store',
                ownerId: 'local:provider',
                root: '/provider',
                declaration: { module: 'impl', operations: 'operations.ts' },
                operations: [
                    { providerSymbol: 'dbRead', symbol: 'storeDbRead' },
                    { providerSymbol: 'extraRead', symbol: 'storeExtraRead' },
                ],
            },
        ]);
        const validated = prepared.validate();
        expect(
            validated.ok && validated.value.bindings.hosted.map(({ symbol }) => symbol).sort(),
        ).toEqual(['logRead', 'storeDbRead', 'storeExtraRead']);
    },
);

test('reuse routes the foreign symbol of the first alias listing each operation', () => {
    const prepared = preparePlatformProject(project({ earlierAlias: true }));
    expect(prepared.reusedOperations[0]?.operations).toEqual([
        { providerSymbol: 'dbRead', symbol: 'earlierDbRead' },
        { providerSymbol: 'extraRead', symbol: 'storeExtraRead' },
    ]);
});

test.each([
    [{ reuseOperations: ['unknown'] }, 'Unknown reuseOperations alias `unknown`'],
    [{ reuseOperations: ['store', 'store'] }, 'Duplicate reuseOperations alias `store`'],
    [
        { earlierAlias: true, reuseOperations: ['store', 'earlier'] },
        'its operations module is already reused through `store`',
    ],
    [{ listed: 'Db' }, 'hosted operation `Extra.read` is missing'],
    [{ listed: 'Db', exposed: 'Db' }, 'hosted operation `Extra.read` is in a private module'],
    [{ exposed: 'Db' }, 'hosted operation `Extra.read` is in a private module'],
    [{ providerUses: true }, 'the provider declares `uses` dependencies'],
    [{ providerRuntimeServices: true }, 'the provider adapter declares runtimeServices'],
    [{ providerProfile: 'ts-browser' }, 'the provider has no ts-node adapter'],
    [{ providerAbi: 1 }, 'the provider uses host ABI 1, but the composite uses host ABI 2'],
    [{ profile: 'ts-browser' }, 'reuseOperations requires ts-node with host ABI 1 or 2'],
    [{ profile: 'c-native' }, 'reuseOperations requires ts-node with host ABI 1 or 2'],
    [{ consumerAbi: 3 }, 'reuseOperations requires ts-node with host ABI 1 or 2'],
] satisfies [NonNullable<Parameters<typeof project>[0]>, string][])(
    'rejects ineligible reuse %j',
    (options, message) => {
        expect(() => preparePlatformProject(project(options))).toThrow(message);
    },
);

test('a composite can implement the hosted subset of a provider itself', () => {
    const prepared = preparePlatformProject(
        project({ listed: 'Db', exposed: 'Db', reuseOperations: [] }),
    );
    expect(prepared.reusedOperations).toEqual([]);
    expect(prepared.validate().ok).toBe(true);
});
