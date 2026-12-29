// Shared setup of the tea-ui measurement scripts (docs/plans/platform-retained-value-bindings.md,
// stages 0 and 6): where the structural-ABI baseline comes from and how a measurement copy of a
// tea-ui tree gets its extra entries.
//
// tea-ui moved to the reference interface (ABI 3) in stage 5. The structural ABI 1 version of the
// platform lives in git history; `extractTeaUi` pulls it out with `git archive` into a fresh temporary
// directory and updates the syntax, manifest, and host paths for the current compiler.
// `BASELINE_COMMIT` is the last commit before the migration (stage 4).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fromOpeningSpelling, respell } from './opening-spelling.ts';

/** The last commit whose tea-ui is on the structural ABI (ABI 1): stage 4, before the stage 5 migration. */
export const BASELINE_COMMIT = '1eee99e';

const repo = join(import.meta.dir, '..');

/** A fresh temporary directory (under `$TMPDIR`, which a job may point at its own scratch space). */
export const scratchDir = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix));

/**
 * `examples/platforms/tea-ui` of `commit`, extracted with `git archive` into a new directory. Returns
 * the directory that holds `examples/platforms/tea-ui` (so the platform is `<root>/examples/platforms/tea-ui`).
 */
export function extractTeaUi(commit: string, into: string): string {
    mkdirSync(into, { recursive: true });
    const archive = execFileSync('git', ['archive', commit, 'examples/platforms/tea-ui'], {
        cwd: repo,
        maxBuffer: 64 * 1024 * 1024,
    });
    execFileSync('tar', ['-x', '-C', into], { input: archive });
    const teaUi = join(into, 'examples/platforms/tea-ui');
    // Any commit on the structural ABI predates read-only lenses, when `~A` was writable.
    respell(teaUi, fromOpeningSpelling);
    for (const entry of ['ts-browser/index.ts', 'ts-node/driver.ts'])
        edit(join(teaUi, 'platform/host', entry), (text) =>
            text.replaceAll('../../laminar_generated/', './laminar_generated/'),
        );
    // That manifest is version 1. The symbols it states are the names that are now derived.
    edit(join(teaUi, 'platform/platform.json'), (text) => {
        const { id, modules, entries, link, adapters } = JSON.parse(text);
        const manifest = {
            schemaVersion: 2,
            id,
            modules,
            entries,
            linkImports: link.imports,
            adapters: Object.fromEntries(
                adapters.map(({ id, profile, operations, exports, ...adapter }: any) => [
                    profile,
                    adapter,
                ]),
            ),
        };
        return JSON.stringify(manifest, null, 4);
    });
    return teaUi;
}

/** The few entries added to a measurement copy (they reuse the unmodified `init`, `update` and `view`). */
export const EXTRA_ENTRIES = [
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

/**
 * Add the measurement entries to a copy of tea-ui's platform directory (`<tea-ui>/platform`): pass-through
 * (`Pass*` take a value and return 0), echo (`Echo*` return what they were given), a view built from a
 * model, and an update that returns only a status. Works on both the structural and the reference
 * versions of the platform because it touches only Laminar sources and the manifest's entry lists.
 */
export function addMeasurementEntries(platform: string): void {
    edit(join(platform, 'entry.lm'), (text) => {
        const needle = '\n// Foreign startup explicitly roots the wrappers';
        if (!text.includes(needle)) throw Error('entry.lm changed: update the measurement copy');
        return text.replace(
            needle,
            `
fn platformPassModel(model: Model): Int { 0 }

fn platformPassMsg(msg: Msg): Int { 0 }

fn platformEchoModel(model: Model): Model { model }

fn platformPassView(node: Node(Msg)): Int { 0 }

fn platformEchoView(node: Node(Msg)): Node(Msg) { node }

fn platformMakeView(model: Model): Node(Msg) { view(model) }

fn platformUpdateOnly(model: Model, msg: Msg): Int { Driver.status(update, model, msg) }
${needle}`,
        );
    });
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
        manifest.entries.push(...EXTRA_ENTRIES);
        return JSON.stringify(manifest, null, 4);
    });
}

export const sizesOf = (text: string): number[] => text.split(',').map(Number);

/** `[{id, title, done}]`: half done, the spike's workload. */
export const todoItems = (size: number) =>
    Array.from({ length: size }, (_, i) => ({
        id: String(i + 1),
        title: `task ${i + 1}`,
        done: i % 2 === 0,
    }));

/** min, median, p90, max of a list of samples. */
export const stats = (xs: number[]) => {
    const sorted = [...xs].sort((a, b) => a - b);
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
    return { min: sorted[0]!, median: at(0.5), p90: at(0.9), max: sorted.at(-1)! };
};
