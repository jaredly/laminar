import { expect, it } from 'bun:test';
import { CompileError, checkSource } from './backend/checked-source.ts';

const failure = (work: () => unknown): CompileError => {
    try {
        work();
    } catch (error) {
        if (error instanceof CompileError) return error;
        throw error;
    }
    throw Error('Expected a compile error');
};

it('treats former language directives as ordinary comments', () => {
    for (const name of ['pure', 'dual', 'unknown']) {
        const source = `// laminar: ${name}\n{let mut x = 1\nx}`;
        expect(() => checkSource(source)).not.toThrow();
        expect(failure(() => checkSource(source, { pure: true })).code).toBe('pure-syntax');
    }
});

it('reserves mut and linear', () => {
    for (const word of ['mut', 'linear']) {
        const error = failure(() => checkSource(`fn f(${word}) ${word}\nf(1)`));
        expect([error.stage, error.code]).toEqual(['parse', 'syntax']);
    }
});

it('uses shared plain bindings by default and consumes them under pure syntax', () => {
    const source = '{ let n = [6]\n (n, n) }';
    expect(() => checkSource(source)).not.toThrow();
    expect(failure(() => checkSource(source, { pure: true })).code).toBe('use-after-move');
});

it('rejects the removed --mode flag', () => {
    const result = Bun.spawnSync(
        [
            process.execPath,
            'cli/laminar.ts',
            'check',
            'examples/pure/1-plain-fns.lm',
            '--mode',
            'pure',
        ],
        { cwd: import.meta.dir + '/..' },
    );
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain('Unknown option --mode');
});
