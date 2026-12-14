// The direct Wasm host of recursive-conformance.test.ts: the transcript every profile must print,
// produced by driving the generated `wasm-direct` loader. It is engine-neutral JavaScript (no Node
// or DOM API), shipped as a string so the same source runs in Bun, in a Node child process (V8)
// and in a Chromium page (`test/platforms/wasm-direct-browser.test.ts`).
//
// An instance serves one entry under the default `single` policy, so every probe gets a fresh
// program from the precompiled module. `Int` is a bigint and a refused value is an
// `invalid-value` error.
export const DIRECT_DRIVER = String.raw`
export function transcript(createProgram, source, MAX) {
    const leaf = (n) => ({ tag: 'Leaf', items: [BigInt(n)] });
    const branch = (kids) => ({ tag: 'Branch', items: [kids] });
    const nested = (branches, bottom) => {
        let tree = bottom;
        for (let i = 0; i < branches; i++) tree = branch([tree]);
        return tree;
    };
    const inc = (t) =>
        t.tag === 'Leaf' ? leaf(t.items[0] + 1n) : branch(t.items[0].map(inc));
    const bang = (n) =>
        n.tag === 'Text'
            ? { tag: 'Text', items: [n.items[0] + '!'] }
            : n.tag === 'Column'
              ? { tag: 'Column', items: [n.items[0].map(bang)] }
              : { tag: 'Button', items: [n.items[0] + '!', n.items[1]] };

    const stats = { received: undefined, given: undefined };
    const operations = {
        hostTree: (tree) => {
            stats.received = tree;
            const given = inc(tree);
            stats.given = given;
            return { status: 'ok', value: given };
        },
        hostView: (node) => ({ status: 'ok', value: bang(node) }),
        hostFailing: (n) => {
            const code = Number(n);
            if (code === 1)
                return {
                    status: 'declared-error',
                    error: {
                        tag: 'Bad',
                        items: [branch([leaf(1), branch([leaf(2), branch([])]), leaf(1)])],
                    },
                };
            if (code === 2)
                return { status: 'declared-error', error: { tag: 'Broken', items: ['boom'] } };
            if (code === 3)
                return {
                    status: 'declared-error',
                    error: { tag: 'Bad', items: [nested(MAX, leaf(1))] },
                };
            if (code === 4)
                return {
                    status: 'declared-error',
                    error: { tag: 'Bad', items: [nested(MAX - 1, leaf(1))] },
                };
            return { status: 'ok', value: leaf(code) };
        },
    };
    const fresh = () => createProgram(source, operations);

    const showTree = (t) =>
        t.tag === 'Leaf' ? String(t.items[0]) : '[' + t.items[0].map(showTree).join(' ') + ']';
    const nestedBranches = (t) => {
        let n = 0;
        while (t.tag === 'Branch') {
            if (t.items[0].length !== 1) return [-1, 0];
            n++;
            t = t.items[0][0];
        }
        return [n, t.items[0]];
    };
    const chainOf = (links) => {
        let c = { tag: 'End' };
        for (let i = links; i >= 1; i--) c = { tag: 'Link', items: [BigInt(i), c] };
        return c;
    };
    const chainLinks = (c) => {
        let n = 0;
        while (c.tag === 'Link') {
            n++;
            const v = Number(c.items[0]);
            if (v !== n && v !== n - 1) return -1;
            c = c.items[1];
        }
        return c.tag === 'End' ? n : -1;
    };
    const showA = (a) => (a.tag === 'X' ? 'X(' + a.items[0] + ')' : 'Y(' + showB(a.items[0]) + ')');
    const showB = (b) => (b.tag === 'Z' ? 'Z' : 'W(' + showA(b.items[0]) + ')');
    const showMsg = (m) =>
        m.tag === 'Add'
            ? 'Add(' + m.items[0] + ')'
            : m.tag === 'Remove'
              ? 'Remove(' + m.items[0] + ')'
              : 'Done';
    const showNode = (n) =>
        n.tag === 'Text'
            ? 'Text(' + n.items[0] + ')'
            : n.tag === 'Column'
              ? 'Column(' + n.items[0].map(showNode).join(', ') + ')'
              : 'Button(' + n.items[0] + ', ' + showMsg(n.items[1]) + ')';
    const attempt = (call) => {
        try {
            return call();
        } catch (error) {
            if (error && error.status === 'invalid-value') return 'refused';
            throw error;
        }
    };
    const call = (symbol, value) => fresh()[symbol](value);

    const lines = [];
    const input = branch([leaf(1), branch([]), branch([leaf(2), branch([leaf(3)])]), leaf(4)]);
    const result = call('appTree', input);
    if (stats.received === input) throw new Error('the program saw the caller tree itself');
    if (result === stats.given) throw new Error('the result is the host tree itself');
    input.items[0].length = 0;
    stats.given.items[0].length = 0;
    lines.push('tree [1 [] [2 [3]] 4] -> ' + showTree(result));
    lines.push('tree host storage freed and producer released after the call: result intact');
    lines.push('tree leaf 7 -> ' + showTree(call('appTree', leaf(7))));
    lines.push('tree [] -> ' + showTree(call('appTree', branch([]))));
    const wide = call('appTree', branch(Array.from({ length: 20000 }, (_, i) => leaf(i))));
    lines.push(
        'tree 20000 leaves -> ' + wide.items[0].length + ' leaves, first ' + wide.items[0][0].items[0] +
            ', last ' + wide.items[0][19999].items[0],
    );

    for (const a of [
        { tag: 'X', items: [7n] },
        { tag: 'Y', items: [{ tag: 'Z' }] },
        { tag: 'Y', items: [{ tag: 'W', items: [{ tag: 'X', items: [8n] }] }] },
        { tag: 'Y', items: [{ tag: 'W', items: [{ tag: 'Y', items: [{ tag: 'W', items: [{ tag: 'X', items: [9n] }] }] }] }] },
    ])
        lines.push('mutual ' + showA(a) + ' -> ' + showA(call('appMutual', a)));
    for (const b of [{ tag: 'W', items: [{ tag: 'X', items: [5n] }] }, { tag: 'Z' }])
        lines.push('side ' + showB(b) + ' -> ' + showB(call('appSide', b)));
    for (const m of [{ tag: 'Add', items: ['milk'] }, { tag: 'Done' }, { tag: 'Remove', items: [7n] }])
        lines.push('msg ' + showMsg(m) + ' -> ' + showMsg(call('appMsg', m)));

    const root = {
        tag: 'Column',
        items: [[
            { tag: 'Text', items: ['title'] },
            { tag: 'Button', items: ['add', { tag: 'Add', items: ['milk'] }] },
            { tag: 'Column', items: [[{ tag: 'Button', items: ['remove', { tag: 'Remove', items: [7n] }] }]] },
            { tag: 'Column', items: [[]] },
        ]],
    };
    lines.push('view ' + showNode(root) + '\n  -> ' + showNode(call('appView', root)));

    for (const [name, symbol, links] of [
        ['chain', 'appChain', 0],
        ['chain', 'appChain', 5],
        ['chain', 'appChain', MAX - 1],
        ['chain', 'appChain', MAX],
        ['chain', 'appChain', 100000],
        ['grow', 'appGrow', MAX - 2],
        ['grow', 'appGrow', MAX - 1],
    ])
        lines.push(name + ' ' + links + ' links -> ' + attempt(() => chainLinks(call(symbol, chainOf(links))) + ' links'));

    for (const branches of [MAX - 1, MAX, 100000])
        lines.push(
            'tree ' + branches + ' nested branches -> ' +
                attempt(() => {
                    const [n, v] = nestedBranches(call('appTree', nested(branches, leaf(7))));
                    return n + ' nested branches, leaf ' + v;
                }),
        );

    const cyclicTree = branch([]);
    cyclicTree.items[0].push(cyclicTree);
    lines.push('tree that lists itself -> ' + attempt(() => (call('appTree', cyclicTree), 'ACCEPTED')));
    const cyclicChain = { tag: 'Link', items: [1n, undefined] };
    cyclicChain.items[1] = cyclicChain;
    lines.push('chain whose link is itself -> ' + attempt(() => (call('appChain', cyclicChain), 'ACCEPTED')));

    for (const n of [1, 2, 8, 4, 3])
        lines.push(
            'failing ' + n + ' -> ' +
                attempt(() => {
                    const value = call('appFailing', BigInt(n));
                    if (value.tag === 'Fine') return 'Fine(' + showTree(value.items[0]) + ')';
                    if (value.tag === 'Broke') return 'Broke(' + value.items[0] + ')';
                    const [depth] = nestedBranches(value.items[0]);
                    return depth >= 0 ? 'Bad(' + depth + ' nested branches)' : 'Bad(' + showTree(value.items[0]) + ')';
                }),
        );
    return lines.join('\n') + '\n';
}
`;
