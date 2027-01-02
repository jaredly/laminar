// Checked-types benchmark (docs/plans/shared-checked-types-plan.md, Phase 1): what a check spends on
// its elaborations after inference, and how many type objects they hold. Run with
// `bun run bench:checked-types`, optionally followed by the number of timed runs (default 7).
//
// Each app is checked in process for one adapter, with no item cache. Times are medians, after
// warm-up runs that are not counted:
//
//   whole check            `checkProject`: check, lower and bind the adapter
//   finish                 every `ElaborationBuilder.finish` of that check, summed
//   lowerTypedUnit         lowering every definition of the checked program again
//   canonicalElaboration   on every definition of it
//   freezeTree             a deep freeze of an unfrozen copy of the lowered units
//
// The `lowerTypedUnit` runs lower elaborations that were lowered before, so what only the first
// lowering of one pays for is in the whole check but not in that row.
//
// The counts are over the elaborations that `finish` returned. A type object is a
// `SemanticType`, counted by identity; two are the same distinct type if their JSON is equal.
// Sharing within a definition brings the first count down to the second. The positions of function
// types and nodes (`SemanticFlow`) are counted on their own.
import { join, resolve } from 'node:path';
import { canonicalElaboration } from '../src/frontend/canonical-elaboration.ts';
import { ElaborationBuilder, isElaboration, type Elaboration } from '../src/frontend/elaborated.ts';
import { checkProject, type CheckedPlatformProject } from '../src/platform-project.ts';
import { contractCheckTarget } from '../src/platform-target.ts';
import { lowerTypedUnit } from '../src/typed-ir/lower-typed.ts';
import { readFileSync } from 'node:fs';

if (process.env.LAMINAR_VERIFY_IR === '1') throw new Error('unset LAMINAR_VERIFY_IR to benchmark');

const runs = Number(process.argv[2] ?? 7);
if (!Number.isInteger(runs) || runs < 1) throw new Error('the number of runs must be at least 1');
const warmups = 3;

const platforms = resolve(import.meta.dirname, '..', 'examples', 'platforms');
const apps = [
    {
        name: 'asteroids',
        file: join(platforms, 'game-2d', 'apps', 'asteroids.lm'),
        target: 'wasm-direct-browser',
    },
    {
        name: 'tea-ui form',
        file: join(platforms, 'tea-ui', 'apps', 'form', 'main.lm'),
        target: 'ts',
    },
];

function median(times: number[]): number {
    const sorted = [...times].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** The median time of `run` on what `input` makes, which is not timed. */
function time<T>(input: () => T, run: (value: T) => void): number {
    const times: number[] = [];
    for (let i = 0; i < warmups + runs; i++) {
        const value = input();
        Bun.gc(true);
        const start = performance.now();
        run(value);
        if (i >= warmups) times.push(performance.now() - start);
    }
    return median(times);
}

type Check = {
    project: CheckedPlatformProject;
    ms: number;
    finishMs: number;
    elaborations: Elaboration[];
};

/** Check an app, timing each `finish` and keeping what it returns. */
function check({ file, target }: (typeof apps)[number]): Check {
    const text = readFileSync(file, 'utf8');
    const original = ElaborationBuilder.prototype.finish;
    const elaborations: Elaboration[] = [];
    let finishMs = 0;
    ElaborationBuilder.prototype.finish = function (...args) {
        const start = performance.now();
        const made = original.apply(this, args);
        finishMs += performance.now() - start;
        elaborations.push(made);
        return made;
    };
    try {
        Bun.gc(true);
        const start = performance.now();
        const project = checkProject({
            file,
            text,
            sourceId: file,
            target,
            resolveTarget: contractCheckTarget,
            typeErrors: 'strict',
        });
        return { project, ms: performance.now() - start, finishMs, elaborations };
    } finally {
        ElaborationBuilder.prototype.finish = original;
    }
}

/** What the compiler's own `freezeTree` does, written here since that one is not for general use. */
function deepFreeze(value: unknown): void {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        for (const child of Object.values(value)) deepFreeze(child);
        Object.freeze(value);
    }
}

const TYPE_TAGS = new Set(['variable', 'con', 'tuple', 'record', 'union', 'fn', 'needs']);
const POSITION_TAGS = new Set(['plain', 'flow']);

/** Each object of an elaboration with one of `tags` once, by identity. Its syntax is left out. */
function tagged(elaboration: Elaboration, tags: ReadonlySet<string>): object[] {
    const { source: _source, declaration: _declaration, ...checked } = elaboration;
    const seen = new Set<object>();
    const found: object[] = [];
    const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object' || seen.has(value)) return;
        seen.add(value);
        if ('tag' in value && tags.has(value.tag as string)) found.push(value);
        for (const child of Object.values(value)) visit(child);
    };
    visit(checked);
    return found;
}

function countTypes(elaborations: readonly Elaboration[]) {
    let objects = 0;
    let perDefinition = 0;
    let positions = 0;
    let positionsPerDefinition = 0;
    const program = new Set<string>();
    const withoutEffects = new Set<string>();
    for (const elaboration of elaborations) {
        const own = new Set<string>();
        for (const type of tagged(elaboration, TYPE_TAGS)) {
            objects++;
            const text = JSON.stringify(type);
            if (own.has(text)) continue;
            own.add(text);
            program.add(text);
            withoutEffects.add(
                JSON.stringify(type, (key, child: unknown) =>
                    key === 'effects' ? undefined : child,
                ),
            );
        }
        perDefinition += own.size;
        const flows = tagged(elaboration, POSITION_TAGS);
        positions += flows.length;
        positionsPerDefinition += new Set(flows.map((flow) => JSON.stringify(flow))).size;
    }
    return {
        objects,
        perDefinition,
        program: program.size,
        withoutEffects: withoutEffects.size,
        positions,
        positionsPerDefinition,
    };
}

function measure(app: (typeof apps)[number]): string[] {
    const checks: Check[] = [];
    for (let i = 0; i < warmups + runs; i++) {
        const made = check(app);
        // Only the last is used for more than its times.
        if (checks.length) checks.at(-1)!.elaborations = [];
        checks.push(made);
    }
    const timed = checks.slice(warmups);
    const { project, elaborations } = checks.at(-1)!;
    const { checked, program } = project;
    const lowerMs = time(
        () => checked,
        ({ elaborations, imports }) => {
            for (const e of elaborations) lowerTypedUnit(e, imports);
        },
    );
    const canonicalMs = time(
        // A copy, since a canonical elaboration is otherwise remembered and returned as it is.
        () => checked.elaborations.filter(isElaboration).map((e) => ({ ...e })),
        (copies) => copies.forEach((e) => canonicalElaboration(e)),
    );
    const freezeMs = time(() => structuredClone(program.units), deepFreeze);
    const counts = countTypes(elaborations);
    const ms = (value: number) =>
        `${value.toLocaleString('en-US', { maximumFractionDigits: 0 })} ms`;
    const count = (value: number) => value.toLocaleString('en-US');
    return [
        ms(median(timed.map((c) => c.ms))),
        ms(median(timed.map((c) => c.finishMs))),
        ms(lowerMs),
        ms(canonicalMs),
        ms(freezeMs),
        count(counts.objects),
        count(counts.perDefinition),
        count(counts.program),
        count(counts.withoutEffects),
        count(counts.positions),
        count(counts.positionsPerDefinition),
    ];
}

const rows = [
    'Whole check',
    '`ElaborationBuilder.finish`',
    '`lowerTypedUnit`, all definitions',
    '`canonicalElaboration`, all definitions',
    '`freezeTree` on an unfrozen copy of the final units',
    'Type objects in the elaborations',
    'Distinct types, counted per definition',
    'Distinct types, counted over the program',
    'The same, ignoring effects',
    'Position objects in the elaborations',
    'Distinct positions, counted per definition',
];

console.log(`bun ${Bun.version}, ${process.platform}; medians of ${runs} runs\n`);
const columns = apps.map(measure);
console.log(`| | ${apps.map(({ name }) => name).join(' | ')} |`);
console.log(`| --- |${apps.map(() => ' ---: |').join('')}`);
rows.forEach((row, i) => console.log(`| ${row} | ${columns.map((c) => c[i]).join(' | ')} |`));
