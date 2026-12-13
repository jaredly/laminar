// Maintained baseline for the direct layout-matching rollout
// (docs/plans/direct-layout-matching-plan.md, stage 1; inventory and budget in
// docs/plans/direct-layout-matching-inventory.md).
//
//   bun bench/layout-matching.ts [--arms original,projected,current] [--samples 7] [--warmup 2]
//                                [--workload <substring>] [--phase reader,matcher,strict,report,color,format]
//                                [--scale 1] [--quick] [--json out.json] [--check] [--no-counters]
//                                [--original e414b2a] [--projected 5589c38]
//
// Arms (always run sequentially, never concurrently):
//   original   git revision e414b2a, tree path: readFile -> grammar.parse (eager list-tree reader)
//   projected  git revision 5589c38, source path: readSourceLayout -> grammar.parseSource (projection)
//   current    this working tree, loaded through the same source-path adapter. Today it still is the
//              projected design; it becomes the direct path as stages 2-5 land. If the entry points
//              are renamed, adapt `sourceArm` below, nothing else here needs to change.
// Archived arms come from `git archive` (parser-generator/archived-baseline.ts, shared with
// layout-migration-probe.ts). Archive extraction, imports, file reads, input generation and
// reader output used as matcher input are all outside the timed regions.
//
// Phases: reader (strict read), matcher (File rule on already-read input), strict (read + match),
// report (src/parse.ts parseSource), color (src/highlight.ts), format (web/format-source.ts).
// Each sample times a whole pass over a workload's inputs; arms are rotated per sample after warmup,
// a GC runs before every pass, and per-input times are kept so long tails are visible.
//
// Counters are collected in a separate untimed pass. Legacy arms are measured by temporarily
// wrapping ProjectionSession. A direct implementation reports through the documented protocol:
// when `globalThis.__laminarLayoutCounters` is an object, increment any of the numeric fields
//   boundaryScans, boundaryClassifications, cacheHits, cacheMisses, prefixAttempts,
//   sequenceSlices, groupingNodes, projectionFrames
// (parser-generator/layout-cursor.ts `LayoutSession` is the reporter since plan stage 2; it reports
// explicit zeros for groupingNodes/projectionFrames.)
// (absent fields print as "-"; production code must keep the check to one global lookup).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractBaseline, type ArchivedBaseline } from '../parser-generator/archived-baseline.ts';

type Phase = 'reader' | 'matcher' | 'strict' | 'report' | 'color' | 'format';
const allPhases: Phase[] = ['reader', 'matcher', 'strict', 'report', 'color', 'format'];
const counterNames = [
    'boundaryScans',
    'boundaryClassifications',
    'cacheHits',
    'cacheMisses',
    'prefixAttempts',
    'sequenceSlices',
    'groupingNodes',
    'projectionFrames',
    'projectionWork',
] as const;
type Counters = Partial<Record<(typeof counterNames)[number], number>>;

const root = resolve(import.meta.dir, '..');
const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string, fallback?: string) => {
    const at = argv.indexOf(`--${name}`);
    return at >= 0 ? argv[at + 1] : fallback;
};
const quick = flag('quick');
const samples = Number(option('samples', quick ? '3' : '7'));
const warmup = Number(option('warmup', quick ? '1' : '2'));
const scale = Number(option('scale', quick ? '0.2' : '1'));
const armIds = option('arms', 'original,projected,current')!.split(',');
const onlyPhases = option('phase')?.split(',') as Phase[] | undefined;
const onlyWorkload = option('workload');
const revisions = {
    original: option('original', 'e414b2a')!,
    projected: option('projected', '5589c38')!,
};
const log = (message: string) => process.stderr.write(message + '\n');

// ---------------------------------------------------------------------------------------------
// Arms
// ---------------------------------------------------------------------------------------------

type Micro = { read(text: string): unknown; match(input: unknown): unknown };
type Arm = {
    id: string;
    label: string;
    /** Strict reader: throws when the input is rejected. */
    read(source: string): unknown;
    /** `File` rule over already-read input. */
    match(input: unknown): any;
    parse(source: string): any;
    highlight(source: string): any;
    format(source: string): string;
    micro: Record<string, Micro>;
    /** Wrap the legacy projection surface for the duration of `run`; returns what it saw. */
    withCounters<T>(run: () => T): Promise<{ value: T; counters: Counters }>;
};

type Load = (path: string) => Promise<any>;
const microGrammars: Record<string, (g: any) => { rule: string }> = {
    // Greedy `many` followed by a literal: every prefix of the run is a candidate.
    'many-then-literal': (m) => {
        const g = new m.Grammar({});
        g.add('Top', [m.option(m.list(' ', m.many('ws', 'id'), m.lit('end')))]);
        return { g, rule: 'Top' } as any;
    },
    // Multi-rest of a callee with two alternatives: repeated prefix attempts per operand.
    'multi-rest-callee': (m) => {
        const g = new m.Grammar({});
        g.add('Pair', [
            m.option(m.list('', m.b('a', 'id'), m.lit('.'), m.b('b', 'id'))),
            m.option(m.b('a', 'id')),
        ]);
        g.add('Top', [m.option(m.list(' ', m.mrest('ps', 'Pair')))]);
        return { g, rule: 'Top' } as any;
    },
    // many-items over a fixed comma list.
    'many-items-fixed': (m) => {
        const g = new m.Grammar({});
        g.add('Top', [
            m.option(
                m.wrapper('(', m.list(',', m.manyItems('items', [m.b('p', 'id'), m.lit('!')]))),
            ),
        ]);
        return { g, rule: 'Top' } as any;
    },
    // Right recursion through `rest`: each level forwards the remaining suffix.
    'rest-recursion': (m) => {
        const g = new m.Grammar({});
        g.add('Atom', [m.option(m.b('a', 'id'))]);
        g.add('Expr', [
            m.option(m.list(' ', m.b('l', 'Atom'), m.lit('+'), m.rest('r', 'Expr'))),
            m.option(m.list(' ', m.b('l', 'Atom'), m.lit('-'), m.rest('r', 'Expr'))),
            m.option(m.b('a', 'Atom')),
        ]);
        return { g, rule: 'Expr' } as any;
    },
};

async function loadModules(load: Load) {
    const [lexer, grammarLexer, frontend, parse, highlight, format] = await Promise.all([
        load('parser-generator/lexer.ts'),
        load('parser-generator/grammar-lexer.ts'),
        load('src/frontend/laminar-parser.ts'),
        load('src/parse.ts'),
        load('src/highlight.ts'),
        load('web/format-source.ts'),
    ]);
    const layout = await load('parser-generator/layout.ts').catch(() => undefined);
    return { lexer, grammarLexer, grammar: frontend.grammar, parse, highlight, format, layout };
}

/**
 * Legacy surface counters. These wrap ProjectionSession methods, so they must never be active
 * while timing. A tree that no longer has ProjectionSession reports through the global protocol.
 */
function legacyCounters(layout: any) {
    const session = layout?.ProjectionSession?.prototype;
    return async function <T>(run: () => T) {
        const global = globalThis as any;
        global.__laminarLayoutCounters = {};
        const counters: Counters = {};
        const bump = (key: keyof Counters, by = 1) => (counters[key] = (counters[key] ?? 0) + by);
        const restore: (() => void)[] = [];
        if (session) {
            const frames = new WeakSet<object>();
            const wrap = (name: string, make: (original: Function) => Function) => {
                const original = session[name];
                if (typeof original !== 'function') return;
                session[name] = make(original);
                restore.push(() => (session[name] = original));
            };
            const groupKinds = new Set([' ', ':', '', '\n']);
            let interns = 0;
            wrap(
                'project',
                (original) =>
                    function (this: any, ...args: any[]) {
                        if (!this.__counted) {
                            this.__counted = true;
                            const work = this.work;
                            this.work = (depth: number) => {
                                bump('projectionWork');
                                return work?.(depth);
                            };
                        }
                        const before = interns;
                        const result = original.apply(this, args);
                        bump(interns === before ? 'cacheHits' : 'cacheMisses');
                        return result;
                    },
            );
            wrap(
                'intern',
                (original) =>
                    function (this: any, ...args: any[]) {
                        interns++;
                        const result = original.apply(this, args);
                        if (!frames.has(result)) {
                            frames.add(result);
                            bump('projectionFrames');
                            const node = result.node;
                            if (node?.type === 'list' && groupKinds.has(node.kind))
                                bump('groupingNodes');
                        }
                        return result;
                    },
            );
            wrap(
                'slice',
                (original) =>
                    function (this: any, ...args: any[]) {
                        bump('sequenceSlices');
                        return original.apply(this, args);
                    },
            );
            wrap(
                'listSlice',
                (original) =>
                    function (this: any, ...args: any[]) {
                        bump('sequenceSlices');
                        return original.apply(this, args);
                    },
            );
        }
        try {
            const value = run();
            for (const [key, amount] of Object.entries(global.__laminarLayoutCounters))
                if (typeof amount === 'number')
                    counters[key as keyof Counters] =
                        (counters[key as keyof Counters] ?? 0) + amount;
            return { value, counters };
        } finally {
            restore.reverse().forEach((undo) => undo());
            delete global.__laminarLayoutCounters;
        }
    };
}

async function treeArm(id: string, label: string, load: Load): Promise<Arm> {
    const m = await loadModules(load);
    const micro: Record<string, Micro> = {};
    for (const [name, make] of Object.entries(microGrammars)) {
        const { g, rule } = make(m.grammarLexer) as any;
        micro[name] = {
            read: (text) => m.lexer.readLine(text),
            match: (node) => g.parse(rule, node),
        };
    }
    const counting = legacyCounters(m.layout);
    return {
        id,
        label,
        read: (source) => m.lexer.readFile(source).node,
        match: (node) => m.grammar.parse('File', node),
        parse: (source) => m.parse.parseSource(source),
        highlight: (source) => m.highlight.highlightSource(source),
        format: (source) => m.format.formatSource(source),
        micro,
        withCounters: (run) => (counting as any)(run) as any,
    };
}

/** Source-sequence entry points (projected 5589c38 and, until it changes, the working tree). */
async function sourceArm(id: string, label: string, load: Load): Promise<Arm> {
    const m = await loadModules(load);
    const micro: Record<string, Micro> = {};
    for (const [name, make] of Object.entries(microGrammars)) {
        const { g, rule } = make(m.grammarLexer) as any;
        micro[name] = {
            read: (text) => m.lexer.readSourceLayout(text).root,
            match: (contents) => g.parseSource(rule, contents),
        };
    }
    const counting = legacyCounters(m.layout);
    return {
        id,
        label,
        read: (source) => m.lexer.readSourceLayout(source).root,
        match: (contents) => m.grammar.parseSource('File', contents),
        parse: (source) => m.parse.parseSource(source),
        highlight: (source) => m.highlight.highlightSource(source),
        format: (source) => m.format.formatSource(source),
        micro,
        withCounters: (run) => (counting as any)(run) as any,
    };
}

// ---------------------------------------------------------------------------------------------
// Workloads
// ---------------------------------------------------------------------------------------------

type Input = { name: string; source: string; micro?: string; phases?: Phase[] };
type Workload = { name: string; description: string; inputs: Input[]; phases: Phase[] };
const sized = (n: number) => Math.max(2, Math.round(n * scale));
const fn = (body: string, name = 'f') => `fn ${name}(x) { ${body} }\n`;
const ints = (n: number, separator: string) =>
    Array.from({ length: n }, (_, i) => String(i)).join(separator);

function generated(): { name: string; description: string; inputs: Input[]; phases: Phase[] }[] {
    const small = (n: number) =>
        Array.from({ length: n }, (_, i) =>
            i % 3 === 0
                ? `fn f${i}(x) { x + ${i} }\n`
                : i % 3 === 1
                  ? `fn g${i}(a, b) { if (a < b) { a } else { b + ${i} } }\n`
                  : `fn h${i}(x) { (x, [${i}, ${i + 1}], f${i - 2}(x)) }\n`,
        ).join('');
    const all: Phase[] = ['reader', 'matcher', 'strict', 'report', 'color', 'format'];
    const tolerant: Phase[] = ['report', 'color'];
    return [
        {
            name: 'many-small-items',
            description: 'many small top-level functions in one file',
            inputs: [
                { name: 'items-small', source: small(sized(150)) },
                { name: 'items-large', source: small(sized(1200)) },
            ],
            phases: all,
        },
        {
            name: 'large-sequences',
            description: 'long flat sequences: operators, statements, lists, match arms, paths',
            inputs: [
                { name: 'sum-terms', source: fn(ints(sized(1500), ' + ')) },
                {
                    name: 'calls-sum',
                    source: fn(Array.from({ length: sized(300) }, (_, i) => `g(${i})`).join(' + ')),
                },
                {
                    name: 'block-lets',
                    source: fn(
                        '\n' +
                            Array.from({ length: sized(120) }, (_, i) => `let a${i} = ${i}`).join(
                                '\n',
                            ) +
                            '\n 1\n',
                    ),
                },
                { name: 'list-literal', source: fn(`[${ints(sized(2000), ', ')}]`) },
                {
                    name: 'match-arms',
                    source: fn(
                        'match x { ' +
                            Array.from({ length: sized(200) }, (_, i) => `${i} -> ${i}`).join(
                                '; ',
                            ) +
                            ' }',
                    ),
                },
                { name: 'path-chain', source: fn('x' + '.p'.repeat(sized(100))) },
            ],
            phases: all,
        },
        {
            name: 'deep-nesting',
            description: 'deeply nested wrappers, calls, blocks and else-if chains',
            inputs: [
                { name: 'parens', source: fn('('.repeat(sized(80)) + '1' + ')'.repeat(sized(80))) },
                { name: 'calls', source: fn('g('.repeat(sized(80)) + '1' + ')'.repeat(sized(80))) },
                {
                    name: 'blocks',
                    source: fn('{ '.repeat(sized(50)) + '1' + ' }'.repeat(sized(50))),
                },
                {
                    name: 'else-if',
                    source: fn('if (x < 1) { 1 } else '.repeat(sized(30)) + '{ 2 }'),
                },
            ],
            phases: all,
        },
        {
            name: 'malformed',
            description:
                'reader-valid syntax errors (strict failure evidence) and recoverable damage',
            inputs: [
                {
                    name: 'bad-tail',
                    // Cubic in the projected design (about 0.3 s at 100 terms, 14 s at 400): keep it small.
                    source: fn(ints(sized(100), ' + ') + ' +'),
                    phases: ['matcher', 'strict', 'report', 'color'],
                },
                {
                    name: 'bad-items',
                    source: Array.from({ length: sized(150) }, (_, i) =>
                        i % 10 === 5 ? `let y${i} = ${i}\n` : `fn f${i}(x) { x + ${i} }\n`,
                    ).join(''),
                    phases: ['matcher', 'strict', 'report', 'color'],
                },
                {
                    name: 'unbalanced',
                    source: small(sized(150)) + 'fn broken(x) { (x + 1 }\n' + small(sized(20)),
                    phases: tolerant,
                },
                {
                    name: 'stray-closer',
                    source: small(sized(80)) + ')\n' + small(sized(80)),
                    phases: tolerant,
                },
            ],
            phases: all,
        },
        {
            name: 'repetition-ambiguity',
            description:
                'many/mrest/many-items/rest micro grammars over long runs, accepted and refused',
            inputs: [
                {
                    name: 'many-then-literal',
                    micro: 'many-then-literal',
                    source: ints(sized(1500), ' ').replace(/\d+/g, (d) => `w${d}`) + ' end',
                },
                {
                    name: 'many-then-literal-refused',
                    micro: 'many-then-literal',
                    source: ints(sized(1500), ' ').replace(/\d+/g, (d) => `w${d}`) + ' stop',
                },
                {
                    name: 'multi-rest-callee',
                    micro: 'multi-rest-callee',
                    source: Array.from({ length: sized(600) }, (_, i) => `a${i}.b${i}`).join(' '),
                },
                {
                    name: 'multi-rest-callee-refused',
                    micro: 'multi-rest-callee',
                    source:
                        Array.from({ length: sized(600) }, (_, i) => `a${i}.b${i}`).join(' ') +
                        ' x.y.z',
                },
                {
                    name: 'many-items-fixed',
                    micro: 'many-items-fixed',
                    source: `(${Array.from({ length: sized(800) }, (_, i) => `a${i}, !`).join(', ')})`,
                },
                {
                    name: 'rest-recursion',
                    micro: 'rest-recursion',
                    source:
                        Array.from({ length: sized(180) }, (_, i) => `a${i}`).join(' + ') + ' - z',
                },
            ],
            phases: ['reader', 'matcher', 'strict'],
        },
    ];
}

// ---------------------------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------------------------

let sink: unknown;
const settle = (value: unknown) => (sink = value);

type Operation = (input: Input) => () => unknown;
function operation(arm: Arm, phase: Phase): Operation {
    return (input) => {
        const micro = input.micro ? arm.micro[input.micro] : undefined;
        switch (phase) {
            case 'reader':
                return micro ? () => micro.read(input.source) : () => arm.read(input.source);
            case 'matcher': {
                // Reader output is prepared here, outside the timed closure.
                const read = micro ? micro.read(input.source) : arm.read(input.source);
                return micro ? () => micro.match(read) : () => arm.match(read);
            }
            case 'strict':
                return micro
                    ? () => micro.match(micro.read(input.source))
                    : () => arm.match(arm.read(input.source));
            case 'report':
                return () => arm.parse(input.source);
            case 'color':
                return () => arm.highlight(input.source);
            case 'format':
                return () => {
                    try {
                        return arm.format(input.source);
                    } catch {
                        return 'refused';
                    }
                };
        }
    };
}

const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};
const quantile = (values: number[], q: number) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
};
const dispersion = (values: number[]) => {
    const m = median(values);
    return m ? median(values.map((v) => Math.abs(v - m))) / m : 0;
};

type Stats = {
    medianMs: number;
    madPct: number;
    minMs: number;
    maxMs: number;
    /** Per-input medians across samples. */
    inputP95Ms: number;
    inputMaxMs: number;
    slowestInput: string;
    sampleMs: number[];
    /** Per-input medians across samples, in input order. */
    perInputMs: number[];
    inputNames: string[];
};

/** Hash of the observable outcome of a phase, for compatibility accounting (untimed). */
const semantic = (value: unknown) =>
    JSON.parse(
        JSON.stringify(value, (key, v) =>
            key === 'loc' ||
            key === 'end' ||
            key === 'separators' ||
            key === 'listPrecedence' ||
            (key === 'layouts' && Array.isArray(v) && v.length === 0)
                ? undefined
                : v,
        ),
    );
const digest = (value: unknown) => String(Bun.hash(JSON.stringify(value) ?? 'undefined'));
function signature(arm: Arm, phase: Phase, input: Input): string {
    try {
        const micro = input.micro ? arm.micro[input.micro] : undefined;
        switch (phase) {
            case 'reader':
                return micro ? (micro.read(input.source), 'ok') : (arm.read(input.source), 'ok');
            case 'matcher':
            case 'strict': {
                const result: any = micro
                    ? micro.match(micro.read(input.source))
                    : arm.match(arm.read(input.source));
                return result.type === 'success'
                    ? `success:${digest(semantic(result.value))}`
                    : 'failure';
            }
            case 'report': {
                const report = arm.parse(input.source);
                return digest({
                    diagnostics: report.diagnostics,
                    recoveries: report.recoveries,
                    complete: report.complete,
                    items: report.items.map((i: any) => [i.kind, i.span, i.diagnosticIds]),
                    values: semantic(report.items.map((i: any) => i.value)),
                });
            }
            case 'color':
                return digest(arm.highlight(input.source));
            case 'format':
                return digest(arm.format(input.source));
        }
    } catch (error) {
        return `throws:${(error as Error)?.constructor?.name}`;
    }
}

type Row = {
    workload: string;
    phase: Phase;
    inputs: number;
    bytes: number;
    arms: Record<string, Stats>;
    counters: Record<string, Counters>;
    compatibility: Record<string, { sameAsFirstArm: number; differs: number; examples: string[] }>;
};

async function main() {
    const baselines: ArchivedBaseline[] = [];
    const arms: Arm[] = [];
    try {
        for (const id of armIds) {
            if (id === 'original') {
                const b = extractBaseline(revisions.original);
                baselines.push(b);
                arms.push(await treeArm(id, `original ${revisions.original}`, b.load));
            } else if (id === 'projected') {
                const b = extractBaseline(revisions.projected);
                baselines.push(b);
                arms.push(await sourceArm(id, `projected ${revisions.projected}`, b.load));
            } else if (id === 'current') {
                const head = Bun.spawnSync(['git', 'rev-parse', '--short', 'HEAD'], { cwd: root })
                    .stdout.toString()
                    .trim();
                arms.push(
                    await sourceArm(
                        id,
                        `current ${head}+worktree`,
                        (p) => import(pathToFileURL(join(root, p)).href),
                    ),
                );
            } else throw new Error(`Unknown arm ${id}`);
        }
        log(`arms: ${arms.map((a) => a.label).join(', ')}`);

        // Corpus (read outside timing) and classification by every selected arm's strict reader.
        const paths = Bun.spawnSync(['git', 'ls-files', '-z', '--', '*.lm'], { cwd: root })
            .stdout.toString()
            .split('\0')
            .filter(Boolean)
            .filter((_, i) => !quick || i % 8 === 0);
        const accepted: Input[] = [];
        const rejected: Input[] = [];
        const refused: Input[] = [];
        const reference = arms.at(-1)!;
        for (const path of paths) {
            const source = readFileSync(join(root, path), 'utf8');
            const input: Input = {
                name: path,
                source,
                phases: path.startsWith('examples/')
                    ? undefined
                    : ['reader', 'matcher', 'strict', 'report', 'color'],
            };
            let readable = true;
            for (const arm of arms)
                try {
                    arm.read(source);
                } catch {
                    readable = false;
                }
            if (!readable) {
                rejected.push({ ...input, phases: ['report', 'color'] });
                continue;
            }
            let ok = false;
            try {
                ok = reference.match(reference.read(source)).type === 'success';
            } catch {}
            (ok ? accepted : refused).push(input);
        }
        const workloads: Workload[] = [
            {
                name: 'corpus-valid',
                description: `${accepted.length} repository .lm files that parse (format: examples/ only)`,
                inputs: accepted,
                phases: allPhases,
            },
            {
                name: 'corpus-invalid',
                description: `${refused.length} reader-accepted .lm files with syntax errors`,
                inputs: refused.map((i) => ({
                    ...i,
                    phases: ['matcher', 'strict', 'report', 'color'] as Phase[],
                })),
                phases: allPhases,
            },
            {
                name: 'corpus-recovery',
                description: `${rejected.length} .lm files the strict reader rejects (tolerant paths only)`,
                inputs: rejected,
                phases: ['report', 'color'] as Phase[],
            },
            ...generated(),
        ].filter((w) => w.inputs.length && (!onlyWorkload || w.name.includes(onlyWorkload)));

        const rows: Row[] = [];
        for (const workload of workloads) {
            for (const phase of allPhases) {
                if (!workload.phases.includes(phase) || (onlyPhases && !onlyPhases.includes(phase)))
                    continue;
                const inputs = workload.inputs.filter((i) => !i.phases || i.phases.includes(phase));
                if (!inputs.length) continue;
                const label = `${workload.name}/${phase} (${inputs.length} inputs)`;
                log(label);
                const prepared = new Map(
                    arms.map(
                        (arm) => [arm.id, inputs.map((i) => operation(arm, phase)(i))] as const,
                    ),
                );
                const times = new Map(arms.map((arm) => [arm.id, [] as number[][]] as const));
                const pass = (arm: Arm) => {
                    const operations = prepared.get(arm.id)!;
                    const each: number[] = [];
                    (globalThis as any).gc?.();
                    Bun.gc(true);
                    for (const run of operations) {
                        const start = performance.now();
                        settle(run());
                        each.push(performance.now() - start);
                    }
                    return each;
                };
                for (let w = 0; w < warmup; w++) for (const arm of arms) pass(arm);
                for (let s = 0; s < samples; s++)
                    for (let k = 0; k < arms.length; k++) {
                        const arm = arms[(s + k) % arms.length]!;
                        times.get(arm.id)!.push(pass(arm));
                    }
                const stats: Record<string, Stats> = {};
                for (const arm of arms) {
                    const runs = times.get(arm.id)!;
                    const totals = runs.map((each) => each.reduce((a, b) => a + b, 0));
                    const perInput = inputs.map((_, i) => median(runs.map((each) => each[i]!)));
                    const slowest = perInput.indexOf(Math.max(...perInput));
                    stats[arm.id] = {
                        medianMs: median(totals),
                        madPct: dispersion(totals) * 100,
                        minMs: Math.min(...totals),
                        maxMs: Math.max(...totals),
                        inputP95Ms: quantile(perInput, 0.95),
                        inputMaxMs: perInput[slowest]!,
                        slowestInput: inputs[slowest]!.name,
                        sampleMs: totals,
                        perInputMs: perInput,
                        inputNames: inputs.map((i) => i.name),
                    };
                }
                // Untimed: compatibility signatures and counters.
                const signatures = arms.map((arm) => inputs.map((i) => signature(arm, phase, i)));
                const compatibility: Row['compatibility'] = {};
                arms.forEach((arm, a) => {
                    const entry = { sameAsFirstArm: 0, differs: 0, examples: [] as string[] };
                    inputs.forEach((input, i) => {
                        if (signatures[a]![i] === signatures[0]![i]) entry.sameAsFirstArm++;
                        else {
                            entry.differs++;
                            if (entry.examples.length < 3) entry.examples.push(input.name);
                        }
                    });
                    compatibility[arm.id] = entry;
                });
                const counters: Row['counters'] = {};
                if (!flag('no-counters') && !['reader'].includes(phase))
                    for (const arm of arms) {
                        const operations = inputs.map((i) => operation(arm, phase)(i));
                        const { counters: seen } = await arm.withCounters(() =>
                            operations.forEach((run) => settle(run())),
                        );
                        counters[arm.id] = seen;
                    }
                rows.push({
                    workload: workload.name,
                    phase,
                    inputs: inputs.length,
                    bytes: inputs.reduce((n, i) => n + i.source.length, 0),
                    arms: stats,
                    counters,
                    compatibility,
                });
            }
        }
        report(rows, arms, workloads);
        const violations = check(rows, arms);
        const path = option('json');
        if (path)
            await Bun.write(
                path,
                JSON.stringify(
                    {
                        samples,
                        warmup,
                        scale,
                        quick,
                        arms: arms.map((a) => a.label),
                        rows,
                        violations,
                    },
                    null,
                    2,
                ),
            );
        if (flag('check') && violations.some((v) => v.severity === 'fail')) process.exitCode = 1;
    } finally {
        baselines.forEach((b) => b.dispose());
    }
}

// ---------------------------------------------------------------------------------------------
// Budget (see docs/plans/direct-layout-matching-inventory.md, "Rollout budget")
// ---------------------------------------------------------------------------------------------

/**
 * Ratios of medians measured in the same run, so machine speed cancels. `current` is the direct
 * path once stage 5 lands; before that these checks show how far the tree still is from it. The
 * rationale and the recorded baseline are in docs/plans/direct-layout-matching-inventory.md.
 */
export const budget = {
    /** current / original, whole-workload median. "Typical" is real source; "stress" is synthetic. */
    versusOriginal: {
        typical: {
            reader: 1.5,
            matcher: 1.25,
            strict: 1.25,
            report: 1.25,
            color: 1.25,
            format: 1.25,
        },
        stress: { reader: 1.5, matcher: 2.0, strict: 2.0, report: 2.0, color: 2.0, format: 2.0 },
    },
    /** current / projected: the direct path must not be slower than the design it replaces. */
    versusProjected: 1.05,
    /** Worst per-input current/original ratio, over inputs the original needs at least tailFloorMs for. */
    tailVersusOriginal: 2.0,
    tailFloorMs: 0.25,
    /** Run-to-run dispersion (MAD of whole-pass totals, either arm) above which a result is inconclusive. */
    maxMadPct: 15,
    /** Counters that must be reported, and exactly zero, by the direct path in every counted phase. */
    zero: ['groupingNodes', 'projectionFrames'] as const,
    /**
     * Deterministic ceilings on the direct matcher's repeated-prefix attempts per workload (the
     * counter is exact, so it is checked even in noisy runs). First measured at stage 3: 1,201 on
     * `repetition-ambiguity` at scale 1 for every counted phase; the ceiling leaves about 1.7x
     * headroom. It applies only at scale 1: smaller runs use shorter inputs.
     */
    prefixAttempts: { 'repetition-ambiguity': 2000 } as Record<string, number>,
    minSamples: 7,
};
const workloadClass = (name: string) =>
    name.startsWith('corpus-') || name === 'many-small-items' ? 'typical' : 'stress';

type Violation = { severity: 'fail' | 'info'; where: string; message: string };
function check(rows: Row[], arms: Arm[]): Violation[] {
    const out: Violation[] = [];
    if (!arms.some((a) => a.id === 'current')) return out;
    for (const row of rows) {
        const where = `${row.workload}/${row.phase}`;
        const cur = row.arms.current!;
        const original = row.arms.original;
        const noise = Math.max(cur.madPct, original?.madPct ?? 0);
        const conclusive = samples >= budget.minSamples && noise <= budget.maxMadPct;
        const add = (message: string, always = false) =>
            out.push({
                severity: conclusive || always ? 'fail' : 'info',
                where,
                message:
                    conclusive || always
                        ? message
                        : `${message} (inconclusive: ${samples < budget.minSamples ? 'few samples' : 'noisy'})`,
            });
        if (original) {
            const ratio = cur.medianMs / original.medianMs;
            const limit = budget.versusOriginal[workloadClass(row.workload)][row.phase];
            if (ratio > limit) add(`current/original ${ratio.toFixed(2)}x exceeds ${limit}x`);
            let worst = { ratio: 0, name: '' };
            cur.perInputMs.forEach((ms, i) => {
                const base = original.perInputMs[i]!;
                if (base >= budget.tailFloorMs && ms / base > worst.ratio)
                    worst = { ratio: ms / base, name: cur.inputNames[i]! };
            });
            if (worst.ratio > budget.tailVersusOriginal)
                add(
                    `worst input current/original ${worst.ratio.toFixed(2)}x exceeds ${budget.tailVersusOriginal}x (${worst.name})`,
                );
        }
        const projected = row.arms.projected;
        if (projected && cur.medianMs / projected.medianMs > budget.versusProjected)
            add(
                `current/projected ${(cur.medianMs / projected.medianMs).toFixed(2)}x exceeds ${budget.versusProjected}x`,
            );
        const ceiling = budget.prefixAttempts[row.workload];
        const attempts = row.counters.current?.prefixAttempts;
        if (ceiling !== undefined && scale >= 1 && attempts !== undefined && attempts > ceiling)
            add(`prefixAttempts=${attempts} exceeds the ceiling ${ceiling}`, true);
        if (row.counters.current)
            for (const name of budget.zero) {
                const value = row.counters.current[name];
                if (value === undefined)
                    add(`${name} not reported; the direct path must report 0`, true);
                else if (value > 0) add(`${name}=${value}, expected 0`, true);
            }
    }
    return out;
}

// ---------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------

function report(rows: Row[], arms: Arm[], workloads: Workload[]) {
    const out: string[] = [];
    out.push(`# layout matching benchmark`);
    out.push(
        `samples=${samples} warmup=${warmup} scale=${scale} bun=${Bun.version} arms: ${arms
            .map((a) => a.label)
            .join('; ')}`,
    );
    out.push('');
    for (const w of workloads) out.push(`- ${w.name}: ${w.description}`);
    out.push('');
    out.push('## Timings (median ms over whole-workload passes; +-MAD%; slowest single input)');
    const head = [
        'workload/phase',
        'inputs',
        ...arms.map((a) => a.id),
        ...(arms.length > 1 ? arms.slice(1).map((a) => `${a.id}/${arms[0]!.id}`) : []),
    ];
    out.push(`| ${head.join(' | ')} |`);
    out.push(`|${head.map(() => ' --- ').join('|')}|`);
    for (const row of rows) {
        const cells = arms.map((a) => {
            const s = row.arms[a.id]!;
            return `${s.medianMs.toFixed(2)} (+-${s.madPct.toFixed(0)}%, max ${s.inputMaxMs.toFixed(2)})`;
        });
        const first = row.arms[arms[0]!.id]!;
        const ratios = arms
            .slice(1)
            .map((a) => (row.arms[a.id]!.medianMs / first.medianMs).toFixed(2) + 'x');
        out.push(
            `| ${row.workload}/${row.phase} | ${row.inputs} | ${[...cells, ...ratios].join(' | ')} |`,
        );
    }
    out.push('');
    out.push('## Counters (untimed pass; "-" = not reported by that arm)');
    out.push(`| workload/phase | arm | ${counterNames.join(' | ')} |`);
    out.push(`|${[' --- ', ' --- ', ...counterNames.map(() => ' ---')].join('|')}|`);
    for (const row of rows)
        for (const arm of arms) {
            const c = row.counters[arm.id];
            if (!c || !Object.keys(c).length) continue;
            out.push(
                `| ${row.workload}/${row.phase} | ${arm.id} | ${counterNames.map((n) => c[n] ?? '-').join(' | ')} |`,
            );
        }
    out.push('');
    out.push(
        '## Outcome agreement with the first arm (same acceptance/AST/diagnostics/colors/format)',
    );
    out.push(
        `| workload/phase | ${arms
            .slice(1)
            .map((a) => a.id)
            .join(' | ')} |`,
    );
    out.push(
        `|${arms
            .slice(1)
            .map(() => ' --- ')
            .join('|')}| --- |`,
    );
    for (const row of rows) {
        const cells = arms.slice(1).map((a) => {
            const c = row.compatibility[a.id]!;
            return c.differs
                ? `${c.differs}/${row.inputs} differ (${c.examples.join(', ')})`
                : 'same';
        });
        out.push(`| ${row.workload}/${row.phase} | ${cells.join(' | ')} |`);
    }
    console.log(out.join('\n'));
    const violations = check(rows, arms);
    const failing = violations.filter((v) => v.severity === 'fail').length;
    console.log(
        `\n## Budget: ${failing} failing, ${violations.length - failing} inconclusive (details with --check)`,
    );
    if (flag('check'))
        for (const v of violations) console.log(`- ${v.severity}: ${v.where}: ${v.message}`);
}

await main();
