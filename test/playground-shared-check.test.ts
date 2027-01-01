// The playground worker's editor analysis and inspection share one checked program
// (`CompileSession.projects`): what either makes of it is what it would make on its own, and a
// program only a deferred check accepts is not handed to the strict editor.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import '../web/bundled-platform-files.ts';
import { documentSnapshot } from '../src/language-service/documents.ts';
import { analyzeVirtualDocument, virtualUri } from '../src/language-service/virtual-project.ts';
import { browserPlatform } from '../web/browser-platforms.ts';
import { createChecker } from '../web/checker-core.ts';
import {
    clearPlaygroundItemCache,
    playgroundItemCache,
    playgroundSession,
} from '../web/platform.ts';

const counter = readFileSync(
    new URL('../examples/platforms/tea-ui/apps/counter/main.lm', import.meta.url),
    'utf8',
).replaceAll('\r\n', '\n');

const documents = [
    {
        name: 'a bundled platform',
        path: '/playground/platforms/tea-ui/apps/counter/main.lm',
        source: counter,
    },
    {
        name: 'the default platform',
        path: '/playground/main.lm',
        source: 'fn double(x: Int) { x * 2 }\nfn main() { Console.print("${double(2)}") }\n',
    },
];

function analyze(source: string, path: string) {
    return analyzeVirtualDocument(documentSnapshot(virtualUri(path), 1, source), {
        session: playgroundSession,
        platformHost: browserPlatform,
    });
}

function inspect(source: string, path: string) {
    const reply = createChecker().handle({
        kind: 'inspect',
        source,
        backend: 'reference',
        path,
        pure: false,
    });
    if (reply.kind !== 'inspected') throw new Error(JSON.stringify(reply));
    return reply.inspection;
}

/** What `run` returns, and the items it looked up in the cache. */
function reading<Result>(run: () => Result) {
    const { hits, misses } = playgroundItemCache.stats;
    const { result, keys } = playgroundItemCache.recordKeys(run);
    const { stats } = playgroundItemCache;
    return { result, keys, lookups: stats.hits + stats.misses - hits - misses };
}

const facts = ({ diagnostics, declarations, occurrences, visible }: ReturnType<typeof analyze>) =>
    JSON.stringify({ diagnostics, declarations, occurrences, visible }, (_, value) =>
        typeof value === 'bigint' ? String(value) : value,
    );

describe('the editor and inspection check a document once', () => {
    for (const { name, path, source } of documents) {
        test(`${name}, inspected first`, () => {
            clearPlaygroundItemCache();
            const alone = facts(analyze(source, path));
            clearPlaygroundItemCache();
            const first = reading(() => inspect(source, path));
            expect(first.result.error).toBeUndefined();
            const second = reading(() => analyze(source, path));
            expect(second.lookups).toBe(0);
            expect(facts(second.result)).toBe(alone);
            // The tiers are told the editor needs the items, though it did not look them up.
            expect(second.keys.size).toBeGreaterThan(0);
            for (const key of second.keys) expect(first.keys.has(key)).toBe(true);
        }, 60_000);

        test(`${name}, analyzed first`, () => {
            clearPlaygroundItemCache();
            const alone = inspect(source, path);
            clearPlaygroundItemCache();
            analyze(source, path);
            const second = reading(() => inspect(source, path));
            expect(second.lookups).toBe(0);
            expect(second.result).toEqual(alone);
        }, 60_000);
    }

    test('a top-level throw only deferring accepts is still an editor error', () => {
        const source = 'throw Boom("no")\n';
        clearPlaygroundItemCache();
        const alone = facts(analyze(source, '/playground/main.lm'));
        expect(JSON.parse(alone).diagnostics).not.toEqual([]);
        clearPlaygroundItemCache();
        expect(inspect(source, '/playground/main.lm').error).toBeUndefined();
        expect(facts(analyze(source, '/playground/main.lm'))).toBe(alone);
    }, 60_000);

    test('a program only deferred checking accepts is checked again for the editor', () => {
        const path = documents[0]!.path;
        // Without its signature, `update` may infer a case the platform's row does not list.
        const lenient = counter
            .replace('update :: (Model, Msg) ={Ui.Error, ![]}> Model\n', '')
            .replace('fn update(model, msg)', 'fn update(model: Model, msg: Msg)')
            .replace('throw Rejected("refused")', 'throw Refused("refused")');
        clearPlaygroundItemCache();
        const alone = facts(analyze(lenient, path));
        expect(JSON.parse(alone).diagnostics).not.toEqual([]);
        clearPlaygroundItemCache();
        expect(inspect(lenient, path).error).toBeUndefined();
        expect(facts(analyze(lenient, path))).toBe(alone);
    }, 60_000);
});
