import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    assembleArtifact,
    emitBoundary,
    localToolchainResolver,
    memoryInputMaterializer,
    runArtifact,
} from '@/src/boundary/index.ts';
import { defaultAssemblyDrivers, defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { backendAvailable } from '../backend/backends.ts';
import { bindingFile, boundaryEffectAliases } from './helpers.ts';

it.skipIf(!backendAvailable('go'))(
    'Go converts payloadless checked errors in both boundary directions',
    () => {
        const fixture = buildBoundaryFixture({
            effectAliases: boundaryEffectAliases,
            root: '/app/main.lm',
            modules: {
                '/app/Console.lm': `type Console := {}
impl Console {
    alias Error = [OutputFailed]
    line :: () ={Error, !Stdout}> ()
    fn line() { () }
}`,
                '/app/main.lm': 'import Console\nfn main() { Console.line() }\n()',
            },
            operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'test:cli' }],
            exports: [{ name: 'main' }],
            profile: 'go-native',
            target: detectTarget('go'),
            typeErrors: 'strict',
        });
        fixture.spec.bindings = bindingFile(fixture, {
            hostedSymbols: ['Line'],
            exportSymbols: ['Run'],
        });
        fixture.spec.assembly = {
            root: '/assembly',
            profile: 'go-native',
            declaration: { module: 'host/go' },
            bindings: 'host/go/bindings.json',
        };
        const boundary = fixture.validate();
        if (!boundary.ok) throw Error(JSON.stringify(boundary.diagnostics));
        const emitted = emitBoundary(boundary.value, defaultBoundaryTargets);
        const bytes = (text: string) => new TextEncoder().encode(text);
        const root = mkdtempSync(join(tmpdir(), 'laminar-payloadless-'));
        try {
            const artifact = assembleArtifact(
                emitted,
                {
                    destination: join(root, 'artifact'),
                    resolver: localToolchainResolver,
                    inputs: memoryInputMaterializer({
                        files: [
                            { path: 'host/go/go.mod', bytes: bytes('module host\n\ngo 1.24\n') },
                            { path: 'host/go/go.sum', bytes: bytes('') },
                            {
                                path: 'host/go/bindings.json',
                                bytes: emitted.files.find((f) => f.path.endsWith('bindings.json'))!
                                    .bytes,
                            },
                            {
                                path: 'host/go/main.go',
                                bytes: bytes(`package main
import "host/laminar_generated/bindings"
type host struct { fail bool }
func (h host) Line() bindings.LmLineOutcome {
    out := bindings.LmLineOutcome{Status: bindings.StatusOk}
    if h.fail { out.Status = bindings.StatusDeclaredError; out.Error.Case = 1 }
    return out
}
func main() {
    for _, fail := range []bool{false, true} {
        instance, fatal := bindings.New(host{fail: fail})
        if fatal != nil { panic(fatal) }
        out := instance.Run()
        if fail {
            if out.Status != bindings.StatusDeclaredError || out.Error.Case != 1 { panic("error lost") }
        } else if out.Status != bindings.StatusOk { panic("success lost") }
        if instance.Destroy() != nil { panic("cleanup failed") }
    }
}
`),
                            },
                        ],
                    }),
                },
                defaultAssemblyDrivers,
            );
            if (!artifact.ok) throw Error(JSON.stringify(artifact));
            const run = runArtifact(artifact.value);
            if (!run.ok) throw Error(JSON.stringify(run.diagnostics));
            expect(run.status).toBe(0);
            expect(run.stderr).toBe('');
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    },
    120000,
);
