// Stage 6 of docs/plans/platform-retained-value-bindings.md: the three-arm comparison that is the
// decision input for the reference interface (there is no promised speedup threshold).
//
// Arms (the same todo application, optimized, no tracing, the same workloads):
//
//   structural    tea-ui as it was before the migration (ABI 1: every entry validates and rebuilds
//                 its arguments and result), extracted with `git archive` from BASELINE_COMMIT.
//   reference     the shipped tea-ui on ABI 3: values cross unchanged, the host reads them in place
//                 (direct field reads, `LmList.iterate`, the generated vdom renderer).
//   materialized  the same ABI 3 program driven the way the structural ABI forced: each frame the host
//                 converts the held model and the message in with `values.host.<Type>.fromHost`, calls the
//                 entry, converts the new model and the view out with `toHost`, and renders the plain
//                 view with the structural host's renderer. Explicit full materialization.
//
// Phases are grouped so the program call, the host's traversal and persistence are never added
// together by accident (the *frame* group is the sum a host actually pays per interaction):
//
//   program       what the generated entry costs: the shipped `platformStep` for a view-created message
//                 (a checkbox's Toggle taken from the view), a host-created message (`Add`) and a rejected
//                 message (the model comes back unchanged), plus measurement-only entries: pass-through
//                 (`pass.*` take a value and return 0), echo (`echo.*` return what they were given),
//                 `view.build` (model in, view built, view out) and `update.only`.
//   traversal     what the host does with the result: `select.*` and `walk.*` read the object in place
//                 (selective, no helper), `helper.*` use the generated helpers and the vdom renderer,
//                 `plain.*` the structural host's code over materialized plain data.
//   materialize   the explicit conversions of the third arm (`model.in`, `msg.in`, `model.out`, `view.out`).
//   persistence   `platformSave` + bytes copied out, and `platformLoad` of copied-in bytes.
//   frame         one interaction end to end: program call (+ conversions for `materialized`) + the
//                 renderer (`render`) or only a selective read (`select`).
//
//   bun bench/tea-ui-reference-compare.ts [--sizes 0,10,100,1000] [--warmup 5] [--samples 25]
//       [--source-commit 1eee99e] [--heap-frames 3000] [--out bench/results/tea-ui-reference-compare.jsonl]
//
// Each JSONL line is one (arm, size, group, phase) with the raw per-sample times in ms (a sample is
// the mean of `inner` back-to-back calls so it lasts about 2 ms), plus an environment header, identity
// facts, heap evidence and a summary. A phase is calibrated and warmed up for `warmup` rounds first.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildArtifact, prepareProject } from '../src/platform-project.ts';
import { tsTarget } from '../src/backend/target.ts';
import {
    addMeasurementEntries,
    BASELINE_COMMIT,
    extractTeaUi,
    scratchDir,
    sizesOf,
    stats,
    todoItems,
} from './tea-ui-arms.ts';

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1]! : fallback;
};
const sizes = sizesOf(option('--sizes', '0,10,100,1000'));
const warmup = Number(option('--warmup', '5'));
const samples = Number(option('--samples', '25'));
const sourceCommit = option('--source-commit', BASELINE_COMMIT);
const heapFrames = Number(option('--heap-frames', '3000'));
const outOption = option('--out', '');
const outFile = outOption ? resolve(outOption) : '';

const repo = join(import.meta.dir, '..');
const scratch = scratchDir('tea-ui-compare-');

// ---------------------------------------------------------------------------------------------
// Build both measurement copies.
// ---------------------------------------------------------------------------------------------

function build(name: string, teaUi: string): string {
    addMeasurementEntries(join(teaUi, 'platform'));
    const appFile = join(teaUi, 'apps/todo/main.lm');
    const destination = join(scratch, `out-${name}`);
    buildArtifact(
        prepareProject({
            file: appFile,
            text: readFileSync(appFile, 'utf8'),
            sourceId: appFile,
            target: 'ts-browser',
            typeErrors: 'strict',
            mode: 'dual',
            optimize: true,
            resolveTarget: () => tsTarget(`tea-ui-${name}`, { features: ['browser'] }),
        } as never),
        { destination, optimize: true, cache: { mode: 'disabled' } },
    );
    return pathToFileURL(join(destination, 'dist/')).href;
}

const buildStart = performance.now();
const structuralRoot = build('structural', extractTeaUi(sourceCommit, join(scratch, 'source')));
const currentCopy = join(scratch, 'current');
cpSync(join(repo, 'examples/platforms/tea-ui'), currentCopy, { recursive: true });
const referenceRoot = build('reference', currentCopy);
const buildMs = performance.now() - buildStart;

const load = async (root: string, path: string): Promise<any> => import(`${root}${path}`);
const structural = {
    program: await load(structuralRoot, 'laminar_generated/program.js'),
    codec: await load(structuralRoot, 'laminar_generated/schema/model.js'),
    view: await load(structuralRoot, 'host/ts-browser/view.js'),
    vdom: await load(structuralRoot, 'host/ts-browser/vdom.js'),
};
const reference = {
    module: await load(referenceRoot, 'laminar_generated/program.js'),
    bindings: await load(referenceRoot, 'laminar_generated/bindings.js'),
    codec: await load(referenceRoot, 'laminar_generated/schema/model.js'),
    view: await load(referenceRoot, 'host/ts-browser/view.js'),
    vdom: await load(referenceRoot, 'host/ts-browser/vdom.js'),
};
if (structural.program.createProgram !== undefined)
    throw Error(`--source-commit ${sourceCommit} is not on the structural ABI`);
if (typeof reference.module.createProgram !== 'function')
    throw Error('the working tree tea-ui is not on the reference interface');

// ---------------------------------------------------------------------------------------------
// Measurement.
// ---------------------------------------------------------------------------------------------

const lines: string[] = [];
const record = (line: Record<string, unknown>) => {
    lines.push(JSON.stringify(line));
};
const medians = new Map<string, number>();

/** Keeps the result of every timed call observable so a call cannot be optimized away. */
let sink: unknown;

/** Mean ms per call over `inner` calls, repeated for each sample after warmup. */
function measure(
    arm: string,
    size: number,
    group: string,
    phase: string,
    note: string,
    work: () => unknown,
): void {
    let inner = 1;
    for (let round = 0; round < warmup; round++) {
        const start = performance.now();
        for (let i = 0; i < inner; i++) sink = work();
        const took = performance.now() - start;
        if (took < 2)
            inner = Math.min(
                20000,
                Math.max(inner, Math.ceil((inner * 2) / Math.max(took, 0.001))),
            );
    }
    const times: number[] = [];
    for (let s = 0; s < samples; s++) {
        const start = performance.now();
        for (let i = 0; i < inner; i++) sink = work();
        times.push((performance.now() - start) / inner);
    }
    const summary = stats(times);
    medians.set(`${arm}/${size}/${group}.${phase}`, summary.median);
    record({ arm, size, group, phase, note, inner, warmup, samples, ...summary, raw: times });
    console.log(
        `${arm.padEnd(12)} ${String(size).padStart(5)}  ${`${group}.${phase}`.padEnd(30)} median ${summary.median.toFixed(5).padStart(10)} ms  min ${summary.min.toFixed(5).padStart(10)}  p90 ${summary.p90.toFixed(5).padStart(10)}  (x${inner})`,
    );
}

const text = (value: unknown) =>
    JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? `${item}n` : item));

record({
    kind: 'environment',
    date: new Date().toISOString(),
    bun: Bun.version,
    platform: `${process.platform}-${process.arch}`,
    target: 'ts-browser',
    optimize: true,
    tracing: false,
    sizes,
    warmup,
    samples,
    sourceCommit,
    buildMs,
    command: `bun bench/tea-ui-reference-compare.ts ${args.join(' ')}`.trim(),
});

// The structural arm calls the module's static exports with plain objects. The other two arms use one
// program instance each (`createProgram({})`), so their JIT feedback is separate from one another.
const structuralProgram = structural.program;
const referenceProgram = reference.module.createProgram({});
const materializedProgram = reference.module.createProgram({});
const { Msg } = reference.bindings;
const sValues = referenceProgram.values;
const mValues = materializedProgram.values;

const bytesToStructural = (bytes: Uint8Array) => new structuralProgram.Vector(Array.from(bytes));

/** A view's leftmost leaf, read with plain field reads (structural and materialized: arrays). */
const leftmostPlain = (node: any): any => {
    while ((node.tag === 'Column' || node.tag === 'Row') && node.items[0].length > 0)
        node = node.items[0][0];
    return node;
};
/** The same in place on the program's value: the first cell's head. */
const leftmostCells = (node: any): any => {
    while ((node.tag === 'Column' || node.tag === 'Row') && node.items[0].tag === 'cons')
        node = node.items[0].items[0];
    return node;
};
/** Count the top container's children by walking its cells directly (no helper, no generator). */
const walkTopCells = (node: any): number => {
    let count = 0;
    if (node.tag === 'Column' || node.tag === 'Row')
        for (let cell = node.items[0]; cell.tag === 'cons'; cell = cell.items[1]) count++;
    return count;
};
/** Every button and checkbox in document order, by walking the cells directly (the program's value, no helper). */
const actionsDirect = (node: any, out: any[] = []): any[] => {
    switch (node.tag) {
        case 'Column':
        case 'Row':
            for (let cell = node.items[0]; cell.tag === 'cons'; cell = cell.items[1])
                actionsDirect(cell.items[0], out);
            break;
        case 'Button':
            out.push(node.items[1]);
            break;
        case 'Checkbox':
            out.push(node.items[2]);
            break;
    }
    return out;
};
const walkTopPlain = (node: any): number =>
    node.tag === 'Column' || node.tag === 'Row' ? node.items[0].length : 0;

for (const size of sizes) {
    const encoded = reference.codec.encodeInput({
        items: todoItems(size),
        nextId: String(size + 1),
    });
    if (!encoded.ok) throw Error(JSON.stringify(encoded.errors));
    const bytes: Uint8Array = encoded.bytes;

    // --- The held state of each arm: the model after loading the same snapshot, and its view.
    const loadedS = structuralProgram.platformLoad(bytesToStructural(bytes));
    const loadedR = referenceProgram.platformLoad(sValues.copyFromUint8Array(bytes));
    if (loadedS.status !== 0 || loadedR.status !== 0) throw Error('load failed');
    const modelS = loadedS.model;
    const viewS = loadedS.view;
    const modelR = loadedR.model;
    const viewR = loadedR.view;
    // The materialized arm holds plain data: what `toHost` gives and what the structural host kept.
    const plainModel = mValues.host.Model.toHost(modelR);
    const plainView = mValues.host.Node.toHost(viewR);

    // Messages. View-created: the first checkbox's Toggle (an Add at size 0, which has no checkbox).
    const viewMsgS =
        size === 0
            ? { tag: 'Add', items: ['task 1'] }
            : structural.view.actions(viewS).find((a: any) => a.kind === 'checkbox').message;
    const viewMsgR =
        size === 0
            ? Msg.Add('task 1')
            : reference.view.actions(viewR).find((a: any) => a.kind === 'checkbox').message;
    const viewMsgPlain =
        size === 0 ? { tag: 'Add', items: ['task 1'] } : mValues.host.Msg.toHost(viewMsgR);
    const rejectId = size + 1000;

    // --- Sanity: the arms agree, and the reference arm passes by identity.
    const stepS = structuralProgram.platformStep(modelS, viewMsgS);
    const stepR = referenceProgram.platformStep(modelR, viewMsgR);
    if (stepS.status !== 0 || stepR.status !== 0) throw Error('step failed');
    if (text(mValues.host.Model.toHost(stepR.model)) !== text(stepS.model))
        throw Error('the arms disagree on the model');
    if (text(mValues.host.Node.toHost(stepR.view)) !== text(stepS.view))
        throw Error('the arms disagree on the view');
    const rejectedR = referenceProgram.platformStep(modelR, Msg.Remove(rejectId));
    const rejectedS = structuralProgram.platformStep(modelS, { tag: 'Remove', items: [rejectId] });
    if (rejectedR.status !== 3 || rejectedS.status !== 3) throw Error('expected a rejection');
    const echoedS = structuralProgram.platformEchoModel(modelS);
    const echoedR = referenceProgram.platformEchoModel(modelR);
    record({
        kind: 'identity',
        size,
        structural: {
            echoModelFreshObject: echoedS !== modelS,
            echoViewFreshObject: structuralProgram.platformEchoView(viewS) !== viewS,
            rejectedModelIsInput: rejectedS.model === modelS,
        },
        reference: {
            echoModelIsInput: echoedR === modelR,
            echoViewIsInput: referenceProgram.platformEchoView(viewR) === viewR,
            rejectedModelIsInput: rejectedR.model === modelR,
        },
    });

    // --- Program group.
    const m = (arm: string, group: string, phase: string, note: string, work: () => unknown) =>
        measure(arm, size, group, phase, note, work);

    const programPhases = (
        arm: string,
        program: any,
        model: any,
        view: any,
        viewMsg: any,
        hostMsg: () => any,
        rejectMsg: any,
    ) => {
        m(arm, 'program', 'step.view', 'platformStep, view-created Toggle (model changes)', () =>
            program.platformStep(model, viewMsg),
        );
        m(arm, 'program', 'step.host', 'platformStep, host-created Add built each call', () =>
            program.platformStep(model, hostMsg()),
        );
        m(arm, 'program', 'step.reject', 'platformStep, rejected message (model unchanged)', () =>
            program.platformStep(model, rejectMsg),
        );
        m(arm, 'program', 'pass.model', 'model in, returns 0', () =>
            program.platformPassModel(model),
        );
        m(arm, 'program', 'pass.msg', 'message in, returns 0', () =>
            program.platformPassMsg(viewMsg),
        );
        m(arm, 'program', 'pass.view', 'a whole view tree in, returns 0', () =>
            program.platformPassView(view),
        );
        m(arm, 'program', 'echo.model', 'model in and out', () => program.platformEchoModel(model));
        m(arm, 'program', 'echo.view', 'a whole view tree in and out', () =>
            program.platformEchoView(view),
        );
        m(arm, 'program', 'view.build', 'model in, view built, view out', () =>
            program.platformMakeView(model),
        );
        m(arm, 'program', 'update.only', 'model and message in, update, status out', () =>
            program.platformUpdateOnly(model, viewMsg),
        );
    };
    programPhases(
        'structural',
        structuralProgram,
        modelS,
        viewS,
        viewMsgS,
        () => ({ tag: 'Add', items: ['made by the host'] }),
        { tag: 'Remove', items: [rejectId] },
    );
    programPhases(
        'reference',
        referenceProgram,
        modelR,
        viewR,
        viewMsgR,
        () => Msg.Add('made by the host'),
        Msg.Remove(rejectId),
    );

    // --- Traversal group.
    const t = (arm: string, phase: string, note: string, work: () => unknown) =>
        m(arm, 'traversal', phase, note, work);
    t('structural', 'select.leftmost', 'read down the first child to a leaf', () =>
        leftmostPlain(viewS),
    );
    t('structural', 'walk.top', 'count the top container children', () => walkTopPlain(viewS));
    t('structural', 'helper.actions', 'actions(view): every button and checkbox', () =>
        structural.view.actions(viewS),
    );
    t('structural', 'helper.toVirtual', 'toVirtual(view): DOM-free element tree', () =>
        structural.vdom.toVirtual(viewS),
    );
    t('structural', 'helper.toHtml', 'toHtml(toVirtual(view))', () =>
        structural.vdom.toHtml(structural.vdom.toVirtual(viewS)),
    );
    t('reference', 'select.leftmost', 'read down the first cell of each container to a leaf', () =>
        leftmostCells(viewR),
    );
    t('reference', 'walk.top', 'count the top container children by walking its cells', () =>
        walkTopCells(viewR),
    );
    t(
        'reference',
        'walk.actions',
        'every action message, walking the cells directly (no helper)',
        () => actionsDirect(viewR),
    );
    t('reference', 'helper.actions', 'actions(view): LmList.iterate over the whole view', () =>
        reference.view.actions(viewR),
    );
    t('reference', 'helper.toVirtual', 'toVirtual(view): in-place renderer', () =>
        reference.vdom.toVirtual(viewR),
    );
    t(
        'reference',
        'helper.toVirtualText',
        "toVirtual(view, Msg.toHost): the structural renderer's work, data-message JSON included",
        () => reference.vdom.toVirtual(viewR, referenceProgram.values.host.Msg.toHost),
    );
    t('reference', 'helper.toHtml', 'toHtml(toVirtual(view))', () =>
        reference.vdom.toHtml(reference.vdom.toVirtual(viewR)),
    );
    t('materialized', 'plain.walk', 'count the top container children (plain arrays)', () =>
        walkTopPlain(plainView),
    );
    t('materialized', 'plain.actions', 'structural host actions() over the plain view', () =>
        structural.view.actions(plainView),
    );
    t('materialized', 'plain.toVirtual', 'structural host toVirtual over the plain view', () =>
        structural.vdom.toVirtual(plainView),
    );
    t('materialized', 'plain.toHtml', 'toHtml(toVirtual(plain view))', () =>
        structural.vdom.toHtml(structural.vdom.toVirtual(plainView)),
    );

    // --- Materialization group (explicit conversions on the reference program).
    const mat = (phase: string, note: string, work: () => unknown) =>
        m('materialized', 'materialize', phase, note, work);
    mat('model.in', 'Model.fromHost(plain model)', () => mValues.host.Model.fromHost(plainModel));
    mat('msg.in', 'Msg.fromHost(plain message)', () => mValues.host.Msg.fromHost(viewMsgPlain));
    mat('model.out', 'Model.toHost(model)', () => mValues.host.Model.toHost(modelR));
    mat('view.out', 'Node.toHost(view)', () => mValues.host.Node.toHost(viewR));

    // --- Persistence group (explicit, off the hot path; the same entries for both ABIs).
    m('structural', 'persistence', 'save', 'platformSave + bytes to Uint8Array', () =>
        structural.view.bytesOf(structuralProgram.platformSave(modelS).bytes),
    );
    m('structural', 'persistence', 'load', 'platformLoad from bytes (Vector built each call)', () =>
        structuralProgram.platformLoad(bytesToStructural(bytes)),
    );
    m('reference', 'persistence', 'save', 'platformSave + copyToUint8Array', () =>
        sValues.copyToUint8Array(referenceProgram.platformSave(modelR).bytes),
    );
    m('reference', 'persistence', 'load', 'platformLoad from copyFromUint8Array(bytes)', () =>
        referenceProgram.platformLoad(sValues.copyFromUint8Array(bytes)),
    );

    // --- Frame group: one interaction end to end (trace off).
    for (const kind of ['view', 'host', 'reject']) {
        const plainMessage = (): any =>
            kind === 'view'
                ? viewMsgPlain
                : kind === 'host'
                  ? { tag: 'Add', items: ['made by the host'] }
                  : { tag: 'Remove', items: [rejectId] };
        const referenceMessage = (): any =>
            kind === 'view'
                ? viewMsgR
                : kind === 'host'
                  ? Msg.Add('made by the host')
                  : Msg.Remove(rejectId);
        const structuralMessage = (): any =>
            kind === 'view'
                ? viewMsgS
                : kind === 'host'
                  ? { tag: 'Add', items: ['made by the host'] }
                  : { tag: 'Remove', items: [rejectId] };
        const f = (arm: string, phase: string, note: string, work: () => unknown) =>
            m(arm, 'frame', `${kind}.${phase}`, note, work);
        f('structural', 'select', 'step, then read the status and the leftmost leaf', () => {
            const result = structuralProgram.platformStep(modelS, structuralMessage());
            return [result.status, leftmostPlain(result.view)];
        });
        f('structural', 'render', 'step, then toVirtual of the new view', () => {
            const result = structuralProgram.platformStep(modelS, structuralMessage());
            return structural.vdom.toVirtual(result.view);
        });
        f(
            'reference',
            'select',
            'step, then read the status and the leftmost leaf in place',
            () => {
                const result = referenceProgram.platformStep(modelR, referenceMessage());
                return [result.status, leftmostCells(result.view)];
            },
        );
        f('reference', 'render', 'step, then toVirtual of the new view in place', () => {
            const result = referenceProgram.platformStep(modelR, referenceMessage());
            return reference.vdom.toVirtual(result.view);
        });
        f(
            'materialized',
            'render',
            'fromHost model and message, step, toHost model and view, plain toVirtual',
            () => {
                const model = mValues.host.Model.fromHost(plainModel);
                const message = mValues.host.Msg.fromHost(plainMessage());
                const result = materializedProgram.platformStep(model, message);
                const nextModel = mValues.host.Model.toHost(result.model);
                const nextView = mValues.host.Node.toHost(result.view);
                return [nextModel, structural.vdom.toVirtual(nextView)];
            },
        );
    }

    // --- One host cycle through the shipped `Loop` (program call plus adopting the result).
    const loopS = new structural.view.Loop(structuralProgram, { trace: false });
    const loopR = new reference.view.Loop(referenceProgram, { trace: false });
    if (loopS.restore(bytes).status !== 0 || loopR.restore(bytes).status !== 0)
        throw Error('loop restore failed');
    m('structural', 'frame', 'loop.reject', 'Loop.send, rejected message, trace off', () =>
        loopS.send({ tag: 'Remove', items: [rejectId] }),
    );
    m('reference', 'frame', 'loop.reject', 'Loop.send, rejected message, trace off', () =>
        loopR.send(Msg.Remove(rejectId)),
    );
}

// ---------------------------------------------------------------------------------------------
// Pass-through scaling: does an entry that only passes a value acquire model-size-dependent work?
// ---------------------------------------------------------------------------------------------

const get = (key: string) => medians.get(key);
const smallest = sizes[0]!;
const largest = sizes.at(-1)!;
const scaling: Record<string, unknown> = {};
for (const arm of ['structural', 'reference']) {
    for (const phase of ['pass.model', 'pass.msg', 'pass.view', 'echo.model', 'echo.view']) {
        const lo = get(`${arm}/${smallest}/program.${phase}`);
        const hi = get(`${arm}/${largest}/program.${phase}`);
        if (lo !== undefined && hi !== undefined)
            scaling[`${arm}/${phase}`] = {
                [`median${smallest}Ms`]: lo,
                [`median${largest}Ms`]: hi,
                ratio: hi / lo,
                perItemNs: ((hi - lo) / Math.max(1, largest - smallest)) * 1e6,
            };
    }
}
record({
    kind: 'scaling',
    note: 'median at the largest size over the smallest; per-item cost is (large - small) / items in ns',
    scaling,
});

// ---------------------------------------------------------------------------------------------
// Heap evidence (optional; informative, never asserted): repeated frames after dropping old host
// references, and what a held history of models retains. Bun.gc(true) is a synchronous full
// collection; `heapUsed` is JavaScriptCore's. Not an exact-GC-timing test.
// ---------------------------------------------------------------------------------------------

const heapSize = sizes.includes(1000) ? 1000 : largest;
const heapMb = () => process.memoryUsage().heapUsed / 1e6;
const settledHeapMb = () => {
    Bun.gc(true);
    Bun.gc(true);
    return heapMb();
};
function heapEvidence(arm: string): void {
    const encoded = reference.codec.encodeInput({
        items: todoItems(heapSize),
        nextId: String(heapSize + 1),
    });
    const program = arm === 'structural' ? structural.program : reference.module.createProgram({});
    const model0 =
        arm === 'structural'
            ? program.platformLoad(bytesToStructural(encoded.bytes)).model
            : program.platformLoad(program.values.copyFromUint8Array(encoded.bytes)).model;
    const toggle = (n: number) =>
        arm === 'structural' ? { tag: 'Toggle', items: [n] } : Msg.Toggle(n);
    const before = settledHeapMb();

    // 1. Repeated frames, dropping the previous model and view each time.
    let model = model0;
    const series: { frame: number; heapMb: number }[] = [{ frame: 0, heapMb: before }];
    const quarter = Math.max(1, Math.floor(heapFrames / 4));
    const started = performance.now();
    for (let i = 1; i <= heapFrames; i++) {
        const result = program.platformStep(model, toggle(1 + ((i * 7) % heapSize)));
        model = result.model;
        if (i % quarter === 0) series.push({ frame: i, heapMb: settledHeapMb() });
    }
    const elapsedMs = performance.now() - started;

    // 2. A held history: 50 successive steps kept alive, as models and views, models only, or views only.
    const retained = (keep: (result: any) => unknown) => {
        const base = settledHeapMb();
        const history: unknown[] = [];
        let held = model;
        for (let i = 0; i < 50; i++) {
            const result = program.platformStep(held, toggle(1 + ((i * 7) % heapSize)));
            held = result.model;
            history.push(keep(result));
        }
        const withHistory = settledHeapMb();
        history.length = 0;
        held = undefined;
        const after = settledHeapMb();
        return {
            baseMb: base,
            withHistoryMb: withHistory,
            kbPerStep: ((withHistory - base) * 1000) / 50,
            afterDropMb: after,
        };
    };
    const history50 = {
        modelsAndViews: retained((result) => [result.model, result.view]),
        modelsOnly: retained((result) => result.model),
        viewsOnly: retained((result) => result.view),
    };
    record({
        kind: 'heap',
        arm,
        size: heapSize,
        frames: heapFrames,
        msPerFrameIncludingGc: elapsedMs / heapFrames,
        settledHeapMbAfterLoad: before,
        series,
        history50,
    });
    const kb = (one: { kbPerStep: number }) => one.kbPerStep.toFixed(1);
    console.log(
        `heap ${arm.padEnd(10)} size ${heapSize}: ${series.map((s) => `${s.frame}:${s.heapMb.toFixed(1)}MB`).join(' ')}; 50 retained steps KB each: model+view ${kb(history50.modelsAndViews)}, model ${kb(history50.modelsOnly)}, view ${kb(history50.viewsOnly)}; after drop ${history50.modelsAndViews.afterDropMb.toFixed(1)} MB`,
    );
}
if (heapFrames > 0) {
    heapEvidence('structural');
    heapEvidence('reference');
}

// ---------------------------------------------------------------------------------------------
// Summary table.
// ---------------------------------------------------------------------------------------------

const arms = ['structural', 'reference', 'materialized'];
const row = (key: string) => {
    const out: Record<string, number | undefined> = {};
    for (const arm of arms)
        for (const size of sizes) out[`${arm}/${size}`] = medians.get(`${arm}/${size}/${key}`);
    return out;
};
const summaryKeys = [
    'program.step.view',
    'program.step.host',
    'program.step.reject',
    'program.pass.model',
    'program.echo.model',
    'program.pass.view',
    'program.echo.view',
    'traversal.select.leftmost',
    'traversal.helper.actions',
    'traversal.walk.actions',
    'traversal.helper.toVirtual',
    'traversal.helper.toVirtualText',
    'traversal.plain.toVirtual',
    'materialize.model.in',
    'materialize.msg.in',
    'materialize.model.out',
    'materialize.view.out',
    'persistence.save',
    'persistence.load',
    'frame.view.select',
    'frame.view.render',
    'frame.host.render',
    'frame.reject.render',
];
record({ kind: 'summary', medianMs: Object.fromEntries(summaryKeys.map((k) => [k, row(k)])) });
for (const key of summaryKeys) {
    const cells = arms.map((arm) =>
        sizes
            .map((size) => (medians.get(`${arm}/${size}/${key}`) ?? NaN).toFixed(5).padStart(10))
            .join(''),
    );
    console.log(
        `${key.padEnd(28)} ${cells.map((c, i) => `${arms[i]!.slice(0, 4)}:${c}`).join('  ')}`,
    );
}

if (outFile) {
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, lines.join('\n') + '\n');
    console.log(`wrote ${outFile}`);
}
if (existsSync(scratch)) rmSync(scratch, { recursive: true, force: true });
