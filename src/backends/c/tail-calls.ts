/**
 * How C spells a self tail call: see `backend/imperative/tail-calls.ts`.
 *
 * C has one rule of its own. A pass of the loop reuses the frame, so a call may not be given
 * anything that points into it, such as a lens on a local: the next pass would write over
 * what it points at. Such a call stays a call.
 */
import { isExpr } from '@/src/backend/imperative/code.ts';
import { flatten, loopTailCalls, type TailDialect } from '@/src/backend/imperative/tail-calls.ts';
import {
    expressions,
    isLocal,
    visit,
    type Statement,
} from '@/src/backend/imperative/statements.ts';

/**
 * The address of a local, or of part of one, however it is parenthesized, and so also of a
 * compound literal. `&pointer->member` and `&(*pointer).member` point elsewhere.
 */
const frameAddress = /(?<!&)&(?!&)[\s(]*[A-Za-z_]\w*(?:[\s)]*\.\w+)*(?![\w.])(?![\s)]*->)/;
/** String and character constants, whose text says nothing about the code. */
const constants = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;
/** An interpolation works on a builder in the frame, but what it makes is on the heap. */
const builder = /\bbuilder_\w+\(&\w+/g;
/** Types that cannot hold a pointer, so nothing computed into one can point anywhere. */
const scalar = /^(u?int\d+_t|double|_Bool|bool|size_t)$/;
const words = (text: string): string[] => text.match(/\b[A-Za-z_]\w*\b/g) ?? [];

/**
 * The locals that may hold a pointer into this frame: those given a frame address, or given
 * something from another that holds one. Callees keep no pointer they are lent: a call whose
 * result can keep a lens is given storage on the heap.
 */
function pointingLocals(body: Statement[]): (text: string) => boolean {
    const scalars = new Set<string>();
    const writes: { name: string; value: string }[] = [];
    visit(body, (s) => {
        if (isLocal(s)) {
            if (s.kind === 'local' && scalar.test(s.type)) scalars.add(s.name);
            if (s.value !== undefined) writes.push({ name: s.name, value: String(s.value) });
        } else if (isExpr(s)) {
            // A store into a local or one of its members, as lens backing is filled in.
            const store = /^(?:[\w ]+ \*?)?([A-Za-z_]\w*)(?:\.\w+)*\s*=(?!=)\s*(.*);$/s.exec(
                String(s),
            );
            if (store) writes.push({ name: store[1]!, value: store[2]! });
        }
    });
    const pointing = new Set<string>();
    const points = (text: string): boolean => {
        const code = text.replace(constants, '""').replace(builder, 'builder(');
        return frameAddress.test(code) || words(code).some((word) => pointing.has(word));
    };
    for (let grew = true; grew;) {
        grew = false;
        for (const { name, value } of writes)
            if (!pointing.has(name) && !scalars.has(name) && points(value)) {
                pointing.add(name);
                grew = true;
            }
    }
    return points;
}

export type CParameter = { name: string; type: string };

export function loopSelfTailCalls(
    fn: {
        name: string;
        parameters: readonly CParameter[];
        /** How this program spells the unit value. */
        unit: string;
    },
    body: Statement[],
): Statement[] {
    const flat = flatten(body);
    // Only the unused-parameter marker may mention the environment: a self call passes none.
    let environment = false;
    visit(flat, (s) => {
        const texts = isLocal(s) ? [String(s.value ?? '')] : isExpr(s) ? [String(s)] : [];
        environment ||= texts.some(
            (text) =>
                text !== '(void)environment;' && /(?<![.>])\benvironment\b(?!\s*[=.])/.test(text),
        );
    });
    if (environment) return body;
    const points = pointingLocals(flat);
    const taken = new Set<string>();
    visit(flat, (s) => {
        if (isLocal(s)) taken.add(s.name);
    });
    fn.parameters.forEach((p) => taken.add(p.name));
    const temporary = (base: string): string => {
        let name = `next_${base}`;
        while (taken.has(name)) name += '_';
        return name;
    };

    const reassign = (args: string[]): Statement[] | undefined => {
        const [first, ...given] = args;
        if (first !== 'NULL' || given.length !== fn.parameters.length) return undefined;
        if (given.some(points)) return undefined;
        const changed = fn.parameters.flatMap((p, i) =>
            given[i] === p.name ? [] : [{ ...p, value: given[i]! }],
        );
        if (changed.length < 2) return changed.map((p) => `${p.name} = ${p.value};`);
        // C has no parallel assignment, so every argument is held before any is stored. A
        // jump ends its block, so no block declares these twice.
        return [
            ...changed.map((p) => `${p.type} ${temporary(p.name)} = ${p.value};`),
            ...changed.map((p) => `${p.name} = ${temporary(p.name)};`),
        ];
    };
    // Lowering can leave behind the unit value of a branch that nothing reads.
    const read = new Set<string>();
    visit(flat, (s) => {
        const texts = isLocal(s) ? [String(s.value ?? '')] : expressions(s).map(String);
        for (const text of texts)
            if (!/^\(void\)\w+;$/.test(text)) words(text).forEach((word) => read.add(word));
    });
    const inert: TailDialect['inert'] = (s) =>
        isLocal(s) && s.kind === 'set' && String(s.value) === fn.unit && !read.has(s.name);
    const returned: TailDialect['returned'] = (statement) => {
        const spelled = /^return (.+);$/s.exec(statement)?.[1];
        if (spelled === undefined) return undefined;
        // A function that may throw returns its result inside an outcome.
        const value = /^\(\w+\)\{\.as\.ok = (.+)\}$/s.exec(spelled)?.[1] ?? spelled;
        if (value === fn.unit) return { unit: true };
        return /^[A-Za-z_]\w*$/.test(value) ? { variable: value } : undefined;
    };
    /** `Outcome raised = f(...);`, then a test that returns the same error. */
    const passedOn: TailDialect['passedOn'] = (before, value) => {
        const raised = /^(\w+)\.as\.ok$/.exec(value)?.[1];
        if (!raised) return undefined;
        const [call, failure] = before.slice(-2);
        if (call === undefined || !isExpr(call)) return undefined;
        const made = new RegExp(`^(\\w+) ${raised} = (.+);$`, 's').exec(String(call));
        if (!made) return undefined;
        if (!failure || isExpr(failure) || !('head' in failure)) return undefined;
        if (String(failure.head) !== `if (__builtin_expect(${raised}.failed, 0))`) return undefined;
        const exit = flatten(failure.body);
        const same = `return (${made[1]}){.failed = true, .as.error = ${raised}.as.error};`;
        if (exit.length !== 1 || String(exit[0]) !== same) return undefined;
        return { rest: before.slice(0, -2), call: made[2]! };
    };
    const loop = loopTailCalls(body, {
        name: fn.name,
        returned,
        statementCall: (statement) =>
            statement.endsWith(';') ? statement.slice(0, -1) : undefined,
        passedOn,
        reassign,
        inert,
        jump: 'continue;',
        loop: 'for (;;)',
    });
    if (!loop) return body;
    // A parameter may have been read only to pass it on, which a jump does by leaving it alone.
    const kept = new Set<string>();
    visit(loop.body, (s) => {
        const texts = isLocal(s) ? [String(s.value ?? '')] : expressions(s).map(String);
        for (const text of texts)
            words(text.replace(/^\w+ = /, '')).forEach((word) => kept.add(word));
    });
    const unread = fn.parameters.filter((p) => !kept.has(p.name));
    return [{ ...loop, body: [...unread.map((p) => `(void)${p.name};`), ...loop.body] }];
}
