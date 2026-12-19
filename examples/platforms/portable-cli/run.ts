import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import {
    assembleArtifact,
    localToolchainResolver,
    runArtifact,
    writeEmittedArtifact,
} from '@/src/boundary/index.ts';
import { defaultAssemblyDrivers } from '@/src/boundary-targets.ts';
import { emitLocalCli } from './prototype.ts';

const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
        'emit-only': { type: 'boolean' },
        optimize: { type: 'boolean' },
        'go-only': { type: 'boolean' },
        'fail-output': { type: 'boolean' },
        'type-errors': { type: 'string', default: 'defer' },
    },
});
const [profile, destination] = positionals;
if (
    positionals.length !== 2 ||
    !['c-native', 'go-native'].includes(profile) ||
    !['defer', 'strict'].includes(values['type-errors']!)
) {
    console.error(
        'Usage: bun examples/platforms/portable-cli/run.ts <c-native|go-native> <empty-output-directory> [--emit-only] [--optimize] [--go-only] [--fail-output] [--type-errors defer|strict]',
    );
    process.exit(2);
}

try {
    const prepared = emitLocalCli({
        profile: profile as 'c-native' | 'go-native',
        platform: values['go-only'] ? 'go-only' : 'portable',
        optimize: values.optimize,
        typeErrors: values['type-errors'] as 'defer' | 'strict',
    });
    if (!prepared.ok) {
        console.error(JSON.stringify(prepared.diagnostics, null, 2));
        process.exit(2);
    }
    const options = {
        destination: resolve(destination),
        inputs: prepared.value.inputs,
        resolver: localToolchainResolver,
    };
    const artifact = values['emit-only']
        ? writeEmittedArtifact(prepared.value.emitted, options, defaultAssemblyDrivers)
        : assembleArtifact(prepared.value.emitted, options, defaultAssemblyDrivers);
    if (!artifact.ok) {
        console.error(JSON.stringify(artifact, null, 2));
        process.exit(2);
    }
    if (!values['emit-only']) {
        const run = runArtifact(artifact.value, {
            args: values['fail-output'] ? ['--fail-output'] : [],
        });
        if (!run.ok) {
            console.error(JSON.stringify(run.diagnostics, null, 2));
            process.exit(2);
        }
        process.stdout.write(run.stdout);
        process.stderr.write(run.stderr);
        process.exitCode = run.status ?? 70;
    }
} catch (error) {
    console.error(error);
    process.exitCode = 2;
}
