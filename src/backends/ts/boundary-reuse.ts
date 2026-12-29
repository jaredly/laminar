// Build the provider-facing copy ABI modules and the composite's operation imports.
import { GENERATED_DIRECTORY, joinRelative, parentDir } from '@/src/boundary/assemble/path.ts';
import { binaryFile, textFile } from '@/src/boundary/emit/files.ts';
import type { EmittedFile, ReusedTsOperations } from '@/src/boundary/emit/types.ts';
import type { ValidatedBoundary } from '@/src/boundary/types.ts';
import type { TsUnionAlias } from '@/src/backend/boundary-plan.ts';
import { planTsBoundary } from './boundary-plan.ts';

export const operationsRouter = 'operations.ts';

/** The compiled import between two staged TypeScript modules. */
function tsModuleImport(importer: string, imported: string): string {
    const directory = parentDir(importer);
    const from = directory === '.' ? [] : directory.split('/');
    const to = imported.replace(/\.tsx?$/, '.js').split('/');
    let common = 0;
    while (common < from.length && from[common] === to[common]) common++;
    const prefix = common === from.length ? './' : '../'.repeat(from.length - common);
    return JSON.stringify(prefix + to.slice(common).join('/'));
}

function providerBindings(boundary: ValidatedBoundary, providers: readonly ReusedTsOperations[]) {
    const composite = planTsBoundary(boundary);
    const operationBySymbol = new Map(boundary.operations.map((op) => [op.binding.symbol, op]));
    const aliasKey = (alias: TsUnionAlias, symbol = alias.symbol) =>
        JSON.stringify([symbol, alias.role, alias.index]);
    const compositeAliases = new Map(
        composite.unionAliases.map((alias) => [aliasKey(alias), alias.name]),
    );
    return providers.map(({ operations }) => {
        const originalToComposite = new Map(operations.map((op) => [op.providerSymbol, op.symbol]));
        const provider = planTsBoundary({
            ...boundary,
            // A provider's entry and its types are unavailable to its reused operations.
            roots: [],
            operations: operations.map(({ symbol, providerSymbol }) => {
                const operation = operationBySymbol.get(symbol)!;
                return { ...operation, binding: { ...operation.binding, symbol: providerSymbol } };
            }),
        });
        const names = [
            ...provider.records.map((record) => record.name),
            ...provider.unions.flatMap((union) => [union.name, union.is, union.tags]),
        ];
        for (const alias of provider.unionAliases) {
            const symbol = originalToComposite.get(alias.symbol)!;
            const name = compositeAliases.get(aliasKey(alias, symbol))!;
            for (const suffix of ['', '__is', '__tags'])
                names.push(`${name}${suffix} as ${alias.name}${suffix}`);
        }
        return names;
    });
}

export function tsReuseFiles(
    boundary: ValidatedBoundary,
    directory: string,
    providers: readonly ReusedTsOperations[],
    localModule: string | undefined,
): EmittedFile[] {
    const files: EmittedFile[] = [];
    const router = joinRelative(directory, operationsRouter);
    const shared = (file: string) => joinRelative(directory, file);
    const bindings = providerBindings(boundary, providers);
    const routes: string[] = [];
    const reused = new Set(
        providers.flatMap((provider) => provider.operations.map((op) => op.symbol)),
    );
    const checks = ['type CheckOperation<Problem extends never> = Problem;'];
    const check = (module: string, symbol: string, missing: boolean, problem: string) => {
        const error = `{ ${JSON.stringify(problem)}: never }`;
        const outcomes = missing ? `never : ${error}` : `${error} : never`;
        checks.push(
            `type Operation${checks.length} = CheckOperation<${JSON.stringify(symbol)} extends keyof typeof ${module} ? ${outcomes}>;`,
        );
    };
    if (localModule !== undefined) {
        const path = tsModuleImport(router, localModule);
        routes.push(`import type * as Local from ${path};`);
        const local = boundary.operations.filter((op) => !reused.has(op.binding.symbol));
        for (const {
            binding: { symbol },
        } of local) {
            routes.push(`export { ${symbol} } from ${path};`);
            check(
                'Local',
                symbol,
                true,
                `Platform ${boundary.ownerId} operations module does not export ${symbol}`,
            );
        }
    }
    providers.forEach((provider, index) => {
        const { alias, ownerId, module, operationsModule, operations } = provider;
        const packageCopy = joinRelative(directory, `providers/${alias}`);
        const providerModule = joinRelative(packageCopy, module);
        const bridge = (path: string) =>
            joinRelative(providerModule, `${GENERATED_DIRECTORY}/${path}`);
        const host = joinRelative(providerModule, operationsModule);
        for (const file of provider.files)
            files.push(binaryFile(joinRelative(packageCopy, file.path), 'source', file.bytes));
        for (const [file, source] of [
            ['program.ts', 'runtime.ts'],
            ['errors.ts', 'errors.ts'],
        ] as const) {
            const path = bridge(file);
            files.push(
                textFile(
                    path,
                    'source',
                    `export * from ${tsModuleImport(path, shared(source))};\n`,
                ),
            );
        }
        if (bindings[index]!.length) {
            const path = bridge('bindings.ts');
            files.push(
                textFile(
                    path,
                    'binding',
                    `export { ${bindings[index]!.join(', ')} } from ${tsModuleImport(path, shared('bindings.ts'))};\n`,
                ),
            );
        }
        const helper = shared(`operations/${alias}.ts`);
        files.push(textFile(helper, 'source', `export * from ${tsModuleImport(helper, host)};\n`));
        const path = tsModuleImport(router, host);
        const namespace = `Provider${index}`;
        routes.push(`import type * as ${namespace} from ${path};`);
        const providerLabel = `Platform ${ownerId} (uses alias ${alias})`;
        for (const { symbol, providerSymbol } of operations) {
            routes.push(`export { ${providerSymbol} as ${symbol} } from ${path};`);
            check(
                namespace,
                providerSymbol,
                true,
                `${providerLabel} operations module does not export ${providerSymbol}`,
            );
            if (localModule !== undefined)
                check(
                    'Local',
                    symbol,
                    false,
                    `Duplicate operation ${symbol} from ${providerLabel} and composite platform ${boundary.ownerId}`,
                );
        }
    });
    return [...files, textFile(router, 'source', `${[...routes, ...checks].join('\n')}\n`)];
}
