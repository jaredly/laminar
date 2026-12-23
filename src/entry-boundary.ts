import { readSourceLayout } from '../parser-generator/lexer.ts';
import { LayoutSession } from '../parser-generator/layout-cursor.ts';
import { itemsOf, locOf } from '../parser-generator/layout-shape.ts';
import { grammar } from './frontend/laminar-parser.ts';
import { isTypeDecl, type FileItem } from './frontend/ast.ts';

/** The top-level items of a file: bounded ranges of its source under the entry layout. */
const fileItems = (source: string) =>
    itemsOf(
        { layout: grammar.layoutForRule('File'), session: new LayoutSession() },
        readSourceLayout(source).root,
    );

/**
 * A tool runner can explicitly turn its entry into a checked-error boundary. Preserve errors
 * as data so any failure differs from every expected successful result. Ordinary
 * source checking, rejection tests, and production entry points remain unchanged unless their caller requests this adapter.
 */
export function checkedEntry(source: string, { pure = false }: { pure?: boolean } = {}): string {
    const items = fileItems(source);
    // The entry is the last expression, which definitions may follow.
    for (let index = items.length - 1; index >= 0; index--) {
        const parsed = grammar.parseInput<FileItem>('FileItem', items[index]!);
        if (parsed.type === 'failure') throw Error('Invalid corpus entry');
        const item = parsed.value;
        if (
            isTypeDecl(item) ||
            item.type === 'decl' ||
            item.type === 'impl' ||
            item.type === 'const' ||
            (item.type === 'fn' && item.name)
        )
            continue;
        const start = locOf(items[index]!);
        const end = index + 1 < items.length ? locOf(items[index + 1]!) : source.length;
        // Move the error into the result. Pure syntax adds the ownership marker during rewriting.
        const binder = pure ? 'error' : 'mut error';
        return `${source.slice(0, start)}\ntry {CorpusReturned(${source.slice(start, end)}\n)} catch {${binder} -> CorpusFailed(error)}\n${source.slice(end)}`;
    }
    return source; // A definition-only input has no expression to adapt.
}

export const returned = <T>(value: T): { kind: 'variant'; name: 'CorpusReturned'; items: [T] } => ({
    kind: 'variant',
    name: 'CorpusReturned',
    items: [value],
});

/** Unwrap only a successful test entry; checked failures fail the host test. */
export function successfulValue(result: unknown): unknown {
    const value = result as { kind?: string; name?: string; items?: unknown[] };
    if (value?.kind === 'variant' && value.name === 'CorpusReturned' && value.items?.length === 1)
        return value.items[0];
    throw Error(
        `Unexpected checked corpus outcome: ${JSON.stringify(result, (_, v) => (typeof v === 'bigint' ? String(v) : v))}`,
    );
}

/** A negative execution fixture succeeds only when its declared pattern catches. */
export function caughtEntry(source: string, pattern: string): string {
    const last = fileItems(source).at(-1);
    if (!last) throw Error('Expected a failure fixture entry');
    const start = locOf(last);
    return `${source.slice(0, start)}\ntry {let _ = ${source.slice(start)}\n false} catch {${pattern} -> true\n _ -> false}`;
}
