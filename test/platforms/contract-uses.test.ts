import { expect, test } from 'bun:test';
import { MemoryModuleHost } from '@/test/module-check.ts';
import { CompileError } from '@/src/core/errors.ts';
import type { Exposure, HeaderItem, Id } from '@/src/frontend/ast.ts';
import { parseSource } from '@/src/parse.ts';
import { resolvePlatformContract } from '@/src/platform/contract.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { cNativeTarget } from '../boundary/helpers.ts';

const unit = (path: string, text: string) => ({ id: path, path, text });
const contractText = (uses: string, exposes = 'exposes [Console]') =>
    `platform "local:web"\n${uses}\nrequires { main :: () => Int }\n${exposes}\n`;
const inputs = (text: string) => ({
    root: unit('/app/main.lm', 'app { pf: platform "../pf" }\nfn main() { 0 }'),
    contract: unit('/pf/platform.lm', text),
    config: unit(
        '/pf/platform.json',
        JSON.stringify({ schemaVersion: 1, id: 'local:web', root: '.', adapters: [] }),
    ),
    modules: ['Console', 'Driver'],
    exports: ['main'],
});
const resolve = (text: string) => resolvePlatformContract(inputs(text));

/** The one header of the source, which must parse. */
function header<T extends HeaderItem['type']>(type: T, text: string) {
    const parsed = parseSource(text);
    expect(parsed.diagnostics).toEqual([]);
    const items = parsed.items.flatMap((item) => (item.kind === 'valid' ? [item.value] : []));
    expect(items.map((item) => item.type)).toEqual([type]);
    return items[0] as Extract<HeaderItem, { type: T }>;
}
/** What the source says where each name claims to be. */
const written = (text: string, id: Id) => {
    expect(text.slice(id.loc, id.loc + id.text.length)).toBe(id.text);
    return id.text;
};
const usesOf = (text: string) =>
    header('uses-header', text).entries.map(({ alias, path, modules, loc }) => {
        expect(loc).toBe(alias.loc);
        return [
            written(text, alias),
            written(text, path),
            modules.map((name) => written(text, name)),
        ];
    });
const exposedIn = (text: string) =>
    header('exposes-header', text).items.map((item: Exposure) => {
        expect(item.loc).toBe((item.alias ?? item.name).loc);
        return [item.alias, item.name, item.as].map((id) => id && written(text, id));
    });

/** The code of the error and the source it points at, with that of its related place. */
function failure(text: string) {
    try {
        resolve(text);
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        const [{ code, primary, related }] = error.diagnostics;
        expect(primary!.sourceId).toBe('/pf/platform.lm');
        const at = ({ start, end }: { start: number; end: number }) => text.slice(start, end);
        return { code, at: at(primary!.span), start: primary!.span.start, related };
    }
    throw Error('expected the contract to be refused');
}

test('a uses header parses on several lines and on one', () => {
    expect(
        usesOf(
            'uses {\n    http: "../go-http/platform" [Http, Log] // why\n\n    sql: "../sqlite/platform" [\n        Sql,\n        Db,\n    ]\n}',
        ),
    ).toEqual([
        ['http', '../go-http/platform', ['Http', 'Log']],
        ['sql', '../sqlite/platform', ['Sql', 'Db']],
    ]);
    expect(usesOf('uses { sql: "../x" [Db] }')).toEqual([['sql', '../x', ['Db']]]);
    expect(usesOf('uses {\n    sql: "../x" [Db]\n}')).toEqual([['sql', '../x', ['Db']]]);
});

test('an exposes header mixes plain, qualified and renamed modules', () => {
    const mixed = [
        ['http', 'Http', undefined],
        ['sql', 'Log', 'SqlLog'],
        [undefined, 'Driver', undefined],
    ];
    expect(exposedIn('exposes [http.Http, sql.Log as SqlLog, Driver]')).toEqual(mixed);
    expect(exposedIn('exposes [\n    http.Http,\n    sql.Log as SqlLog,\n    Driver,\n]')).toEqual(
        mixed,
    );
    expect(exposedIn('exposes []')).toEqual([]);
    expect(exposedIn('exposes [Console]')).toEqual([[undefined, 'Console', undefined]]);
    expect(exposedIn('exposes [sql.Db]')).toEqual([['sql', 'Db', undefined]]);
    expect(exposedIn('exposes [sql.Db as Store]')).toEqual([['sql', 'Db', 'Store']]);
});

test('names that a contract without uses had keep their meaning', () => {
    expect(resolve(contractText('', 'exposes [Console, Driver]')).platform.exposes).toEqual([
        'Console',
        'Driver',
    ]);
    expect(resolve(contractText('', 'exposes []')).platform.exposes).toEqual([]);
    expect(failure(contractText('', 'exposes [Console, Console]')).code).toBe(
        'platform/duplicate-binding',
    );
    expect(failure(contractText('', 'exposes [console]')).code).toBe('platform/module-inventory');
    // Neither word is reserved.
    expect(parseSource('fn uses(exposes) exposes').diagnostics).toEqual([]);
});

test('other spellings of an entry or an exposure are syntax errors in the contract', () => {
    for (const [uses, exposes] of [
        ['uses { sql: "../x" }', undefined],
        ['uses {\n    http: "../h" [Http]\n    sql: "../x"\n}', undefined],
        ['uses { sql: platform "../x" [Db] }', undefined],
        ['uses { "../x" [Db] }', undefined],
        ['uses [sql]', undefined],
        ['', 'exposes [Console as Other]'],
        ['', 'exposes [a.b.Db]'],
        ['', 'exposes [sql.Db as other.Db]'],
    ] as const) {
        const text = contractText(uses, exposes);
        const found = failure(text);
        expect(found.code).toBe('syntax');
        const from = text.indexOf(exposes ?? uses);
        expect(found.start).toBeGreaterThanOrEqual(from);
        expect(found.start).toBeLessThan(from + (exposes ?? uses).length);
    }
});

test('the names of a uses header are checked where they are written', () => {
    for (const [uses, code, at] of [
        ['uses {}', 'uses-entry', 'uses'],
        ['uses { Sql: "../x" [Db] }', 'uses-alias', 'Sql'],
        ['uses { _sql: "../x" [Db] }', 'uses-alias', '_sql'],
        ['uses { sql: "../x" [] }', 'uses-modules', 'sql'],
        ['uses { sql: "../x" [Db, stmt] }', 'module-name', 'stmt'],
    ] as const)
        expect(failure(contractText(uses))).toMatchObject({
            code: `platform/${code}`,
            at,
            related: [],
        });
    for (const [uses, code, name] of [
        ['uses {\n    sql: "../x" [Db]\n    sql: "../y" [Db]\n}', 'duplicate-alias', 'sql'],
        ['uses { sql: "../x" [Db, Stmt, Db] }', 'uses-modules', 'Db'],
    ] as const) {
        const text = contractText(uses);
        const found = failure(text);
        expect(found).toMatchObject({ code: `platform/${code}`, at: name });
        expect(found.start).toBe(text.lastIndexOf(name));
        expect(found.related).toMatchObject([{ span: { start: text.indexOf(name) } }]);
    }
    // Two platforms may bring in modules of the same name.
    expect(failure(contractText('uses {\n    a: "../x" [Log]\n    b: "../y" [Log]\n}')).code).toBe(
        'platform/package-loader-required',
    );
});

test('the names of a qualified exposure are checked where they are written', () => {
    for (const [exposure, at] of [
        ['sql.db', 'db'],
        ['sql.Db as store', 'store'],
    ])
        expect(failure(contractText('', `exposes [Console, ${exposure}]`))).toMatchObject({
            code: 'platform/module-name',
            at,
        });
    expect(failure(contractText('', 'exposes [Sql.Db]'))).toMatchObject({
        code: 'platform/uses-alias',
        at: 'Sql',
    });
});

test('a contract that uses platforms needs a host that can load them', () => {
    expect(failure(contractText('uses { sql: "../x" [Db] }'))).toMatchObject({
        code: 'platform/package-loader-required',
        at: 'uses',
    });
    for (const exposure of ['sql.Db', 'sql.Db as Store'])
        expect(failure(contractText('', `exposes [Console, ${exposure}]`))).toMatchObject({
            code: 'platform/unknown-alias',
            at: 'sql',
        });
    // The project coordinator reports the same error.
    expect(() =>
        preparePlatformProject({
            ...inputs(contractText('uses { sql: "../x" [Db] }')),
            host: new MemoryModuleHost({}),
            profile: 'c-native',
            target: cNativeTarget,
        }),
    ).toThrow('cannot be loaded here');
});
