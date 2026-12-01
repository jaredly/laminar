import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from './frontend/laminar-parser.ts';
import { isTypeDecl, type FileItem } from './frontend/ast.ts';

/**
 * A tool runner can explicitly turn its entry into a checked-error boundary. Preserve errors
 * as data so any failure differs from every expected successful result. Ordinary
 * source checking, rejection tests, and production entry points remain unchanged unless their caller requests this adapter.
 */
export function checkedEntry(source: string): string {
    const node = readLines(source).nodes.at(-1);
    if (!node) throw Error('Expected a corpus entry');
    const parsed = grammar.parse<FileItem>('FileItem', node);
    if (parsed.type === 'failure') throw Error('Invalid corpus entry');
    const item = parsed.value;
    if (isTypeDecl(item) || item.type === 'decl' || (item.type === 'fn' && item.name))
        return source; // A definition-only input has no expression to adapt.
    return `${source.slice(0, node.loc)}\ntry {CorpusReturned(${source.slice(node.loc)}\n)} catch {error -> CorpusFailed(error)}`;
}

export const returned = <T>(value: T): {kind: 'variant'; name: 'CorpusReturned'; items: [T]} => ({kind: 'variant', name: 'CorpusReturned', items: [value]});

/** Unwrap only a successful test entry; checked failures fail the host test. */
export function successfulValue(result: unknown): unknown {
    const value = result as {kind?: string; name?: string; items?: unknown[]};
    if (value?.kind === 'variant' && value.name === 'CorpusReturned' && value.items?.length === 1)
        return value.items[0];
    throw Error(`Unexpected checked corpus outcome: ${JSON.stringify(result, (_, v) => typeof v === 'bigint' ? String(v) : v)}`);
}

/** A negative execution fixture succeeds only when its declared pattern catches. */
export function caughtEntry(source: string, pattern: string): string {
    const node = readLines(source).nodes.at(-1);
    if (!node) throw Error('Expected a failure fixture entry');
    return `${source.slice(0, node.loc)}\ntry {let _ = ${source.slice(node.loc)}\n false} catch {${pattern} -> true\n _ -> false}`;
}
