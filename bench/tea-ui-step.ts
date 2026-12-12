// HISTORICAL. This measured the structural tea-ui (ABI 1) of platform unions 04. tea-ui is now on
// the reference interface (ABI 3), so the script extracts the tea-ui of `BASELINE_COMMIT` (the last
// structural one, `git archive`) and builds that; only `--native` still matches its entries (the
// snapshot-bytes entries no longer exist there). Use `bench/tea-ui-reference-compare.ts` for current
// measurements. Original description:
//
// A small, cheap measurement of the tea-ui step (docs/plans/platform-unions-04-boundary-recursive-types.md,
// "Gate before stage 6"). Builds the todo application for ts-browser, loads a model of N tasks and
// times `platformStep` for a Toggle (the model changes, the view is rebuilt in full) and a rejected
// Remove (the model comes back unchanged). Each timed call is what a host does per click: the
// program entry plus the host-side work on its result (parsing the view JSON and unpacking the snapshot
// bytes in the bytes transport, nothing in the native transport).
//
//   bun bench/tea-ui-step.ts [--native] [--sizes 10,100,400] [--steps 40]
//
// `--native` times the native-values entries (`platformLoad`, `platformStep(model, msg)`); without it
// the snapshot-bytes entries (`platformRestore`, `platformStep(snapshot, message)`).
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildArtifact, prepareProject } from '../src/platform-project.ts';
import { tsTarget } from '../src/backend/target.ts';
import { BASELINE_COMMIT, extractTeaUi, scratchDir } from './tea-ui-arms.ts';

const args = process.argv.slice(2);
const native = args.includes('--native');
const option = (name: string, fallback: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1]! : fallback;
};
const sizes = option('--sizes', '10,100,400').split(',').map(Number);
const steps = Number(option('--steps', '40'));

const destination = scratchDir('tea-ui-bench-');
const file = join(extractTeaUi(BASELINE_COMMIT, join(destination, 'source')), 'apps/todo/main.lm');
buildArtifact(
    prepareProject({
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target: 'ts-browser',
        typeErrors: 'strict',
        mode: 'dual',
        optimize: true,
        resolveTarget: () => tsTarget('tea-ui-bench', { features: ['browser'] }),
    } as never),
    { destination: join(destination, 'out'), optimize: true, cache: { mode: 'disabled' } },
);
const root = pathToFileURL(join(destination, 'out/dist/')).href;
const program: any = await import(`${root}laminar_generated/program.js`);
const modelCodec: any = await import(`${root}laminar_generated/schema/model.js`);
const msgCodec: any = await import(`${root}laminar_generated/schema/msg.js`);

const vector = (bytes: Uint8Array) => new program.Vector(Array.from(bytes));
const bytesOf = (v: any) => Uint8Array.from(v.items as number[]);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const ms = (n: number) => n.toFixed(2).padStart(8);

console.log(
    `transport: ${native ? 'native values' : 'snapshot bytes + view JSON'}; ${steps} steps per size (median ms)`,
);
for (const size of sizes) {
    const items = Array.from({ length: size }, (_, i) => ({
        id: String(i + 1),
        title: `task ${i + 1}`,
        done: i % 2 === 0,
    }));
    const encoded = modelCodec.encodeInput({ items, nextId: String(size + 1) });
    if (!encoded.ok) throw Error(JSON.stringify(encoded.errors));
    const id = (n: number) => (native ? n : String(n));
    const toggle = (n: number) => ({ tag: 'Toggle', items: [id(n)] });
    const remove = (n: number) => ({ tag: 'Remove', items: [id(n)] });

    let state: any;
    if (native) {
        const loaded = program.platformLoad(vector(encoded.bytes));
        if (loaded.status !== 0) throw Error(loaded.message);
        state = loaded.model;
    } else {
        const loaded = program.platformRestore(vector(encoded.bytes));
        if (loaded.status !== 0) throw Error(loaded.message);
        state = bytesOf(loaded.model);
    }
    const stepWith = (msg: any): [number, any] => {
        const message = native ? undefined : msgCodec.encodeInput(msg).bytes;
        const start = performance.now();
        let result: any;
        if (native) {
            result = program.platformStep(state, msg);
        } else {
            result = program.platformStep(vector(state), vector(message));
            JSON.parse(result.view);
            bytesOf(result.model);
        }
        return [performance.now() - start, result];
    };
    const adopt = (r: any) => {
        state = native ? r.model : bytesOf(r.model);
    };
    for (let i = 0; i < 3; i++) adopt(stepWith(toggle(1 + (i % size)))[1]);
    const toggles: number[] = [];
    for (let i = 0; i < steps; i++) {
        const [t, r] = stepWith(toggle(1 + ((i * 7) % size)));
        toggles.push(t);
        adopt(r);
    }
    const rejected: number[] = [];
    for (let i = 0; i < Math.max(5, steps / 4); i++) {
        const [t, r] = stepWith(remove(size + 1000));
        if (r.status !== 3) throw Error(`expected a rejection, got ${r.status}`);
        rejected.push(t);
    }
    console.log(
        `${String(size).padStart(5)} tasks: toggle ${ms(median(toggles))}   rejected ${ms(median(rejected))}`,
    );
}
rmSync(destination, { recursive: true, force: true });
