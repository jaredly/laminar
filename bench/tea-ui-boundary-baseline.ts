// Stage 0 baseline of docs/plans/platform-retained-value-bindings.md: what today's real-value
// tea-ui loop (ABI 1, structural boundary conversion) costs, split into the parts a by-reference
// ABI could remove and the parts it could not.
//
// The application is the shipped todo example, built optimized with no tracing (the host `Loop`
// runs with `trace: false`; no entry saves a model or fills a frame). The program is called
// exactly as a host calls it: `platformStep(model, msg)` with the previous result's public model
// and a message the view (or the host) produced.
//
// Boundary conversion cannot be timed from inside the generated module (its adapters are not
// exported), so the script builds a *measurement copy* of the platform in a temporary directory
// and adds a few extra entries to its `entry.lm` and `Driver.lm`. The shipped sources are never
// modified, and every extra entry reuses the unmodified `init`, `update` and `view`:
//
//   in.model      platformPassModel(model)       model in (public -> internal), returns 0
//   in.msg        platformPassMsg(msg)           message in, returns 0
//   echo.model    platformEchoModel(model)       model in and out
//   in.view       platformPassView(view)         a view tree in (public -> internal), returns 0
//   echo.view     platformEchoView(view)         a view tree in and out
//   view.out      platformMakeView(model)        model in, build the view, view out
//   update.only   platformUpdateOnly(model, msg) model and msg in, update, returns a status
//   step.*        platformStep(model, msg)       the shipped entry: in, update, view, out (all)
//   save / load   platformSave / platformLoad    explicit persistence (snapshot bytes, off the hot path)
//   host.*        the host's view traversal and DOM-free rendering (host/ts-browser/vdom.ts)
//   loop.send     Loop.send(msg) with trace off  one host cycle: program call + adopting the result
//
// Derived (see the `derived` record): conversion in ~ in.model + in.msg; model out ~ echo.model -
// in.model; view out ~ echo.view - in.view; update ~ update.only - in.model - in.msg; building
// the view ~ view.out - in.model - view out. A program-side probe of the view cannot isolate
// construction (it copies the tree, which costs more than the conversion). Differences of
// medians are estimates, not exact attributions (JIT and GC move between phases).
//
//   bun bench/tea-ui-boundary-baseline.ts [--sizes 0,10,100,1000] [--warmup 3] [--samples 15]
//       [--target ts-browser|ts] [--out bench/results/tea-ui-boundary-baseline.jsonl]
//
// Each JSONL line is one (size, phase) with its raw per-sample times in milliseconds (each sample
// is the mean of `inner` back-to-back calls so a sample lasts at least ~2 ms), plus a header line
// with the environment. Workloads: 0/10/100/1000 todo items; a view-created message (a checkbox's
// Toggle taken from the view), a host-created message (`Add`), and a rejected message (the model
// comes back unchanged).
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildArtifact, prepareProject } from '../src/platform-project.ts';
import { tsTarget } from '../src/backend/target.ts';

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1]! : fallback;
};
const sizes = option('--sizes', '0,10,100,1000').split(',').map(Number);
const warmup = Number(option('--warmup', '3'));
const samples = Number(option('--samples', '15'));
const targetName = option('--target', 'ts-browser') as 'ts-browser' | 'ts';
const outFile = resolve(option('--out', ''));
const hostDir = targetName === 'ts-browser' ? 'ts-browser' : 'ts-node';

const repo = join(import.meta.dir, '..');
const scratch = mkdtempSync(join(tmpdir(), 'tea-ui-baseline-'));

// ---------------------------------------------------------------------------------------------
// The measurement copy of tea-ui.
// ---------------------------------------------------------------------------------------------

cpSync(join(repo, 'examples/platforms/tea-ui'), join(scratch, 'tea-ui'), { recursive: true });
const platform = join(scratch, 'tea-ui/platform');

const extraEntries = [
    'platformPassModel',
    'platformPassMsg',
    'platformEchoModel',
    'platformPassView',
    'platformEchoView',
    'platformMakeView',
    'platformUpdateOnly',
];
const edit = (path: string, transform: (text: string) => string) =>
    writeFileSync(path, transform(readFileSync(path, 'utf8')));

edit(join(platform, 'entry.lm'), (text) =>
    text.replace(
        /\n\/\/ Foreign startup explicitly roots the wrappers/,
        `
fn platformPassModel(model: Model): Int { 0 }

fn platformPassMsg(msg: Msg): Int { 0 }

fn platformEchoModel(model: Model): Model { model }

fn platformPassView(node: Node(Msg)): Int { 0 }

fn platformEchoView(node: Node(Msg)): Node(Msg) { node }

fn platformMakeView(model: Model): Node(Msg) { view(model) }

fn platformUpdateOnly(model: Model, msg: Msg): Int { Driver.status(update, model, msg) }

// Foreign startup explicitly roots the wrappers`,
    ),
);
edit(join(platform, 'Driver.lm'), (text) => {
    const needle = '    // A model as the canonical `Schema.Input` snapshot bytes.';
    if (!text.includes(needle)) throw Error('Driver.lm changed: update the measurement copy');
    return text.replace(
        needle,
        `    fn status(update: (model, msg) ={Ui.Error, ![]}> model, model: model, message: msg): Int {
        try {
            let _next = update(model, message)
            0
        } catch {
            Rejected(_) -> 3
        }
    }

${needle}`,
    );
});
edit(join(platform, 'platform.json'), (text) => {
    const manifest = JSON.parse(text);
    manifest.entries.push(...extraEntries);
    for (const adapter of manifest.adapters)
        for (const name of extraEntries) adapter.exports[name] = name;
    return JSON.stringify(manifest, null, 4);
});

const appFile = join(scratch, 'tea-ui/apps/todo/main.lm');
const destination = join(scratch, 'out');
const buildStart = performance.now();
buildArtifact(
    prepareProject({
        file: appFile,
        text: readFileSync(appFile, 'utf8'),
        sourceId: appFile,
        target: targetName,
        typeErrors: 'strict',
        mode: 'dual',
        optimize: true,
        resolveTarget: () =>
            tsTarget(
                'tea-ui-baseline',
                targetName === 'ts-browser' ? { features: ['browser'] } : {},
            ),
    } as never),
    { destination, optimize: true, cache: { mode: 'disabled' } },
);
const buildMs = performance.now() - buildStart;

const root = pathToFileURL(join(destination, 'dist/')).href;
const program: any = await import(`${root}laminar_generated/program.js`);
const modelCodec: any = await import(`${root}laminar_generated/schema/model.js`);
const view: any = await import(`${root}host/${hostDir}/view.js`);
const vdom: any =
    targetName === 'ts-browser' ? await import(`${root}host/ts-browser/vdom.js`) : undefined;

// ---------------------------------------------------------------------------------------------
// Measurement.
// ---------------------------------------------------------------------------------------------

const stats = (xs: number[]) => {
    const sorted = [...xs].sort((a, b) => a - b);
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
    return { min: sorted[0]!, median: at(0.5), p90: at(0.9), max: sorted.at(-1)! };
};

const lines: string[] = [];
const record = (line: Record<string, unknown>) => {
    lines.push(JSON.stringify(line));
};

/** Mean ms per call over `inner` calls, repeated for each sample after warmup. */
function measure(size: number, phase: string, note: string, work: () => unknown): number {
    let inner = 1;
    // Calibrate on the first warmup rounds: enough calls that a sample lasts about 2 ms.
    for (let round = 0; round < warmup; round++) {
        const start = performance.now();
        for (let i = 0; i < inner; i++) work();
        const took = performance.now() - start;
        if (took < 2)
            inner = Math.min(500, Math.max(inner, Math.ceil((inner * 2) / Math.max(took, 0.001))));
    }
    const times: number[] = [];
    for (let s = 0; s < samples; s++) {
        const start = performance.now();
        for (let i = 0; i < inner; i++) work();
        times.push((performance.now() - start) / inner);
    }
    const summary = stats(times);
    record({ size, phase, note, inner, warmup, samples, ...summary, raw: times });
    console.log(
        `${String(size).padStart(5)}  ${phase.padEnd(22)} median ${summary.median.toFixed(4).padStart(9)} ms  min ${summary.min.toFixed(4).padStart(9)}  p90 ${summary.p90.toFixed(4).padStart(9)}  (x${inner})`,
    );
    return summary.median;
}

const bytesToVector = (bytes: Uint8Array) => new program.Vector(Array.from(bytes));

record({
    kind: 'environment',
    date: new Date().toISOString(),
    bun: Bun.version,
    platform: `${process.platform}-${process.arch}`,
    target: targetName,
    optimize: true,
    tracing: false,
    sizes,
    warmup,
    samples,
    buildMs,
    command: `bun bench/tea-ui-boundary-baseline.ts ${args.join(' ')}`.trim(),
});

const medians = new Map<string, number>();
for (const size of sizes) {
    const items = Array.from({ length: size }, (_, i) => ({
        id: String(i + 1),
        title: `task ${i + 1}`,
        done: i % 2 === 0,
    }));
    const encoded = modelCodec.encodeInput({ items, nextId: String(size + 1) });
    if (!encoded.ok) throw Error(JSON.stringify(encoded.errors));
    const loaded = program.platformLoad(bytesToVector(encoded.bytes));
    if (loaded.status !== 0) throw Error(loaded.message);
    const model = loaded.model;
    const shown = program.platformMakeView(model);

    // A view-created message (the first checkbox's Toggle) and a host-created one.
    const actions = view.actions(shown) as { kind: string; message: unknown }[];
    const viewMsg =
        size === 0
            ? { tag: 'Add', items: ['task 1'] }
            : actions.find((a) => a.kind === 'checkbox')!.message;
    const hostMsg = { tag: 'Add', items: ['made by the host'] };
    const rejectMsg = { tag: 'Remove', items: [size + 1000] };

    // Sanity: the entries behave, and what crosses is a fresh object each time.
    const stepped = program.platformStep(model, viewMsg);
    if (stepped.status !== 0) throw Error(`step failed: ${stepped.message}`);
    const rejected = program.platformStep(model, rejectMsg);
    if (rejected.status !== 3) throw Error(`expected a rejection, got ${rejected.status}`);
    if (program.platformUpdateOnly(model, rejectMsg) !== 3) throw Error('status entry disagrees');
    if (program.platformUpdateOnly(model, viewMsg) !== 0) throw Error('status entry disagrees');
    const again = program.platformStep(model, viewMsg);
    // The echo entry really converts: an equal but fresh model (new object, new item array).
    const echoed = program.platformEchoModel(model);
    const text = (value: unknown) =>
        JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? `${item}n` : item));
    if (text(echoed) !== text(model)) throw Error('echo entry changed the model');
    record({
        kind: 'identity',
        size,
        echoModelEqual: true,
        echoModelFreshObject: echoed !== model,
        echoModelFreshItems: echoed.items !== model.items,
        stepModelIsInput: stepped.model === model,
        rejectedModelIsInput: rejected.model === model,
        sameStepTwiceSameModelObject: stepped.model === again.model,
        sameViewTwiceSameObject: stepped.view === again.view,
    });

    const m = (phase: string, note: string, work: () => unknown) =>
        medians.set(`${size}/${phase}`, measure(size, phase, note, work));

    m('in.model', 'model in, returns 0', () => program.platformPassModel(model));
    m('in.msg', 'message in, returns 0', () => program.platformPassMsg(viewMsg));
    m('echo.model', 'model in and out', () => program.platformEchoModel(model));
    m('in.view', 'a whole view tree in, returns 0', () => program.platformPassView(shown));
    m('echo.view', 'a whole view tree in and out', () => program.platformEchoView(shown));
    m('view.out', 'model in, view built, view out', () => program.platformMakeView(model));
    m('update.only', 'model and message in, update, status out', () =>
        program.platformUpdateOnly(model, viewMsg),
    );
    m('step.toggle.viewMsg', 'shipped platformStep, view-created Toggle (model changes)', () =>
        program.platformStep(model, viewMsg),
    );
    m('step.add.hostMsg', 'shipped platformStep, host-created Add (model changes)', () =>
        program.platformStep(model, hostMsg),
    );
    m('step.reject.unchanged', 'shipped platformStep, rejected message (model unchanged)', () =>
        program.platformStep(model, rejectMsg),
    );

    // Explicit persistence, off the hot path.
    m('save', 'platformSave + bytes to Uint8Array', () =>
        view.bytesOf(program.platformSave(model).bytes),
    );
    m('load', 'platformLoad from snapshot bytes (Vector built each call)', () =>
        program.platformLoad(bytesToVector(encoded.bytes)),
    );

    // The host's traversal and rendering of the view it received.
    m('host.actions', 'actions(view): walk the view for buttons and checkboxes', () =>
        view.actions(shown),
    );
    if (vdom) {
        m('host.toVirtual', 'toVirtual(view): DOM-free element tree', () => vdom.toVirtual(shown));
        m('host.toHtml', 'toHtml(toVirtual(view)): serialized HTML', () =>
            vdom.toHtml(vdom.toVirtual(shown)),
        );
    }

    // One host cycle with tracing off: program call plus adopting the result as the held state.
    const loop = new view.Loop(program, { trace: false });
    const first = loop.restore(encoded.bytes);
    if (first.status !== 0) throw Error(first.message);
    m('loop.send.reject', 'Loop.send, rejected message, trace off', () => loop.send(rejectMsg));

    const get = (phase: string) => medians.get(`${size}/${phase}`)!;
    record({
        kind: 'derived',
        size,
        note: 'differences of medians (ms); estimates, not exact attributions',
        conversionIn: get('in.model') + get('in.msg'),
        modelOutEstimate: get('echo.model') - get('in.model'),
        viewOutEstimate: get('echo.view') - get('in.view'),
        viewBuildEstimate: get('view.out') - get('in.model') - (get('echo.view') - get('in.view')),
        updateEstimate: get('update.only') - get('in.model') - get('in.msg'),
        stepToggle: get('step.toggle.viewMsg'),
        stepToggleMinusUpdateEntry: get('step.toggle.viewMsg') - get('update.only'),
    });
}

if (outFile && option('--out', '')) {
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, lines.join('\n') + '\n');
    console.log(`wrote ${outFile}`);
}
if (existsSync(scratch)) rmSync(scratch, { recursive: true, force: true });
