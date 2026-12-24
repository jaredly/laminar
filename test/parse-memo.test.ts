import { expect, test } from 'bun:test';
import { ItemCache, sessionOf } from '../src/item-cache.ts';
import { ParseMemo } from '../src/parse-memo.ts';
import { parseSource } from '../src/parse.ts';
import { checkPlaygroundSource } from '../web/platform.ts';

test('a report is shared by text and options, and is what parsing gives', () => {
    const { parse, stats } = new ParseMemo();
    const report = parse('fn f() 1');
    expect(report).toEqual(parseSource('fn f() 1'));
    expect(parse('fn f() 1')).toBe(report);
    expect(parse('fn f() 1', { maxItems: 0 })).not.toBe(report);
    expect(stats).toEqual({ hits: 1, misses: 2 });
    // Under verification, as in every test, changing a shared report is an error.
    expect(() => report.items.pop()).toThrow();
});

test('the memo holds a bounded amount of source, dropping what was used longest ago', () => {
    const { parse } = new ParseMemo(30);
    const [a, b] = [parse('let aaaa = 1'), parse('let bbbb = 1')];
    expect(parse('let aaaa = 1')).toBe(a);
    parse('let cccc = 1');
    expect(parse('let aaaa = 1')).toBe(a);
    expect(parse('let bbbb = 1')).not.toBe(b);
    // A text over the limit is parsed and not kept, and evicts nothing.
    const long = `let long = "${'x'.repeat(40)}"`;
    expect(parse(long)).not.toBe(parse(long));
});

test('checking an edited document parses only the texts the edit made', () => {
    const cache = new ItemCache();
    const check = (text: string) => {
        const before = cache.parses.stats.misses;
        const { diagnostics } = checkPlaygroundSource(text, { session: sessionOf(cache) });
        expect(diagnostics).toEqual([]);
        return cache.parses.stats.misses - before;
    };
    const source = 'fn double(n) { n * 2 }\nConsole.print("${double(4)}")\n';
    check(source);
    expect(check(source)).toBe(0);
    // The document, and the root it is linked into.
    expect(check(`${source}// edit\n`)).toBe(2);
});
