import { analyzeCheckedErrors } from './errors.ts';
import { useIndex } from './native.ts';
import { analyzeViews } from './focus.ts';
import { analyzeStorage } from './permissions.ts';
import { analyzeBlock } from './provenance.ts';
import { freezeFresh } from './walk.ts';
import { nestedBlocks, type IRBlock, type TypedProgram } from '../typed-ir/typed-ir.ts';
import type { InstructionFacts, OptimizedProgram, ProgramIndex } from './optimized-ir.ts';

const known = new WeakMap<TypedProgram, ProgramIndex>();
/** The bodies the optimizer made, which nobody may change. */
const settled = new WeakSet<TypedProgram>();

/** Say that `body` will not change from now on, so that its facts are kept. */
export function settleBody(body: TypedProgram): void {
    settled.add(body);
}

/**
 * What the whole program says about its instructions and blocks. Each fact is computed when it is
 * first read, since most backends read few of them or none, and is then kept with the program.
 *
 * Facts are a function of the body and are not part of the program, so they cannot disagree with
 * it. Only a body that `optimizeTypedProgram` made is known not to change. Any other can: its facts
 * are computed again for each call.
 */
export function factsOf({ body }: Pick<OptimizedProgram, 'body'>): ProgramIndex {
    if (!settled.has(body)) return indexProgram(body);
    let facts = known.get(body);
    if (!facts) known.set(body, (facts = indexProgram(body)));
    return facts;
}

function indexProgram(body: TypedProgram): ProgramIndex {
    // A body that may still change must stay mutable: facts point into it.
    const keep = <T>(fact: T): T => (settled.has(body) ? freezeFresh(fact) : fact);
    const once = <T>(compute: () => T): (() => T) => {
        let made: { fact: T } | undefined;
        return () => (made ??= { fact: keep(compute()) }).fact;
    };
    const roots = () => body.units.flatMap((u) => [u.entry, ...u.functions.map((f) => f.body)]);
    const provenance = once(() => {
        const instructions: InstructionFacts[] = [];
        for (const unit of body.units) {
            analyzeBlock(unit.entry, (f) => instructions.push(f));
            for (const fn of unit.functions)
                analyzeBlock(
                    fn.body,
                    (f) => instructions.push(f),
                    new Set([
                        ...fn.parameters.flatMap((p) => (p.lensPlace ? [p.lensPlace] : [])),
                        ...fn.captures.filter((c) => c.lens).map((c) => c.place),
                    ]),
                );
        }
        return instructions;
    });
    // Its table by instruction is a Map, which freezing does not protect; it stays in here.
    let analyzed: ReturnType<typeof analyzeViews> | undefined;
    const views = () => (analyzed ??= analyzeViews(body));
    const instructions = once(() =>
        provenance().map((f) => ({ ...f, ...views().instructions.get(f.instruction) })),
    );
    const checked = once(() => analyzeCheckedErrors(body, instructions()));
    const storage = once(() => analyzeStorage(body, provenance()));
    const completions = once(() => views().summaries);
    const blocks = once(() => {
        const found: IRBlock[] = [];
        // Include empty blocks as well as blocks with instructions.
        const visit = (block: IRBlock) => {
            found.push(block);
            for (const instruction of block.instructions) nestedBlocks(instruction).forEach(visit);
        };
        roots().forEach(visit);
        return found;
    });
    const uses = once(() =>
        roots().map((root) => {
            const { computational, cleanup } = useIndex(root);
            return {
                root,
                values: [...new Set([...computational.keys(), ...cleanup.keys()])]
                    .sort()
                    .map((value) => ({
                        value,
                        computational: computational.get(value) ?? 0,
                        cleanup: cleanup.get(value) ?? 0,
                    })),
            };
        }),
    );
    return Object.freeze({
        get instructions() {
            return instructions();
        },
        get checked() {
            return checked();
        },
        get storage() {
            return storage();
        },
        get completions() {
            return completions();
        },
        get blocks() {
            return blocks();
        },
        get uses() {
            return uses();
        },
    });
}
