/**
 * The runtime's throw vocabulary: the errors a running program raises, shared by the reference
 * evaluator, the TS backend runtime and the browser host adapter. No compiler imports here.
 */

export class LaminarTrap extends Error {
    readonly code: string;
    readonly source?: { file: string; span: { start: number; end: number } };
    constructor(
        code: string,
        message: string = code,
        source?: { file: string; span: { start: number; end: number } },
    ) {
        super(message);
        this.name = 'LaminarTrap';
        this.code = code;
        this.source = source;
    }
}

export class LaminarThrow extends Error {
    readonly value: unknown;
    constructor(value: unknown) {
        super('Laminar throw');
        this.name = 'LaminarThrow';
        this.value = value;
    }
}
