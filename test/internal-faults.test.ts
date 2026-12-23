// A fault in the compiler is reported as an `internal` error. It says where it was met, shows its
// stack under LAMINAR_DEBUG (or else says how to see it), and keeps the thrown value as its cause.
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { BackendDiagnostic, CompileError } from '../src/core/errors.ts';
import { backendError } from '../src/frontend/unit-check.ts';
import { Checker } from '../src/frontend/check.ts';
import { SourceRegistry } from '../src/sources.ts';
import { checkSource } from './backend/checked-source.ts';

const source = 'fn f() { 1 }\nf()\n';
const hint = 'set `LAMINAR_DEBUG=1` to see where the compiler failed';
const saved = process.env.LAMINAR_DEBUG;

/** Run `work` with LAMINAR_DEBUG set to `value`, or unset when it is `undefined`. */
const withDebug = <T>(value: string | undefined, work: () => T): T => {
    if (value === undefined) delete process.env.LAMINAR_DEBUG;
    else process.env.LAMINAR_DEBUG = value;
    try {
        return work();
    } finally {
        if (saved === undefined) delete process.env.LAMINAR_DEBUG;
        else process.env.LAMINAR_DEBUG = saved;
    }
};

afterEach(() => {
    if (saved === undefined) delete process.env.LAMINAR_DEBUG;
    else process.env.LAMINAR_DEBUG = saved;
});

describe('a fault met while compiling a program', () => {
    it('names the file it was compiling when the program has a source registry', () => {
        const found = backendError(new Error('invariant broke'), new SourceRegistry());
        expect(found.render('main.lm', { color: false })).toContain('--> main.lm\n');
    });
    it('is an internal backend error that says so, and keeps the thrown error as its cause', () => {
        const fault = new Error('invariant broke');
        const found = withDebug(undefined, () => backendError(fault, source));
        expect(found).toBeInstanceOf(CompileError);
        expect(found.stage).toBe('backend');
        expect(found.code).toBe('internal');
        expect(found.message).toBe(
            'the compiler failed while compiling this program. This is a bug in the compiler: invariant broke',
        );
        expect(found.diagnostics[0]!.message).toBe(found.message);
        expect(found.cause).toBe(fault);
    });

    it('shows the hint, and not the stack, without LAMINAR_DEBUG', () => {
        const fault = new Error('invariant broke');
        const rendered = withDebug(undefined, () =>
            backendError(fault, source).render('main.lm', { color: false }),
        );
        expect(rendered).toContain('backend error [internal]');
        expect(rendered).toContain(`= help: ${hint}`);
        expect(rendered).not.toContain(fault.stack!);
    });

    it('shows the stack under LAMINAR_DEBUG', () => {
        const fault = new Error('invariant broke');
        const rendered = withDebug('1', () =>
            backendError(fault, source).render('main.lm', { color: false }),
        );
        expect(rendered).toContain(fault.stack!);
        expect(rendered).not.toContain(hint);
    });

    it('shows the same help when the sources are a registry', () => {
        const registry = new SourceRegistry([{ id: 'main', path: 'main.lm', text: source }]);
        const fault = new Error('invariant broke');
        expect(
            withDebug(undefined, () => backendError(fault, registry).render('main.lm')),
        ).toContain(`= help: ${hint}`);
        expect(withDebug('1', () => backendError(fault, registry).render('main.lm'))).toContain(
            fault.stack!,
        );
        expect(backendError(fault, registry).cause).toBe(fault);
    });

    it('does not break on a thrown value that is not an Error', () => {
        const withNull = withDebug('1', () => backendError(null, source));
        expect(withNull.message).toMatch(/: null$/);
        expect(withNull.cause).toBeNull();
        expect(withNull.render('main.lm', { color: false })).toContain('= help: ');

        const text = withDebug('1', () => backendError('plain text', source));
        expect(text.message).toMatch(/: plain text$/);
        expect(text.cause).toBe('plain text');

        const unprintable = Object.create(null) as object;
        const found = withDebug('1', () => backendError(unprintable, source));
        expect(found.message).toMatch(/: a value that has no text$/);
        expect(found.render('main.lm', { color: false })).toContain('= help: no stack');
    });

    it('keeps a BackendDiagnostic as the cause of the error made from it', () => {
        const diagnostic = new BackendDiagnostic('example', 'failed');
        const found = backendError(diagnostic, source);
        expect(found.code).toBe('example');
        expect(found.message).toBe('failed');
        expect(found.cause).toBe(diagnostic);
    });
});

describe('a fault met while checking an item', () => {
    const fault = new Error('invariant broke');
    const fail = () =>
        spyOn(Checker.prototype, 'checkGroup').mockImplementation(() => {
            throw fault;
        });

    it('is an internal type error that says it was met while checking this item', () => {
        const spy = fail();
        try {
            const error = withDebug(undefined, () => {
                try {
                    checkSource(source);
                } catch (caught) {
                    return caught;
                }
                throw Error('checking did not fail');
            }) as CompileError;
            expect(error).toBeInstanceOf(CompileError);
            expect(error.code).toBe('internal');
            expect(error.message).toBe(
                'the compiler failed while checking this item. This is a bug in the compiler: invariant broke',
            );
            expect(error.render('main.lm', { color: false })).toContain(`= help: ${hint}`);
        } finally {
            spy.mockRestore();
        }
    });

    it('shows the stack under LAMINAR_DEBUG', () => {
        const spy = fail();
        try {
            const error = withDebug('1', () => {
                try {
                    checkSource(source);
                } catch (caught) {
                    return caught;
                }
                throw Error('checking did not fail');
            }) as CompileError;
            expect(error.render('main.lm', { color: false })).toContain(fault.stack!);
            expect(error.render('main.lm', { color: false })).not.toContain(hint);
        } finally {
            spy.mockRestore();
        }
    });
});
