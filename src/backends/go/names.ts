import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import {
    NameAllocator,
    functionNames as sharedFunctionNames,
    patternSlots,
    sourceBinding,
} from '@/src/backend/names.ts';

export { patternSlots, sourceBinding };

const keywords = new Set(
    `break default func interface select case defer go map struct chan else goto package switch const fallthrough if range type continue for import return var`.split(
        ' ',
    ),
);
// Every predeclared identifier generated program code or the generated host package may
// mention. Shadowing one changes the meaning of that code; a source definition named
// `recover`, for example, must not shadow the builtin the lifecycle uses.
const builtins = new Set(
    `any append bool byte cap clear close complex copy delete float64 imag int len make max min new nil panic print println real recover rune string true false uint8 uint32 uint64 int64 float32`.split(
        ' ',
    ),
);
const runtime = new Set([
    'main',
    'init',
    'stdin',
    'printNumber',
    'printInt',
    'laminarDiv',
    'laminarRem',
    'laminarInt',
    'laminarFloor',
    'laminarCeil',
    'laminarTrunc',
    'laminarFloat',
    'laminarCode',
    'laminarChar',
    'printString',
    'formatNumber',
    'quoteDisplay',
    'displayChar',
    'displayFloat',
    'laminarRound',
    'laminarMod',
    'hostInput',
    'hostRandom',
    'hostMu',
    'hostObjects',
    'hostNext',
    'hostRegister',
    'hostLookup',
    'hostSleep',
    'hostChanNew',
    'hostChanSend',
    'hostChanRecv',
    'hostTask',
    'hostTaskWait',
    'hostTaskEnd',
    'hostTaskDetach',
    'hostRelease',
    'hostListen',
    'hostAccept',
    'hostRecv',
    'hostSend',
    'hostClose',
    'net',
    'hostWriteFile',
    'hostRandomMu',
    'hostRandomState',
    'hostKey',
    'hostKeys',
    'hostKeysOnce',
    'exec',
    'strings',
    'sync',
    'time',
    'fmt',
    'math',
    'bits',
    'strconv',
    'os',
    'bufio',
    'context',
    'environment',
    'task',
    'replacement',
    'focus',
    'write',
    'result',
]);
const generated =
    /^(?:L\d+|A\d+|v\d+|arg\d+|back\d+|Backing\d+|native\d+|result\d+|result_adapter\d+|(?:hostPrint|hostWrite|hostTaskStart|char_list|print)_[A-Za-z_0-9]+|Backing_[A-Za-z_0-9]+)$/;

export const goNameRules = { reserved: [...keywords, ...builtins, ...runtime], generated };

const capital = (name: string): string => name[0]!.toUpperCase() + name.slice(1);
const small = (name: string): string => name.slice(0, 1).toLowerCase() + name.slice(1);

/** `name` as another package can use it. One that starts with no letter gets one. */
export const exported = (name: string): string =>
    /^[A-Za-z]/.test(name) ? capital(name) : `X${name}`;

/** Go's package and function-local namespaces. */
export class GoNames extends NameAllocator {
    constructor(
        reserved: Iterable<string> = [],
        /** Whether no other package can use the names, as the ones that it can are given. */
        private readonly unexported = false,
    ) {
        super(goNameRules, reserved);
    }
    // Made small first, since a small name may be one that generated code has.
    override source(raw: string): string {
        return super.source(this.unexported ? small(raw) : raw);
    }
    override unique(base: string): string {
        return super.unique(this.unexported ? small(base) : base);
    }
}

export const functionNames = (
    program: ConcreteProgram,
    reserved: Iterable<string> = [],
    unexported = false,
) => sharedFunctionNames(program, new GoNames(reserved, unexported));
