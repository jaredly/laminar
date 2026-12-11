// The TypeScript host of recursive-conformance.test.ts (ts-node and ts-browser). It builds the one
// transcript the other profiles print.
import { LM_WIRE_MAX_DEPTH } from '../../src/backend/boundary-wire.ts';

export const TS_HOST = String.raw`
import { LaminarThrow } from '../../laminar_generated/program.js';

type Tree = { readonly tag: 'Leaf'; readonly items: readonly [number] } | { readonly tag: 'Branch'; readonly items: readonly [readonly Tree[]] };
type Loose = { tag: string; items?: any[] };
const MAX = ${LM_WIRE_MAX_DEPTH};

export const stats = { received: undefined as unknown, given: undefined as unknown };

const leaf = (n: number): Loose => ({ tag: 'Leaf', items: [n] });
const branch = (kids: Loose[]): Loose => ({ tag: 'Branch', items: [kids] });
export const nested = (branches: number, bottom: Loose): Loose => {
    let t = bottom;
    for (let i = 0; i < branches; i++) t = branch([t]);
    return t;
};

const inc = (t: Loose): Loose => (t.tag === 'Leaf' ? leaf(t.items![0] + 1) : branch(t.items![0].map(inc)));

export function hostTree(a0: Tree): Tree {
    stats.received = a0;
    const given = inc(a0 as unknown as Loose) as unknown as Tree;
    stats.given = given;
    return given;
}

// Text and button labels gain a "!".
const bang = (n: Loose): Loose =>
    n.tag === 'Text'
        ? { tag: 'Text', items: [n.items![0] + '!'] }
        : n.tag === 'Column'
          ? { tag: 'Column', items: [n.items![0].map(bang)] }
          : { tag: 'Button', items: [n.items![0] + '!', n.items![1]] };
export function hostView(a0: unknown): any {
    return bang(a0 as Loose);
}

// 1: Bad([1 [2 []] 1]); 2: Broken("boom"); 3: Bad over the cap; 4: Bad at the cap; else Leaf(n).
export function hostFailing(a0: number): any {
    if (a0 === 1) throw new LaminarThrow({ tag: 'Bad', items: [branch([leaf(1), branch([leaf(2), branch([])]), leaf(a0)])] });
    if (a0 === 2) throw new LaminarThrow({ tag: 'Broken', items: ['boom'] });
    if (a0 === 3) throw new LaminarThrow({ tag: 'Bad', items: [nested(MAX, leaf(1))] });
    if (a0 === 4) throw new LaminarThrow({ tag: 'Bad', items: [nested(MAX - 1, leaf(1))] });
    return leaf(a0);
}
`;

export const TS_DRIVER = (node: boolean): string => String.raw`
import * as program from '../../laminar_generated/program.js';
import { nested, stats } from './host.js';

declare const process: { stdout: { write(text: string): void } };

type Loose = { tag: string; items?: any[] };
const MAX = ${LM_WIRE_MAX_DEPTH};
const leaf = (n: number): Loose => ({ tag: 'Leaf', items: [n] });
const branch = (kids: Loose[]): Loose => ({ tag: 'Branch', items: [kids] });

const showTree = (t: Loose): string =>
    t.tag === 'Leaf' ? String(t.items![0]) : '[' + t.items![0].map(showTree).join(' ') + ']';
const nestedBranches = (t: Loose): [number, number] => {
    let n = 0;
    while (t.tag === 'Branch') {
        if (t.items![0].length !== 1) return [-1, 0];
        n++;
        t = t.items![0][0];
    }
    return [n, t.items![0]];
};
const chainOf = (links: number): Loose => {
    let c: Loose = { tag: 'End' };
    for (let i = links; i >= 1; i--) c = { tag: 'Link', items: [i, c] };
    return c;
};
const chainLinks = (c: Loose): number => {
    let n = 0;
    while (c.tag === 'Link') {
        n++;
        const v = c.items![0];
        if (v !== n && v !== n - 1) return -1;
        c = c.items![1];
    }
    return c.tag === 'End' ? n : -1;
};
const showA = (a: Loose): string => (a.tag === 'X' ? 'X(' + a.items![0] + ')' : 'Y(' + showB(a.items![0]) + ')');
const showB = (b: Loose): string => (b.tag === 'Z' ? 'Z' : 'W(' + showA(b.items![0]) + ')');
const showMsg = (m: Loose): string =>
    m.tag === 'Add' ? 'Add(' + m.items![0] + ')' : m.tag === 'Remove' ? 'Remove(' + m.items![0] + ')' : 'Done';
const showNode = (n: Loose): string =>
    n.tag === 'Text'
        ? 'Text(' + n.items![0] + ')'
        : n.tag === 'Column'
          ? 'Column(' + n.items![0].map(showNode).join(', ') + ')'
          : 'Button(' + n.items![0] + ', ' + showMsg(n.items![1]) + ')';

/** "refused" for the generated runtime's invalid-value failure; anything else rethrows. */
const attempt = (call: () => string): string => {
    try {
        return call();
    } catch (error) {
        if ((error as { code?: string }).code === 'invalid-value') return 'refused';
        throw error;
    }
};

export function transcript(): string {
    const lines: string[] = [];
    const call = (fn: (value: any) => any, value: unknown) => fn(value as never) as Loose;

    // The input and the host's own tree are only copied: mutating either leaves the result alone.
    const input = branch([leaf(1), branch([]), branch([leaf(2), branch([leaf(3)])]), leaf(4)]);
    const result = call(program.appTree as never, input);
    if (stats.received === input) throw new Error('the program saw the caller tree itself');
    if (result === stats.given) throw new Error('the result is the host tree itself');
    input.items![0].length = 0;
    (stats.given as Loose).items![0].length = 0;
    lines.push('tree [1 [] [2 [3]] 4] -> ' + showTree(result));
    lines.push('tree host storage freed and producer released after the call: result intact');
    lines.push('tree leaf 7 -> ' + showTree(call(program.appTree as never, leaf(7))));
    lines.push('tree [] -> ' + showTree(call(program.appTree as never, branch([]))));
    const wide = call(program.appTree as never, branch(Array.from({ length: 20000 }, (_, i) => leaf(i))));
    lines.push(
        'tree 20000 leaves -> ' + wide.items![0].length + ' leaves, first ' + wide.items![0][0].items[0] +
            ', last ' + wide.items![0][19999].items[0],
    );

    for (const a of [
        { tag: 'X', items: [7] },
        { tag: 'Y', items: [{ tag: 'Z' }] },
        { tag: 'Y', items: [{ tag: 'W', items: [{ tag: 'X', items: [8] }] }] },
        { tag: 'Y', items: [{ tag: 'W', items: [{ tag: 'Y', items: [{ tag: 'W', items: [{ tag: 'X', items: [9] }] }] }] }] },
    ])
        lines.push('mutual ' + showA(a) + ' -> ' + showA(call(program.appMutual as never, a)));
    for (const b of [{ tag: 'W', items: [{ tag: 'X', items: [5] }] }, { tag: 'Z' }])
        lines.push('side ' + showB(b) + ' -> ' + showB(call(program.appSide as never, b)));
    for (const m of [{ tag: 'Add', items: ['milk'] }, { tag: 'Done' }, { tag: 'Remove', items: [7] }])
        lines.push('msg ' + showMsg(m) + ' -> ' + showMsg(call(program.appMsg as never, m)));

    const root: Loose = {
        tag: 'Column',
        items: [[
            { tag: 'Text', items: ['title'] },
            { tag: 'Button', items: ['add', { tag: 'Add', items: ['milk'] }] },
            { tag: 'Column', items: [[{ tag: 'Button', items: ['remove', { tag: 'Remove', items: [7] }] }]] },
            { tag: 'Column', items: [[]] },
        ]],
    };
    lines.push('view ' + showNode(root) + '\n  -> ' + showNode(call(program.appView as never, root)));

    for (const [name, fn, links] of [
        ['chain', program.appChain, 0],
        ['chain', program.appChain, 5],
        ['chain', program.appChain, MAX - 1],
        ['chain', program.appChain, MAX],
        ['chain', program.appChain, 100000],
        ['grow', program.appGrow, MAX - 2],
        ['grow', program.appGrow, MAX - 1],
    ] as const)
        lines.push(name + ' ' + links + ' links -> ' + attempt(() => chainLinks(call(fn as never, chainOf(links))) + ' links'));

    for (const branches of [MAX - 1, MAX, 100000])
        lines.push(
            'tree ' + branches + ' nested branches -> ' +
                attempt(() => {
                    const [n, v] = nestedBranches(call(program.appTree as never, nested(branches, leaf(7))));
                    return n + ' nested branches, leaf ' + v;
                }),
        );

    const cyclicTree: Loose = branch([]);
    cyclicTree.items![0].push(cyclicTree);
    lines.push('tree that lists itself -> ' + attempt(() => (call(program.appTree as never, cyclicTree), 'ACCEPTED')));
    const cyclicChain: Loose = { tag: 'Link', items: [1, undefined] };
    cyclicChain.items![1] = cyclicChain;
    lines.push('chain whose link is itself -> ' + attempt(() => (call(program.appChain as never, cyclicChain), 'ACCEPTED')));

    for (const n of [1, 2, 8, 4, 3])
        lines.push(
            'failing ' + n + ' -> ' +
                attempt(() => {
                    const value = call(program.appFailing as never, n);
                    if (value.tag === 'Fine') return 'Fine(' + showTree(value.items![0]) + ')';
                    if (value.tag === 'Broke') return 'Broke(' + value.items![0] + ')';
                    const [depth] = nestedBranches(value.items![0]);
                    return depth >= 0 ? 'Bad(' + depth + ' nested branches)' : 'Bad(' + showTree(value.items![0]) + ')';
                }),
        );
    return lines.join('\n') + '\n';
}
${node ? 'process.stdout.write(transcript());' : ''}
`;
