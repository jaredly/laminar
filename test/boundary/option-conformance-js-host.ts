// The JavaScript-family hosts of option-conformance.test.ts: `ts-node`, `ts-browser` and the direct
// Wasm profiles. One engine-neutral core (plain JavaScript, no Node or DOM API) holds the host
// operations and the transcript. Each profile wraps it: the TypeScript host and driver inline it
// (Int is a `number`), the direct driver calls `createProgram` (Int is a bigint), and the browser
// page imports the direct driver.
export const OPTION_CORE = String.raw`
const INVALID = 'invalid-value';

export function hostOperations({ ok, fail, big }) {
    const I = (n) => (big ? BigInt(n) : Number(n));
    const some = (v) => ({ tag: 'Some', items: [v] });
    const none = () => ({ tag: 'None' });
    const leaf = (n) => ({ tag: 'Leaf', items: [I(n)] });
    const branch = (kids) => ({ tag: 'Branch', items: [kids] });
    const clone = (v) =>
        typeof v === 'object' && v !== null
            ? Array.isArray(v)
                ? v.map(clone)
                : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]))
            : v;
    return {
        // None becomes Some("from-host"); Some(s) gains a "!".
        hostMaybe: (o) => ok(o.tag === 'None' ? some('from-host') : some(o.items[0] + '!')),
        hostNested: (o) => ok(clone(o)),
        // n + 1; every Some in kids gains one.
        hostRecord: (r) =>
            ok({
                name: clone(r.name),
                n: r.n + I(1),
                kids: r.kids.map((k) => (k.tag === 'None' ? none() : some(k.items[0] + I(1)))),
            }),
        hostShape: (s) => ok(clone(s)),
        hostTree: (t) => ok(clone(t)),
        hostChain: (c) => ok(clone(c)),
        // 0: Fine(None); 1: Bad(Some(sample)); 2: Broken(Some("boom")); 3: Broken(None);
        // 4: Bad(None); otherwise Fine(Some(n)).
        hostFailing: (n) => {
            const code = Number(n);
            if (code === 1)
                return fail({ tag: 'Bad', items: [some(branch([leaf(1), branch([leaf(2), branch([])]), leaf(1)]))] });
            if (code === 2) return fail({ tag: 'Broken', items: [some('boom')] });
            if (code === 3) return fail({ tag: 'Broken', items: [none()] });
            if (code === 4) return fail({ tag: 'Bad', items: [none()] });
            return ok(code === 0 ? none() : some(leaf(code)));
        },
    };
}

export function runTranscript({ call, big }) {
    const I = (n) => (big ? BigInt(n) : Number(n));
    const some = (v) => ({ tag: 'Some', items: [v] });
    const none = () => ({ tag: 'None' });
    const leaf = (n) => ({ tag: 'Leaf', items: [I(n)] });
    const branch = (kids) => ({ tag: 'Branch', items: [kids] });
    const showTree = (t) => (t.tag === 'Leaf' ? String(t.items[0]) : '[' + t.items[0].map(showTree).join(' ') + ']');
    const showStr = (o) => (o.tag === 'None' ? 'None' : 'Some(' + o.items[0] + ')');
    const showOptOpt = (o) => (o.tag === 'None' ? 'None' : 'Some(' + showStr(o.items[0]) + ')');
    const showOptInt = (o) => (o.tag === 'None' ? 'None' : 'Some(' + String(o.items[0]) + ')');
    const showOptTree = (o) => (o.tag === 'None' ? 'None' : 'Some(' + showTree(o.items[0]) + ')');
    const showChain = (c) => (c.tag === 'End' ? 'End' : 'Link(' + String(c.items[0]) + ', ' + showOptChain(c.items[1]) + ')');
    const showOptChain = (o) => (o.tag === 'None' ? 'None' : 'Some(' + showChain(o.items[0]) + ')');
    const showRec = (r) =>
        '{name: ' + showStr(r.name) + ', n: ' + String(r.n) + ', kids: [' + r.kids.map(showOptInt).join(', ') + ']}';
    const showShape = (s) =>
        s.tag === 'Plain' ? 'Plain(' + showStr(s.items[0]) + ')' : s.tag === 'Boxed' ? 'Boxed(' + showOptOpt(s.items[0]) + ')' : 'Empty';
    const showFailing = (f) =>
        f.tag === 'Fine'
            ? 'Fine(' + showOptTree(f.items[0]) + ')'
            : f.tag === 'Bad'
              ? 'Bad(' + showOptTree(f.items[0]) + ')'
              : 'Broke(' + showStr(f.items[0]) + ')';
    // "refused" for the generated runtime's invalid-value failure; anything else rethrows.
    const attempt = (run) => {
        try {
            return run();
        } catch (error) {
            if (error && (error.code ?? error.status) === INVALID) return 'refused';
            throw error;
        }
    };

    const lines = [];
    for (const value of [none(), some('hi'), some('')])
        lines.push('maybe ' + showStr(value) + ' -> ' + showStr(call('appMaybe', value)));

    for (const value of [none(), some(none()), some(some('inner'))])
        lines.push('nested ' + showOptOpt(value) + ' -> ' + showOptOpt(call('appNested', value)));
    lines.push(
        'nested Some(invalid inner tag) -> ' +
            attempt(() => showOptOpt(call('appNested', some({ tag: 'Bogus' })))),
    );
    lines.push('nested invalid outer tag -> ' + attempt(() => showOptOpt(call('appNested', { tag: 'Bogus' }))));

    for (const name of [some('x'), none()]) {
        const record = {
            name,
            n: I(name.tag === 'Some' ? 1 : 0),
            kids: name.tag === 'Some' ? [none(), some(I(2))] : [],
        };
        lines.push('record ' + showRec(record) + ' -> ' + showRec(call('appRecord', record)));
    }

    for (const value of [
        { tag: 'Plain', items: [some('p')] },
        { tag: 'Plain', items: [none()] },
        { tag: 'Boxed', items: [some(none())] },
        { tag: 'Boxed', items: [none()] },
        { tag: 'Empty' },
    ])
        lines.push('shape ' + showShape(value) + ' -> ' + showShape(call('appShape', value)));

    lines.push('tree None -> ' + showOptTree(call('appTree', none())));
    {
        const input = some(branch([leaf(1), branch([]), branch([leaf(2), branch([leaf(3)])]), leaf(4)]));
        const result = call('appTree', input);
        // The host's own storage is changed after the call: the result must not depend on it.
        input.items[0].items[0].length = 0;
        lines.push('tree Some([1 [] [2 [3]] 4]) -> ' + showOptTree(result));
        lines.push('tree host storage freed and producer released after the call: result intact');
    }
    lines.push('tree Some(7) -> ' + showOptTree(call('appTree', some(leaf(7)))));
    lines.push('tree Some([]) -> ' + showOptTree(call('appTree', some(branch([])))));
    {
        const cyclic = branch([]);
        cyclic.items[0].push(cyclic);
        lines.push('tree that lists itself -> ' + attempt(() => (call('appTree', some(cyclic)), 'ACCEPTED')));
    }

    lines.push('chain End -> ' + showChain(call('appChain', { tag: 'End' })));
    const three = {
        tag: 'Link',
        items: [I(1), some({ tag: 'Link', items: [I(2), some({ tag: 'Link', items: [I(3), none()] })] })],
    };
    lines.push('chain 3 links -> ' + showChain(call('appChain', three)));

    for (let n = 0; n <= 5; n++)
        lines.push('failing ' + n + ' -> ' + showFailing(call('appFailing', I(n))));
    return lines.join('\n') + '\n';
}
`;

/** The `ts-node` / `ts-browser` host module: the operations the generated program imports. */
export const OPTION_TS_HOST = `// @ts-nocheck
import { LaminarThrow } from './laminar_generated/program.js';
${OPTION_CORE}
const ops = hostOperations({
    ok: (value) => value,
    fail: (error) => {
        throw new LaminarThrow(error);
    },
    big: false,
});
export const hostMaybe = ops.hostMaybe;
export const hostNested = ops.hostNested;
export const hostRecord = ops.hostRecord;
export const hostShape = ops.hostShape;
export const hostTree = ops.hostTree;
export const hostChain = ops.hostChain;
export const hostFailing = ops.hostFailing;
`;

/** The `ts-node` / `ts-browser` driver: exports `transcript()`; prints it when run under Node. */
export const OPTION_TS_DRIVER = (node: boolean): string => `// @ts-nocheck
import * as program from './laminar_generated/program.js';
${OPTION_CORE}
export function transcript() {
    return runTranscript({ big: false, call: (symbol, value) => program[symbol](value) });
}
${node ? 'process.stdout.write(transcript());' : ''}
`;

/** The direct Wasm driver (Node, Bun and the Chromium page): Int is a bigint. */
export const OPTION_DIRECT_DRIVER = `${OPTION_CORE}
export function transcript(createProgram, source) {
    const ok = (value) => ({ status: 'ok', value });
    const fail = (error) => ({ status: 'declared-error', error });
    return runTranscript({
        big: true,
        call: (symbol, value) =>
            createProgram(source, hostOperations({ ok, fail, big: true }))[symbol](value),
    });
}
`;
