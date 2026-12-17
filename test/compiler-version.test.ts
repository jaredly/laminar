import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    compilerSourceFiles,
    contentDigest,
    isCompilerSource,
    statDigest,
} from '../src/compiler-sources.ts';
import { COMPILER_VERSION, compilerVersionOf } from '../src/compiler-version.ts';
import { EMIT_VERSION } from '../src/emit-cache.ts';
import { LOWERING_VERSION, OPTIMIZER_VERSION } from '../src/unit-cache.ts';

let root: string;
const write = (path: string, text: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
};
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'laminar-sources-'));
    write('src/check.ts', 'export const a = 1;');
    write('src/frontend/parser.ts', 'export const b = 2;');
    write('parser-generator/laminar.cst', 'grammar');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('compiler version', () => {
    it('covers the compiler and the parser generator, not tests, notes or other trees', () => {
        write('src/check.test.ts', 'test');
        write('src/notes.md', 'notes');
        write('src/example.lm', 'let x = 1');
        write('web/App.tsx', 'ui');
        write('src/node_modules/x/index.ts', 'dependency');
        expect(compilerSourceFiles(root)).toEqual([
            'parser-generator/laminar.cst',
            'src/check.ts',
            'src/frontend/parser.ts',
        ]);
        expect(isCompilerSource('item-cache.ts')).toBe(true);
        expect(isCompilerSource('item-cache.test.ts')).toBe(false);
    });

    it('changes when a covered file changes, by content', () => {
        const before = contentDigest(root);
        expect(contentDigest(root)).toBe(before);
        write('src/frontend/parser.ts', 'export const b = 3;');
        expect(contentDigest(root)).not.toBe(before);
    });

    it('changes when a file is added, removed or moved', () => {
        const before = contentDigest(root);
        write('src/extra.ts', '');
        const added = contentDigest(root);
        expect(added).not.toBe(before);
        rmSync(join(root, 'src/extra.ts'));
        expect(contentDigest(root)).toBe(before);
        write('src/renamed.ts', 'export const a = 1;');
        rmSync(join(root, 'src/check.ts'));
        expect(contentDigest(root)).not.toBe(before);
    });

    it('ignores what is not covered', () => {
        const before = contentDigest(root);
        const stat = statDigest(root);
        write('web/App.tsx', 'ui');
        write('src/check.test.ts', 'test');
        write('docs/plan.md', 'plan');
        expect(contentDigest(root)).toBe(before);
        expect(statDigest(root)).toBe(stat);
    });

    it('has a content digest that is the same in another checkout', () => {
        const copy = mkdtempSync(join(tmpdir(), 'laminar-sources-copy-'));
        try {
            cpSync(root, copy, { recursive: true });
            expect(contentDigest(copy)).toBe(contentDigest(root));
        } finally {
            rmSync(copy, { recursive: true, force: true });
        }
    });

    it('has a stat digest that changes with a file size or modification time', () => {
        const before = statDigest(root);
        expect(statDigest(root)).toBe(before);
        utimesSync(join(root, 'src/check.ts'), new Date(1e12), new Date(1e12));
        const touched = statDigest(root);
        expect(touched).not.toBe(before);
        write('src/check.ts', 'export const a = 1000;');
        utimesSync(join(root, 'src/check.ts'), new Date(1e12), new Date(1e12));
        expect(statDigest(root)).not.toBe(touched);
    });

    it('is a version of the sources and of every stage whose output a cache holds', () => {
        expect(compilerVersionOf('a')).not.toBe(compilerVersionOf('b'));
        expect(COMPILER_VERSION).toContain(`lower${LOWERING_VERSION}`);
        expect(COMPILER_VERSION).toContain(`opt${OPTIMIZER_VERSION}`);
        expect(COMPILER_VERSION).toContain(`emit${EMIT_VERSION}`);
        expect(COMPILER_VERSION).toBe(compilerVersionOf(statDigest()));
    });
});
