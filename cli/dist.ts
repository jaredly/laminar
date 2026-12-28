// Distribution commands: bundle, lock, install, verify.
//
//   bun cli/dist.ts pack <directory> -o <bundle.lmb> [--exclude <name>]...
//   bun cli/dist.ts hash <bundle.lmb>
//   bun cli/dist.ts lock [project] [--cache-dir <dir>]
//   bun cli/dist.ts install [project] [--cache-dir <dir>] [--offline]
//   bun cli/dist.ts verify [project]
//
// `project` is the application directory (default `.`): it holds laminar.json, the generated
// laminar.lock.json and, after install, laminar_modules. Applications are then built with the
// ordinary `laminar` commands, which mount the locked packages when a lockfile sits beside the
// application file.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
    DistributionError,
    hashBytes,
    installProject,
    lockProject,
    packDirectory,
    refuseCompositeBundle,
    unpackBundle,
    verifyInstalled,
    type DistributionOptions,
} from './distribution/index.ts';

const defaultCache = (): string =>
    process.env.LAMINAR_DIST_CACHE ?? join(homedir(), '.cache', 'laminar', 'bundles');

function parse(argv: string[]) {
    const positional: string[] = [];
    const flags = {
        output: undefined as string | undefined,
        cache: undefined as string | undefined,
        offline: false,
        exclude: [] as string[],
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === '-o' || arg === '--output') flags.output = argv[++i];
        else if (arg === '--cache-dir') flags.cache = argv[++i];
        else if (arg === '--offline') flags.offline = true;
        else if (arg === '--exclude') flags.exclude.push(argv[++i] ?? '');
        else if (arg.startsWith('-'))
            throw new DistributionError('distribution/usage', `unknown flag ${arg}`);
        else positional.push(arg);
    }
    return { positional, ...flags };
}

export async function main(argv: string[]): Promise<number> {
    const [command, ...rest] = argv;
    try {
        const args = parse(rest);
        const options = (): DistributionOptions => ({
            cacheDirectory: resolve(args.cache ?? defaultCache()),
            offline: args.offline,
        });
        const project = resolve(args.positional[0] ?? '.');
        switch (command) {
            case 'pack': {
                const directory = args.positional[0];
                if (!directory || !args.output)
                    throw new DistributionError(
                        'distribution/usage',
                        'usage: pack <directory> -o <bundle>',
                    );
                const excluded = new Set(args.exclude);
                const bytes = packDirectory(resolve(directory), (path) =>
                    excluded.has(path.split('/').at(-1)!),
                );
                refuseCompositeBundle(unpackBundle(bytes), resolve(directory));
                mkdirSync(dirname(resolve(args.output)), { recursive: true });
                writeFileSync(args.output, bytes);
                console.log(
                    `${hashBytes(bytes)} ${unpackBundle(bytes).length} files ${args.output}`,
                );
                return 0;
            }
            case 'hash': {
                const file = args.positional[0];
                if (!file)
                    throw new DistributionError('distribution/usage', 'usage: hash <bundle>');
                console.log(hashBytes(readFileSync(file)));
                return 0;
            }
            case 'lock': {
                const { lock } = await lockProject(project, options());
                for (const p of lock.packages) console.log(`${p.id}@${p.version} ${p.hash}`);
                return 0;
            }
            case 'install': {
                const { lock, fetched, fromCache } = await installProject(project, options());
                console.log(
                    `${lock.packages.length} packages (${fetched.length} fetched, ${fromCache.length} from cache)`,
                );
                return 0;
            }
            case 'verify': {
                const lock = verifyInstalled(project);
                console.log(`${lock.packages.length} packages verified`);
                return 0;
            }
            default:
                throw new DistributionError(
                    'distribution/usage',
                    'usage: dist.ts pack|hash|lock|install|verify ...',
                );
        }
    } catch (error) {
        if (error instanceof DistributionError) {
            console.error(`error [${error.code}]: ${error.message}`);
            return 2;
        }
        throw error;
    }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
