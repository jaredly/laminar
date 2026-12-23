// Checks the relative links of the tracked Markdown files, from docs/plans/architecture-review-steps-2-4.md
// (phase 5). Sources are every tracked `.md` file outside `docs/done/`, which is a historical record:
// its own links are not checked, but a link from elsewhere into it is.
//
// A link is dead when its target is not a tracked file or directory (a path that climbs out of the
// repository is never tracked), or when its `#fragment` names no heading of a Markdown target, by
// GitHub's slug rules. Fragments on other files are not checked, since GitHub does not check them.
// Code blocks and code spans hold no links.
//
// The parser is hand-written, so that no dependency is added. It covers what these documents write:
// inline links and images with titles, `<angle brackets>`, nested brackets in the text, reference
// definitions, and `path:line` on a source file. External URLs, mail links and autolinks are skipped.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { describe, expect, it } from 'bun:test';

const repoRoot = join(import.meta.dir, '..');

/** What the checker reads: every tracked path, and the text of one of them. */
interface Corpus {
    tracked: string[];
    read(path: string): string;
}

interface Link {
    line: number;
    target: string;
}

interface Problem {
    file: string;
    line: number;
    target: string;
    reason: string;
}

const isMarkdown = (path: string) => /\.md$/i.test(path);
const isDoneRecord = (path: string) => path.startsWith('docs/done/');

// Lines that are prose. Fenced and indented code become blank lines, so that line numbers hold.

const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;

function proseLines(source: string): string[] {
    const out: string[] = [];
    let fence: { char: string; length: number } | undefined;
    let inCode = false;
    let inList = false;
    let afterBlank = true;
    for (const line of source.split('\n')) {
        const blank = line.trim() === '';
        const indented = /^(?: {4}|\t)/.test(line);
        const followsBlank = afterBlank;
        afterBlank = blank;
        if (fence) {
            const close = FENCE_CLOSE.exec(line);
            if (close && close[1][0] === fence.char && close[1].length >= fence.length)
                fence = undefined;
            out.push('');
            continue;
        }
        const open = FENCE_OPEN.exec(line);
        // A backtick fence's info string may not contain a backtick; otherwise this is code span text.
        if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
            fence = { char: open[1][0], length: open[1].length };
            inCode = false;
            out.push('');
            continue;
        }
        if (inCode && (indented || blank)) {
            out.push('');
            continue;
        }
        inCode = false;
        // Four spaces after a blank line are an indented code block, unless they continue a list item.
        if (!blank && indented && followsBlank && !inList) {
            inCode = true;
            out.push('');
            continue;
        }
        if (!blank) {
            if (LIST_ITEM.test(line)) inList = true;
            else if (!indented) inList = false;
        }
        out.push(line);
    }
    return out;
}

/** Code spans, with the backtick runs of CommonMark: the closer is a run of exactly the same length. */
const CODE_SPAN = /(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/g;

function blankCodeSpans(text: string): string {
    return text.replace(CODE_SPAN, (span) => span.replace(/[^\n]/g, ' '));
}

const SKIP_SPACE = /[ \t\n]/;

function skipSpace(text: string, pos: number): number {
    let p = pos;
    while (p < text.length && SKIP_SPACE.test(text[p])) p++;
    return p;
}

/** Removes backslash escapes of ASCII punctuation, as CommonMark does in a destination. */
function unescape(dest: string): string {
    return dest.replace(/\\([!-\/:-@[-`{-~])/g, '$1');
}

function safeDecode(text: string): string {
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
}

/** The index of the `]` that closes the `[` at `open`, or -1. */
function closingBracket(text: string, open: number): number {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        const c = text[i];
        if (c === '\\') {
            i++;
            continue;
        }
        if (c === '[') depth++;
        else if (c === ']' && --depth === 0) return i;
    }
    return -1;
}

/** The destination of an inline link whose `(` is just before `start`, or undefined if it is not one. */
function inlineDestination(text: string, start: number): string | undefined {
    let p = skipSpace(text, start);
    let dest: string;
    if (text[p] === '<') {
        const end = text.indexOf('>', p + 1);
        if (end < 0 || text.slice(p, end).includes('\n')) return undefined;
        dest = text.slice(p + 1, end);
        p = end + 1;
    } else {
        const from = p;
        let depth = 0;
        while (p < text.length && !/\s/.test(text[p])) {
            if (text[p] === '\\') {
                p += 2;
                continue;
            }
            if (text[p] === '(') depth++;
            else if (text[p] === ')') {
                if (depth === 0) break;
                depth--;
            }
            p++;
        }
        dest = text.slice(from, p);
    }
    p = skipSpace(text, p);
    if (text[p] === '"' || text[p] === "'" || text[p] === '(') {
        const closer = text[p] === '(' ? ')' : text[p];
        p++;
        while (p < text.length && text[p] !== closer) p += text[p] === '\\' ? 2 : 1;
        if (p >= text.length) return undefined;
        p = skipSpace(text, p + 1);
    }
    return text[p] === ')' ? unescape(dest) : undefined;
}

/** Every link of a Markdown document: inline links, images, and reference definitions. */
function linksIn(source: string): Link[] {
    const text = blankCodeSpans(proseLines(source).join('\n'));
    const links: Link[] = [];
    const lines = text.split('\n');
    lines.forEach((line, i) => {
        const definition = /^ {0,3}\[(?!\^)[^\]]+\]:[ \t]*(<[^>\n]*>|\S+)/.exec(line);
        if (definition)
            links.push({ line: i + 1, target: unescape(definition[1].replace(/^<(.*)>$/, '$1')) });
    });
    let line = 1;
    let cursor = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '\\') {
            i++;
            continue;
        }
        if (c !== '[') continue;
        while (cursor < i) {
            if (text.charCodeAt(cursor) === 10) line++;
            cursor++;
        }
        const close = closingBracket(text, i);
        if (close < 0 || text[close + 1] !== '(') continue;
        const target = inlineDestination(text, close + 2);
        if (target !== undefined) links.push({ line, target });
    }
    return links.sort((a, b) => a.line - b.line);
}

/** GitHub's heading text: inline markup reduced to its text. */
function headingText(raw: string): string {
    return raw
        .replace(/`+([^`]*)`+/g, '$1')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/<[^>]+>/g, '')
        .replace(/\\(.)/g, '$1')
        .replace(/[*~]+/g, '')
        .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '')
        .trim();
}

/** GitHub's slug: lowercase, punctuation dropped, each space a hyphen. Duplicates get -1, -2 and so on. */
function slugify(text: string): string {
    return text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
        .replace(/\s/g, '-');
}

function anchorsOf(source: string): Set<string> {
    const lines = proseLines(source);
    const slugs = new Set<string>();
    const used = new Set<string>();
    const add = (text: string) => {
        const base = slugify(headingText(text));
        let slug = base;
        for (let n = 1; used.has(slug); n++) slug = `${base}-${n}`;
        used.add(slug);
        slugs.add(slug);
    };
    lines.forEach((line, i) => {
        const atx = /^ {0,3}#{1,6}(?=[ \t]|$)[ \t]*(.*?)[ \t]*$/.exec(line);
        if (atx) {
            add(atx[1].replace(/(^|[ \t]+)#+$/, ''));
            return;
        }
        // A setext heading is a paragraph line underlined with = or -.
        const previous = i > 0 ? lines[i - 1] : '';
        if (
            /^ {0,3}(?:=+|-+)[ \t]*$/.test(line) &&
            previous.trim() !== '' &&
            !/^ {0,3}(?:#|>|\||[-*+](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$))/.test(previous)
        )
            add(previous.trim());
    });
    // Anchors written as HTML, which GitHub also honours.
    for (const match of blankCodeSpans(lines.join('\n')).matchAll(
        /<a\s[^>]*?\b(?:name|id)\s*=\s*["']([^"']+)["']/gi,
    ))
        slugs.add(match[1]);
    return slugs;
}

const SCHEME = /^[a-z][a-z\d+.-]*:/i;

/** Finds the dead links of the sources in a corpus. */
function deadLinks(corpus: Corpus, sources: string[]): { problems: Problem[]; checked: number } {
    const tracked = new Set(corpus.tracked);
    const dirs = new Set<string>(['']);
    for (const file of corpus.tracked) {
        let dir = posix.dirname(file);
        while (dir !== '.' && !dirs.has(dir)) {
            dirs.add(dir);
            dir = posix.dirname(dir);
        }
    }
    const anchorCache = new Map<string, Set<string>>();
    const anchors = (file: string) => {
        let found = anchorCache.get(file);
        if (!found) {
            found = anchorsOf(corpus.read(file));
            anchorCache.set(file, found);
        }
        return found;
    };

    /** The tracked file or directory a cleaned path names, or undefined. */
    const resolve = (path: string): { path: string; kind: 'file' | 'dir' } | undefined => {
        if (tracked.has(path)) return { path, kind: 'file' };
        if (dirs.has(path)) return { path, kind: 'dir' };
        // `path:line` or `path:line:column` on a tracked source file.
        const withLine = /^(.+?):\d+(?::\d+|-\d+)?$/.exec(path);
        if (withLine && tracked.has(withLine[1])) return { path: withLine[1], kind: 'file' };
        return undefined;
    };

    const reasonFor = (source: string, target: string): string | undefined => {
        if (target === '' || SCHEME.test(target) || target.startsWith('//')) return undefined;
        const hash = target.indexOf('#');
        const fragment = hash < 0 ? undefined : safeDecode(target.slice(hash + 1));
        let pathPart = hash < 0 ? target : target.slice(0, hash);
        const query = pathPart.indexOf('?');
        if (query >= 0) pathPart = pathPart.slice(0, query);
        pathPart = safeDecode(pathPart);
        const joined =
            pathPart === ''
                ? source
                : pathPart.startsWith('/')
                  ? posix.normalize(pathPart.slice(1))
                  : posix.join(posix.dirname(source), pathPart);
        const path = posix.normalize(joined).replace(/\/+$/, '');
        const clean = path === '.' ? '' : path;
        if (clean === '..' || clean.startsWith('../')) return 'climbs out of the repository';
        const found = resolve(clean);
        if (!found) return `no tracked file or directory ${clean || '.'}`;
        if (fragment && found.kind === 'file' && isMarkdown(found.path)) {
            if (!anchors(found.path).has(fragment))
                return `no heading #${fragment} in ${found.path}`;
        }
        return undefined;
    };

    const problems: Problem[] = [];
    let checked = 0;
    for (const source of sources) {
        for (const link of linksIn(corpus.read(source))) {
            const target = link.target;
            if (target === '' || SCHEME.test(target) || target.startsWith('//')) continue;
            checked++;
            const reason = reasonFor(source, target);
            if (reason) problems.push({ file: source, line: link.line, target, reason });
        }
    }
    return { problems, checked };
}

function describeProblem(problem: Problem): string {
    return `${problem.file}:${problem.line} (${problem.target}): ${problem.reason}`;
}

function repoCorpus(): Corpus {
    const result = spawnSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' });
    if (result.status !== 0) throw Error(`git ls-files failed: ${result.stderr}`);
    const tracked = result.stdout.split('\0').filter(Boolean);
    return { tracked, read: (path) => readFileSync(join(repoRoot, path), 'utf8') };
}

/** An in-memory corpus: every key is a tracked file, and every Markdown key outside docs/done/ a source. */
function memoryCorpus(files: Record<string, string>): { corpus: Corpus; sources: string[] } {
    const tracked = Object.keys(files);
    return {
        corpus: { tracked, read: (path) => files[path] },
        sources: tracked.filter((path) => isMarkdown(path) && !isDoneRecord(path)),
    };
}

function problemsIn(files: Record<string, string>): string[] {
    const { corpus, sources } = memoryCorpus(files);
    return deadLinks(corpus, sources).problems.map(
        (problem) => `${problem.file}:${problem.line} ${problem.target}`,
    );
}

describe('documentation links: the checker', () => {
    it('reports a link to a file that is not tracked, and not one that is', () => {
        expect(
            problemsIn({
                'docs/a.md': '[gone](missing.md)\n[here](b.md)',
                'docs/b.md': '# B\n',
            }),
        ).toEqual(['docs/a.md:1 missing.md']);
    });

    it('reports a dead heading fragment, and a dead fragment within the same file', () => {
        expect(
            problemsIn({
                'docs/a.md':
                    '# Local\n[x](b.md#nope)\n[y](b.md#real)\n[z](#local)\n[w](#nowhere)\n',
                'docs/b.md': '## Real\n',
            }),
        ).toEqual(['docs/a.md:2 b.md#nope', 'docs/a.md:5 #nowhere']);
    });

    it('ignores links in fenced code, indented code and code spans, but checks list paragraphs', () => {
        expect(
            problemsIn({
                'docs/a.md': [
                    '```sh',
                    '[x](missing.md)',
                    '```',
                    '',
                    '~~~',
                    '[x](missing.md)',
                    '~~~',
                    '',
                    '    [y](missing.md)',
                    '',
                    '`[z](missing.md)` and ``[w](missing.md)``',
                    '',
                    '- item',
                    '',
                    '    [v](missing.md)',
                    '',
                    '````',
                    '```',
                    '[u](missing.md)',
                    '````',
                ].join('\n'),
            }),
        ).toEqual(['docs/a.md:15 missing.md']);
    });

    it('reads inline links, images, titles, angle brackets, encoded paths and reference definitions', () => {
        const problems = problemsIn({
            'docs/a.md': [
                '[nested [brackets] here](b.md)',
                '![img](img/pic.png "a title")',
                '[angle](<my file.md>) [enc](my%20file.md "t (x)")',
                '[line](../src/x.ts:12) [hash](../src/x.ts#L10) [dir](img/)',
                '[ext](https://example.com/missing.md) [mail](mailto:x@example.com)',
                '[up](../../outside.md)',
                '[def][ref] and [ref2]',
                '[ref]: missing-ref.md "Title"',
                '[ref2]: b.md#real',
                '[bad](b.md#fake "unclosed)',
            ].join('\n'),
            'docs/b.md': '## Real\n',
            'docs/img/pic.png': '',
            'docs/my file.md': '# Spaced\n',
            'src/x.ts': '',
        });
        expect(problems).toEqual(['docs/a.md:6 ../../outside.md', 'docs/a.md:8 missing-ref.md']);
    });

    it('matches GitHub heading slugs, including duplicates, setext headings and anchors', () => {
        const target = [
            '# The `foo` function',
            '',
            '## Same',
            '',
            '## Same',
            '',
            '### Same',
            '',
            'Setext heading',
            '---',
            '',
            '<a name="anchor-tag"></a>',
            '',
            '## Ends with ##',
            '',
            '### Mixed [link text](#same) and *emphasis* & _more_',
        ].join('\n');
        const links = [
            '[1](b.md#the-foo-function)',
            '[2](b.md#same)',
            '[3](b.md#same-1)',
            '[4](b.md#same-2)',
            '[5](b.md#setext-heading)',
            '[6](b.md#anchor-tag)',
            '[7](b.md#ends-with)',
            '[8](b.md#mixed-link-text-and-emphasis--more)',
            '[9](b.md#same-3)',
        ].join('\n');
        expect(problemsIn({ 'docs/a.md': links, 'docs/b.md': target })).toEqual([
            'docs/a.md:9 b.md#same-3',
        ]);
    });

    it('takes the heading slugs of the architecture review, verbatim', () => {
        const review = [
            '### 1. Wasm runs handlers and cleanups with a stale error',
            '### 6. `compileSource` defeats the emit cache',
            '## Suggested order',
            '### 11. Layering is mostly unenforced',
            '## Method and limits',
        ].join('\n');
        const links = [
            '[a](c.md#1-wasm-runs-handlers-and-cleanups-with-a-stale-error)',
            '[b](c.md#6-compilesource-defeats-the-emit-cache)',
            '[c](c.md#suggested-order)',
            '[d](c.md#11-layering-is-mostly-unenforced)',
            '[e](c.md#method-and-limits)',
            '[f](c.md#6-compile-source-defeats-the-emit-cache)',
        ].join('\n');
        expect(problemsIn({ 'docs/a.md': links, 'docs/c.md': review })).toEqual([
            'docs/a.md:6 c.md#6-compile-source-defeats-the-emit-cache',
        ]);
    });

    it('does not check sources in docs/done, but does check links into it', () => {
        expect(
            problemsIn({
                'docs/done/old.md': '[gone](missing.md)',
                'docs/a.md': '[into](done/old.md) [dead](done/nothing.md)',
                'docs/done/old2.md': '',
            }),
        ).toEqual(['docs/a.md:1 done/nothing.md']);
    });
});

describe('documentation links: the repository', () => {
    it('has no dead relative links in tracked Markdown outside docs/done', () => {
        const corpus = repoCorpus();
        const sources = corpus.tracked.filter((path) => isMarkdown(path) && !isDoneRecord(path));
        const { problems, checked } = deadLinks(corpus, sources);
        // A floor, so that a parser that finds nothing cannot pass.
        expect(checked).toBeGreaterThan(500);
        expect(problems.map(describeProblem)).toEqual([]);
    });
});
