// Experimental internal-value bridge: deliberately bypasses public boundary validation.
// Run: bun spikes/retained-values/spike.ts
// Optimized: SPIKE_OPTIMIZE=1 bun spikes/retained-values/spike.ts
// Optional sizes: SPIKE_SIZES=1000 (default 0,10,100,250)
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepareProject } from '../../src/platform-project.ts';
import { tsTarget } from '../../src/backend/target.ts';
import { compileTs } from '../../src/compiler.ts';

// Not a public API. The object token is deliberately instance-local and unforgeable.
// Production lowering must keep these values private inside the generated module.
class Retained {
    private values = new Map<object, unknown>();
    private closed = false;
    constructor(private program: any) {}
    private get(handle: object): unknown {
        if (this.closed) throw Error('closed instance');
        if (!this.values.has(handle)) throw Error('stale or foreign handle');
        return this.values.get(handle);
    }
    create(value: unknown): object {
        if (this.closed) throw Error('closed instance');
        const handle = Object.freeze({});
        this.values.set(handle, value);
        return handle;
    }
    step(handle: object, message: unknown): number {
        const old = this.get(handle);
        const result = this.program.spikeStep(old, message);
        // Commit only after rendering succeeds. Rejection retains the old model.
        this.program.spikeRender(result.model);
        if (result.status === 0) this.values.set(handle, result.model);
        return result.status;
    }
    render(handle: object): string {
        return this.program.spikeRender(this.get(handle));
    }
    inspectForTest(handle: object): unknown {
        return this.get(handle);
    }
    release(handle: object): void {
        this.get(handle);
        this.values.delete(handle);
    }
    close(): void {
        this.values.clear();
        this.closed = true;
    }
}

const extra = `
fn spikeRestore(mut snapshot) {
    match Snapshot.restore(Model.schema(), ~snapshot) {
        Schema.Result.Ok(model) -> model
        Schema.Result.Err(_) -> init()
    }
}
fn spikeSave(model: Model) { try { Snapshot.save(Model.schema(), model) } catch { _ -> Schema.Result.Err("internal") } }
fn spikeRender(model: Model) { try { Render.view(Msg.schema(), view(model)) } catch { _ -> "internal" } }
fn spikeStep(model: Model, mut message) {
    match Snapshot.restore(Msg.schema(), ~message) {
        Schema.Result.Err(errors) -> {model: model, status: 2, message: Schema.errorsText(errors)}
        Schema.Result.Ok(msg) -> {
            try {
                {model: update(model, msg), status: 0, message: ""}
            } catch {
                Rejected(why) -> {model: model, status: 3, message: why}
            }
        }
    }
}
fn spikeFatal() {
    let x = 0
    1 / x
}
fn spikeTrap() { try { spikeFatal() } catch { _ -> 0 } }
`;
const root = resolve(import.meta.dir, '../..');
const dir = mkdtempSync(join(tmpdir(), 'retained-spike-'));
cpSync(join(root, 'examples/platforms/tea-ui'), join(dir, 'tea-ui'), { recursive: true });
const platform = join(dir, 'tea-ui/platform');
const manifestPath = join(platform, 'platform.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
manifest.link.imports.push('Snapshot', 'Render');
writeFileSync(manifestPath, JSON.stringify(manifest));
writeFileSync(join(platform, 'entry.lm'), readFileSync(join(platform, 'entry.lm'), 'utf8') + extra);
const file = join(dir, 'tea-ui/apps/todo/main.lm');
const source = readFileSync(file, 'utf8');
const project = prepareProject({
    file,
    text: source,
    sourceId: file,
    target: 'ts',
    mode: 'dual',
    typeErrors: 'strict',
    resolveTarget: () => tsTarget('retained-spike'),
});
const names = [
    'platformStart',
    'platformRestore',
    'platformStep',
    'init',
    'spikeRestore',
    'spikeSave',
    'spikeRender',
    'spikeStep',
    'spikeTrap',
];
try {
    for (const optimize of [process.env.SPIKE_OPTIMIZE === '1']) {
        const compiled = compileTs(project.program, {
            entryGuard: true,
            optimization: { optimize },
            exports: names.map((name) => ({
                name,
                definition: project.checked.rootScope.values.get(name)!,
            })),
        });
        const path = join(dir, `program-${optimize}.ts`);
        writeFileSync(
            path,
            compiled.code +
                `
const rememberedForSpike = new Map();
export function rememberForSpike(value) { const token = {}; rememberedForSpike.set(token, value); return token; }
export function recallForSpike(token) { return rememberedForSpike.get(token); }
`,
        );
        const program = await import(pathToFileURL(path).href);
        const modelEncoder = await import(
            'data:text/javascript;base64,' +
                Buffer.from(
                    project.resolvedSchemas.find((s) => s.written === 'Model')!.artifact.jsModule,
                ).toString('base64')
        );
        const msgEncoder = await import(
            'data:text/javascript;base64,' +
                Buffer.from(
                    project.resolvedSchemas.find((s) => s.written === 'Msg')!.artifact.jsModule,
                ).toString('base64')
        );
        const vec = (bytes: Uint8Array) => new program.Vector(Array.from(bytes));
        const msg = (value: unknown) => {
            const result = msgEncoder.encodeInput(value);
            assert(result.ok);
            return result.bytes;
        };
        const message = msg({ tag: 'Add', items: ['new'] });
        const refused = msg({ tag: 'Add', items: [''] });
        console.log(
            JSON.stringify({
                optimize,
                generatedCopySites: (compiled.code.match(/rt\.copy\(/g) ?? []).length,
            }),
        );
        for (const size of (process.env.SPIKE_SIZES ?? '0,10,100,250').split(',').map(Number)) {
            const input = {
                items: Array.from({ length: size }, (_, i) => ({
                    id: String(i + 1),
                    title: `task ${i}`,
                    done: false,
                })),
                nextId: String(size + 1),
            };
            const encoded = modelEncoder.encodeInput(input);
            assert(encoded.ok, JSON.stringify(encoded));
            const bytes = encoded.bytes;
            const original = program.spikeRestore(vec(bytes));
            const token = program.rememberForSpike(original);
            program.platformStart();
            assert.equal(program.recallForSpike(token), original);
            const snapshot = program.platformStep(vec(bytes), vec(message));
            const retained = program.spikeStep(original, vec(message));
            assert.equal(retained.status, snapshot.status);
            assert.equal(program.spikeRender(retained.model), snapshot.view);
            const saved = program.spikeSave(retained.model);
            assert.deepEqual(saved.items[0].items, snapshot.model.items);
            const rejected = program.spikeStep(original, vec(refused));
            assert.equal(rejected.status, 3);
            assert.equal(program.spikeRender(rejected.model), program.spikeRender(original));
            const invalid = program.spikeStep(original, vec(new Uint8Array([255])));
            assert.equal(invalid.status, 2);
            // Retain a genuine generated value between entries without any serialization.
            const table = new Retained(program);
            const handle = table.create(original);
            assert.equal(table.step(handle, vec(refused)), 3);
            assert.equal(table.render(handle), program.spikeRender(original));
            assert.equal(table.step(handle, vec(new Uint8Array([255]))), 2);
            table.step(handle, vec(message));
            assert.equal(table.render(handle), snapshot.view);
            table.release(handle);
            assert.throws(() => table.render(handle), /stale/);
            assert.throws(() => table.release(handle), /stale/);
            const other = new Retained(program);
            const otherHandle = other.create(original);
            assert.throws(() => table.render(otherHandle), /stale/);
            // Inject failures after update and before commit; the previous value survives.
            const failing = new Retained({
                ...program,
                spikeRender: () => {
                    throw Error('render failed');
                },
            });
            const failureHandle = failing.create(original);
            assert.throws(() => failing.step(failureHandle, vec(message)), /render failed/);
            assert.equal(failing.inspectForTest(failureHandle), original);
            failing.close();
            other.close();
            assert.throws(() => other.render(otherHandle), /closed/);
            const sample = (f: () => unknown) => {
                for (let i = 0; i < (size >= 250 ? 0 : 1); i++) f();
                const samples = Array.from({ length: size >= 250 ? 1 : 5 }, () => {
                    const start = performance.now();
                    f();
                    return performance.now() - start;
                }).sort((a, b) => a - b);
                return Number(samples[Math.floor(samples.length / 2)].toFixed(3));
            };
            const snapshotMs = sample(() => program.platformStep(vec(bytes), vec(message)));
            const retainedMs = sample(() => {
                const result = program.spikeStep(original, vec(message));
                program.spikeRender(result.model);
            });
            const updateMs = sample(() => program.spikeStep(original, vec(message)));
            const renderMs = sample(() => program.spikeRender(original));
            console.log(
                JSON.stringify({
                    size,
                    bytes: bytes.length,
                    snapshotMs,
                    retainedMs,
                    updateMs,
                    renderMs,
                    speedup: Number((snapshotMs / retainedMs).toFixed(2)),
                }),
            );
        }
        // Checked failure recovery leaves the module usable, too.
        assert.equal(program.spikeTrap(), 0);
        assert(program.platformStart());
        assert.throws(() => program.platformStep(null, null));
        assert(program.platformStart());
        console.log(
            JSON.stringify({
                optimize,
                lifecycleAssertions: 'passed',
                uncheckedFailureLeavesModuleUsable: true,
            }),
        );
    }
    const fatalProject = prepareProject({
        file,
        text: source + '\nfn spikePanic(): Int { missingForSpike }\n',
        sourceId: file,
        target: 'ts',
        mode: 'dual',
        typeErrors: 'defer',
        resolveTarget: () => tsTarget('retained-spike'),
    });
    const fatalCode = compileTs(fatalProject.program, {
        entryGuard: true,
        exports: ['spikePanic', 'platformStart'].map((name) => ({
            name,
            definition: fatalProject.checked.rootScope.values.get(name)!,
        })),
    });
    const fatalPath = join(dir, 'fatal.ts');
    writeFileSync(fatalPath, fatalCode.code);
    const fatalJs = new Bun.Transpiler({ loader: 'ts' }).transformSync(fatalCode.code);
    const fatal = await import(
        'data:text/javascript;base64,' + Buffer.from(fatalJs).toString('base64')
    );
    assert.throws(
        () => fatal.spikePanic(),
        (error: any) => error instanceof fatal.LaminarTrap,
    );
    assert(fatal.platformStart());
    console.log(JSON.stringify({ fatalTrapLeavesModuleUsable: true }));
} finally {
    rmSync(dir, { recursive: true, force: true });
}
