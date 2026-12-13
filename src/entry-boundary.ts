import { readSourceLayout } from '../parser-generator/lexer.ts';
import { grammar } from './frontend/laminar-parser.ts';
import { isTypeDecl, type FileItem } from './frontend/ast.ts';

/**
 * A tool runner can explicitly turn its entry into a checked-error boundary. Preserve errors
 * as data so any failure differs from every expected successful result. Ordinary
 * source checking, rejection tests, and production entry points remain unchanged unless their caller requests this adapter.
 */
export function checkedEntry(source: string): string {
    const root = grammar.projectSource('File', readSourceLayout(source).root);
    const frames = !root.node
        ? []
        : root.node.type === 'list' && root.node.kind === '\n'
          ? root.children
          : [root];
    const nodes = frames.map((frame) => frame.node!);
    // The entry is the last expression, which definitions may follow.
    for (let index = nodes.length - 1; index >= 0; index--) {
        const node = nodes[index]!;
        const parsed = grammar.parseFragment<FileItem>('FileItem', frames[index].fragment);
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
        const end = nodes[index + 1]?.loc ?? source.length;
        return `${source.slice(0, node.loc)}\ntry {CorpusReturned(${source.slice(node.loc, end)}\n)} catch {error -> CorpusFailed(error)}\n${source.slice(end)}`;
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
    const root = grammar.projectSource('File', readSourceLayout(source).root);
    const node =
        root.node?.type === 'list' && root.node.kind === '\n'
            ? root.children.at(-1)?.node
            : root.node;
    if (!node) throw Error('Expected a failure fixture entry');
    return `${source.slice(0, node.loc)}\ntry {let _ = ${source.slice(node.loc)}\n false} catch {${pattern} -> true\n _ -> false}`;
}
