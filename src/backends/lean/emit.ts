import { BackendDiagnostic } from '../../core/errors.ts';
import { constructorDefinition } from '../../definition-names.ts';
import { impliesPredicate } from '../../frontend/constraints.ts';
import { decodeDeclarationIdentity, decodeDefinitionIdentity } from '../../frontend/identity.ts';
import {
    innerBlocks,
    loopParams,
    type Block,
    type Expr,
    type LinearProgram,
    type LinearType,
    type Literal,
    type Pattern,
    type Statement,
    type Var,
} from '../../linear-ir/linear-ir.ts';
import {
    linearConstructorFields,
    linearScalar,
    linearTogether,
} from '../../linear-ir/linear-types.ts';
import { isStructural, type Call, type Part, type Unit } from './recursion.ts';

function unsupported(message: string, origin: string): never {
    throw new BackendDiagnostic(
        'unsupported-lean',
        `Lean extraction does not support ${message}`,
        origin,
    );
}

function identifier(name: string, origin: string): string {
    if (!name || /[«»\r\n]/u.test(name)) unsupported('this identifier', origin);
    return `«${name}»`;
}

const indent = (text: string) => text.replace(/^/gm, '  ');
const qualified = (name: string) => `Generated.${name}`;
const application = (head: string, args: readonly string[]) => [head, ...args].join(' ');
const encoded = (text: string) => Array.from(text, (c) => c.codePointAt(0)!.toString(16)).join('_');
// Unit arguments keep nullary definitions and lambdas usable as first-class functions.
const unit = '_root_.Unit';
const dup = '(fun x => (x, x))';
const optional = (type: string) => `(_root_.Option ${type})`;

function tuple(items: readonly string[]): string {
    if (!items.length) return '()';
    if (items.length === 1) return items[0]!;
    return `(${items.join(', ')})`;
}

function product(items: readonly string[]): string {
    const last = items.at(-1) ?? unit;
    return items.slice(0, -1).reduceRight((right, left) => `(_root_.Prod ${left} ${right})`, last);
}

/** The items of a tuple, as projections of the variable that holds it. */
const projections = (value: string, count: number): string[] =>
    count === 1
        ? [value]
        : Array.from(
              { length: count },
              (_, index) => `${value}${'.2'.repeat(index)}${index < count - 1 ? '.1' : ''}`,
          );

/** An expression as an argument. */
const atom = (code: string) => (/^(?:[^\s()]+|\([^()]*\))$/.test(code) ? code : `(${code})`);
const some = (code: string) => `_root_.Option.some ${atom(code)}`;

function literal(value: Literal, origin: string): string {
    if (typeof value === 'boolean') return String(value);
    if (typeof value === 'string') {
        if (!value.length) return '""';
        const chars = Array.from(value, (char) => {
            const point = char.codePointAt(0)!;
            if (point >= 0xd800 && point <= 0xdfff)
                return unsupported('a string containing an unpaired surrogate', origin);
            return `(_root_.Char.ofNat ${point})`;
        });
        return `(_root_.String.mk [${chars.join(', ')}])`;
    }
    return unsupported('this scalar literal', origin);
}

function outcomeName(type: Extract<LinearType, { tag: 'outcome' }>): string {
    if (type.ok && type.raised) return '«$Outcome»';
    return type.ok ? '«$Success»' : '«$Failure»';
}

type SymbolIdentity = { sourceId: string; path: string[] };
type Constructor = { name: string; constructorId?: string; outcome?: 'ok' | 'raised' };

/** The type variables of a definition, and which of them its text has named so far. */
type TypeScope = {
    variables: ReadonlyMap<string, string>;
    comparable: readonly string[];
    named: Set<string>;
};
const noTypes = (): TypeScope => ({ variables: new Map(), comparable: [], named: new Set() });

const byName = (left: { name: string }, right: { name: string }) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0;

class Extraction {
    private readonly functions;
    private readonly nominalTypes;
    private readonly constructors;
    private readonly names = new Map<string, string>();
    private readonly types = new Map<string, string>();
    private readonly definitions = new Map<string, string>();
    private readonly activeTypes = new Set<string>();
    private readonly activeDefinitions = new Set<string>();
    /** The definitions whose result is in `Option`, since a call of one may not end. */
    private readonly unending = new Set<string>();
    private typeScope: TypeScope = noTypes();

    private withTypes<T>(scope: TypeScope, run: () => T): T {
        const outer = this.typeScope;
        this.typeScope = scope;
        try {
            return run();
        } finally {
            this.typeScope = outer;
        }
    }

    /** The parameters of a definition for the type variables that it names. */
    private typeParameters(named: ReadonlySet<string>): string[] {
        const names = [...this.typeScope.variables.values()].filter((name) => named.has(name));
        const comparable = this.typeScope.comparable.filter((name) => named.has(name));
        return names.length
            ? [`{${names.join(' ')} : Type}`, ...comparable.map((name) => `[_root_.BEq ${name}]`)]
            : [];
    }

    /**
     * The text of a definition. `write` gives its parameters, its result and its body. Its type
     * parameters are those that it names: Lean could not tell what a call means by any other.
     */
    define(name: string, write: () => { args: string[]; result: string; code: string }) {
        const outer = this.typeScope;
        const inner = { ...outer, named: new Set<string>() };
        const { args, result, code } = this.withTypes(inner, write);
        const parameters = args.length ? args : [`(_ : ${unit})`];
        const signature = [...parameters, result].join(' ');
        // What only the body names, a call has to give.
        const given = [...inner.named].filter(
            (type) => !new RegExp(`(?<!«)\\b${type}\\b`).test(signature),
        );
        inner.named.forEach((type) => outer.named.add(type));
        const head = `def ${application(name, [...this.typeParameters(inner.named), ...parameters])}`;
        return { text: `${head} : ${result} :=\n${indent(code)}`, given };
    }

    mayNotEnd = (id: string): boolean => this.unending.has(id);

    /** Beside the function and not under it, where Lean might take the name for a field of it. */
    helperName = (id: string, index: number): string =>
        `${this.names.get(id)!.slice(0, -1)}$loop${index}»`;

    addDefinition = (name: string, text: string) => void this.definitions.set(name, text);

    constructor(
        program: LinearProgram,
        private readonly rootSourceId: string,
        private readonly rootOrigin: string,
    ) {
        this.functions = new Map(program.functions.map((fn) => [fn.name, fn]));
        this.nominalTypes = new Map(program.nominalTypes?.map((type) => [type.name, type]));
        this.constructors = new Map(program.constructors?.map((ctor) => [ctor.id, ctor]));
        const counts = new Map<string, number>();
        for (const fn of program.functions) {
            if (!fn.definition)
                unsupported('a function without a source identity', fn.origin ?? rootOrigin);
            const instance = /~([a-f0-9]{64})$/.exec(fn.definition);
            const definition = instance ? fn.definition.slice(0, instance.index) : fn.definition;
            const base = this.name(decodeDefinitionIdentity(definition), fn.origin ?? rootOrigin);
            const count = counts.get(fn.definition) ?? 0;
            counts.set(fn.definition, count + 1);
            const suffix = [instance?.[1], count ? String(count) : undefined]
                .filter(Boolean)
                .join('_');
            this.names.set(fn.name, suffix ? `${base}.«$${suffix}»` : base);
        }
    }

    emit(root: string): string {
        this.definition(root, this.rootOrigin);
        return (
            [
                '-- Generated by Laminar. Edit the Laminar source to regenerate.',
                'set_option autoImplicit false',
                // Linear IR drops can leave unused Lean binders after ownership erasure.
                'set_option linter.unusedVariables false',
                'namespace Generated',
                ...this.types.values(),
                ...this.definitions.values(),
                'end Generated',
            ].join('\n\n') + '\n'
        );
    }

    private name(identity: SymbolIdentity | undefined, origin: string): string {
        if (!identity) unsupported('a declaration without a source identity', origin);
        const path = identity.path.map((name) => identifier(name, origin)).join('.');
        if (identity.sourceId === this.rootSourceId) return path;
        // Include the full module identity so imported declarations with equal spellings are distinct.
        return `Imports.M${encoded(identity.sourceId)}.${path}`;
    }

    type(type: LinearType | undefined, origin: string, selfType?: string): string {
        const nested = (item: LinearType) => this.type(item, origin, selfType);
        switch (type?.tag) {
            case 'tuple':
                return product(type.items.map(nested));
            case 'record':
                if (type.rest) return unsupported('open record types', origin);
                return product(type.fields.toSorted(byName).map((field) => nested(field.type)));
            case 'fn': {
                const args = type.args.length ? type.args.map(nested) : [unit];
                return `(${[...args, nested(type.result)].join(' → ')})`;
            }
            case 'variable':
                return this.typeVariable(type.id, origin);
            case 'con': {
                if ((type.name === 'Option' || type.name === 'List') && type.args.length === 1)
                    return `(_root_.${type.name} ${nested(type.args[0]!)})`;
                if (type.name === 'String') return '_root_.String';
                if (type.name === 'Bool') return '_root_.Bool';
                const identity = decodeDeclarationIdentity(type.name);
                if (!identity) return unsupported(`the value type \`${type.name}\``, origin);
                const name = this.name(identity, origin);
                if (type.name !== selfType) this.nominal(type.name, name, origin);
                const args = type.args.map(nested);
                return args.length ? `(${application(qualified(name), args)})` : qualified(name);
            }
            case 'union':
                return this.union(type, origin, selfType);
            case 'outcome': {
                const name = outcomeName(type);
                const parameters = [
                    ...(type.ok ? ['Success'] : []),
                    ...(type.raised ? ['Failure'] : []),
                ];
                if (!parameters.length) return unsupported('an outcome without branches', origin);
                if (!this.types.has(name)) {
                    const result = application(qualified(name), parameters);
                    this.types.set(
                        name,
                        [
                            `inductive ${name} (${parameters.join(' ')} : Type) where`,
                            ...(type.ok ? [`  | ok : Success → ${result}`] : []),
                            ...(type.raised ? [`  | raised : Failure → ${result}`] : []),
                        ].join('\n'),
                    );
                }
                const payloads = [type.ok, type.raised].flatMap((fields) =>
                    fields ? [nested(linearTogether(fields))] : [],
                );
                return `(${application(qualified(name), payloads)})`;
            }
            default:
                return unsupported('this value type', origin);
        }
    }

    private typeVariable(id: string, origin: string): string {
        const name = this.typeScope.variables.get(id);
        if (!name) return unsupported('a free type variable', origin);
        this.typeScope.named.add(name);
        return name;
    }

    private union(
        type: Extract<LinearType, { tag: 'union' }>,
        origin: string,
        selfType?: string,
    ): string {
        const { row } = type;
        if (row.tag !== 'record' || row.rest) return unsupported('open union types', origin);
        const cases = row.fields.toSorted(byName).map(({ name, type }) => {
            if (type.tag !== 'tuple')
                return unsupported('a union case without a tuple payload', origin);
            return { name, fields: type.items };
        });
        // A generic inductive is shared by rows with the same labels and constructor arities.
        const name = `«$Union${cases.map((c) => `_${encoded(c.name)}n${c.fields.length}`).join('')}»`;
        const fields = cases.flatMap((c) => c.fields);
        const parameters = fields.map((_, index) => `P${index}`);
        if (!this.types.has(name)) {
            const result = application(qualified(name), parameters);
            let offset = 0;
            const constructors = cases.map((c) => {
                const args = parameters.slice(offset, offset + c.fields.length);
                offset += c.fields.length;
                return `  | ${identifier(c.name, origin)} : ${[...args, result].join(' → ')}`;
            });
            const binders = parameters.length ? ` (${parameters.join(' ')} : Type)` : '';
            this.types.set(name, [`inductive ${name}${binders} where`, ...constructors].join('\n'));
        }
        const args = fields.map((field) => this.type(field, origin, selfType));
        return args.length ? `(${application(qualified(name), args)})` : qualified(name);
    }

    private nominal(id: string, name: string, origin: string) {
        if (this.types.has(id)) return;
        if (this.activeTypes.has(id)) unsupported('mutually recursive types', origin);
        const type = this.nominalTypes.get(id);
        if (
            !type ||
            type.linear ||
            (type.opaque && (type.cases.length !== 1 || type.cases[0] !== id)) ||
            type.resource ||
            !type.cases.length
        )
            unsupported('this nominal type', origin);
        this.activeTypes.add(id);
        const parameters = Array.from({ length: type.parameters }, (_, n) => `T${n}`);
        const result = application(qualified(name), parameters);
        const cases = type.cases.map((tag) => {
            const signature = this.constructors.get(constructorDefinition(id, tag))?.signature;
            if (signature?.result.tag !== 'con')
                unsupported('a constructor without a signature', origin);
            const variables = new Map(
                signature.result.args.map((arg, n) => {
                    if (arg.tag !== 'variable' || !parameters[n])
                        unsupported('a constructor with specialized type arguments', origin);
                    return [arg.id, parameters[n]!];
                }),
            );
            const fields = this.withTypes({ ...noTypes(), variables }, () =>
                signature.args.map((field) => this.type(field, origin, id)),
            );
            const label = this.constructorLabel(id, tag, origin);
            return `  | ${label} : ${[...fields, result].join(' → ')}`;
        });
        this.activeTypes.delete(id);
        const binders = parameters.length ? ` (${parameters.join(' ')} : Type)` : '';
        this.types.set(id, [`inductive ${name}${binders} where`, ...cases].join('\n'));
    }

    private constructorLabel(id: string, tag: string, origin: string): string {
        // A nominal wrapper's internal tag embeds the full source identity.
        return identifier(id === tag ? 'mk' : tag, origin);
    }

    constructorApplication(
        constructor: Constructor,
        type: LinearType | undefined,
        items: (fields: LinearType[]) => string[],
        origin: string,
    ): string {
        const renderedType = this.type(type, origin);
        if (type?.tag === 'outcome' && constructor.outcome) {
            const fields = type[constructor.outcome];
            if (!fields) return unsupported('an unreachable outcome constructor', origin);
            const payload = items(fields);
            return application(`${qualified(outcomeName(type))}.${constructor.outcome}`, [
                payload.length === 1 ? atom(payload[0]!) : tuple(payload),
            ]);
        }
        const fields =
            type &&
            constructor.constructorId &&
            linearConstructorFields(
                type,
                constructor.name,
                constructor.constructorId,
                this.constructors,
            );
        if (!fields) return unsupported('a constructor without a signature', origin);
        if (type?.tag === 'con' && type.name === 'Option') {
            const name = constructor.name === 'Some' ? 'some' : 'none';
            return application(`_root_.Option.${name}`, items(fields));
        }
        if (type?.tag === 'con' && type.name === 'List')
            return application(`_root_.List.${constructor.name}`, items(fields));
        // A union's type may be an application. Its constructors are in the head's namespace.
        const head = renderedType.startsWith('(')
            ? renderedType.slice(1).split(' ')[0]!
            : renderedType;
        const label = this.constructorLabel(
            type?.tag === 'con' ? type.name : '',
            constructor.name,
            origin,
        );
        return application(`${head}.${label}`, items(fields));
    }

    isSingleConstructor(type: LinearType | undefined, name: string): boolean {
        if (type?.tag !== 'con') return false;
        const cases = this.nominalTypes.get(type.name)?.cases;
        return cases?.length === 1 && cases[0] === name;
    }

    global(id: string, type: LinearType | undefined, origin: string, caller: string): string {
        if (id === 'dup') return dup;
        if (
            id === '==' &&
            type?.tag === 'fn' &&
            type.args.length === 2 &&
            type.args.every(
                (arg) => arg.tag === 'variable' || (arg.tag === 'con' && arg.name === 'String'),
            )
        )
            return `(_root_.BEq.beq : ${this.type(type, origin)})`;
        if (!this.functions.has(id)) return unsupported(`the native \`${id}\``, origin);
        this.type(type, origin);
        return this.definition(id, origin, caller);
    }

    private definition(id: string, origin: string, caller?: string): string {
        const fn = this.functions.get(id)!;
        const name = this.names.get(id)!;
        if (id === caller || this.definitions.has(id)) return qualified(name);
        if (this.activeDefinitions.has(id)) unsupported('mutually recursive functions', origin);
        const at = fn.origin ?? origin;
        const signature = fn.signature ?? unsupported('a function without a signature', at);
        this.activeDefinitions.add(id);
        const variables = new Map(
            fn.generics?.quantified.map((variable, n) => [variable, `T${n}`]),
        );
        const generics = [...variables.values()];
        const comparable = (fn.generics?.bounds ?? [])
            .filter((bound) => impliesPredicate(bound.predicate, 'Comparable'))
            .map(({ parameter }) => generics[parameter]!);
        const frame = new Frame(this, id, fn.body);
        const group = new Group();
        const text = this.withTypes({ variables, comparable, named: new Set() }, () =>
            group.settle(
                () => {
                    const unit = { params: fn.params.length };
                    const body = new FunctionBody(this, frame, group, unit);
                    frame.root = unit;
                    return this.define(name, () => {
                        const values = new Map<string, string>();
                        const args = fn.params.map((param, index) =>
                            body.parameter(param, values, at, { param: index, smaller: false }),
                        );
                        const code = body.block(fn.body, values, at, signature.result, group.lazy);
                        return { args, result: body.result(signature.result, at), code };
                    }).text;
                },
                () => frame.mayNotEnd(fn.body, group),
            ),
        );
        this.activeDefinitions.delete(id);
        if (group.lazy) this.unending.add(id);
        this.definitions.set(id, text);
        return qualified(name);
    }
}

type Loop = Expr & { op: 'loop' };
/** What calls the helper of a loop, and whether that gives an `Option`. */
type Helper = { head: string; unit: Unit; lazy: boolean };

/**
 * Definitions that call each other: a function and the helpers of the loops that call it, or the
 * helper of any other loop alone. They are emitted as if they end. Where that turns out not to be
 * plain to see, they are emitted again, with their results in `Option`.
 */
class Group {
    calls: Call[] = [];
    helpers: string[] = [];
    lazy = false;

    settle(emit: () => string, mayNotEnd: () => boolean): string {
        const first = emit();
        const structural = isStructural(this.calls);
        const text = () => {
            const ending = structural ? '' : '\npartial_fixpoint';
            const all = [...this.helpers, main].map((definition) => definition + ending);
            return all.length === 1 ? all[0]! : ['mutual', ...all, 'end'].join('\n\n');
        };
        let main = first;
        if (structural && !mayNotEnd()) return text();
        this.calls = [];
        this.helpers = [];
        this.lazy = true;
        main = emit();
        return text();
    }
}

/** What the definitions made for one function share. A variable is bound once in a function. */
class Frame {
    /** The definition that a variable stands for. */
    readonly globals = new Map<string, string>();
    /** The helpers of loops that do not call the function. */
    readonly helpers = new Map<Loop, Helper>();
    private readonly indices = new Map<Loop, number>();
    /** Whether the function names itself. */
    readonly recursive: boolean;
    /** The function itself, as the target of a call. */
    root: Unit | undefined;

    constructor(
        private readonly extraction: Extraction,
        readonly definition: string,
        body: Block,
    ) {
        this.findGlobals(body);
        this.recursive = this.recurs(body);
    }

    private findGlobals(block: Block): void {
        for (const statement of block.statements) {
            if (statement.op === 'drop') continue;
            const { pattern, value } = statement;
            if (value.op === 'global' && pattern.kind === 'bind')
                this.globals.set(pattern.var.id, value.name);
            const copied =
                value.op === 'use' || value.op === 'view'
                    ? value.value
                    : value.op === 'call' && this.globals.get(value.callee.id) === 'dup'
                      ? value.args[0]!
                      : undefined;
            const name = copied && this.globals.get(copied.id);
            if (name)
                for (const item of pattern.kind === 'tuple' ? pattern.items : [pattern])
                    if (item.kind === 'bind') this.globals.set(item.var.id, name);
            innerBlocks(value).forEach(({ body }) => this.findGlobals(body));
        }
    }

    helperName(loop: Loop): string {
        const index = this.indices.get(loop) ?? this.indices.size + 1;
        this.indices.set(loop, index);
        return this.extraction.helperName(this.definition, index);
    }

    /** Whether a block names the function that it is in. */
    recurs(block: Block): boolean {
        return block.statements.some(
            (statement) =>
                statement.op === 'let' &&
                ((statement.value.op === 'global' && statement.value.name === this.definition) ||
                    innerBlocks(statement.value).some(({ body }) => this.recurs(body))),
        );
    }

    /** Whether running a block may not end, leaving out what a function that it makes would do. */
    mayNotEnd(block: Block, group: Group): boolean {
        return block.statements.some(
            (statement) => statement.op === 'let' && this.exprMayNotEnd(statement.value, group),
        );
    }

    exprMayNotEnd(expr: Expr, group: Group): boolean {
        switch (expr.op) {
            case 'call': {
                const name = this.globals.get(expr.callee.id);
                if (name === undefined) return false;
                return name === this.definition ? group.lazy : this.extraction.mayNotEnd(name);
            }
            case 'match':
                return expr.arms.some((arm) => this.mayNotEnd(arm.body, group));
            case 'loop':
                return (
                    this.helpers.get(expr)?.lazy ?? (group.lazy || this.mayNotEnd(expr.body, group))
                );
            default:
                return false;
        }
    }
}

/** A value whose parts are at hand, so that nothing has to be built to take it apart. */
type Known = { type?: LinearType } & (
    | { code: string; items?: undefined; outcome?: undefined }
    | { items: Known[]; outcome?: 'ok' | 'raised' }
);
type Finish = (result: Known, lines: string[]) => string;

/** Whether a statement only puts together what is already there. */
const assembles = (statement: Statement) =>
    statement.op === 'drop' ||
    (statement.pattern.kind === 'bind' &&
        (statement.value.op === 'tuple' ||
            statement.value.op === 'use' ||
            (statement.value.op === 'constant' && typeof statement.value.value === 'boolean') ||
            (statement.value.op === 'construct' && !!statement.value.outcome)));

class FunctionBody {
    private nextName = 0;

    constructor(
        private readonly extraction: Extraction,
        private readonly frame: Frame,
        private readonly group: Group,
        private readonly unit: Unit,
    ) {}

    /** What the names of this definition are of its parameters. */
    private readonly parts = new Map<string, Part>();

    private fresh(): string {
        return `v${this.nextName++}`;
    }

    private bind(variable: Var, values: Map<string, string>, name = this.fresh()): string {
        values.set(variable.id, name);
        return name;
    }

    parameter(variable: Var, values: Map<string, string>, origin: string, part?: Part): string {
        const name = this.bind(variable, values);
        if (part) this.parts.set(name, part);
        return `(${name} : ${this.extraction.type(variable.type, origin)})`;
    }

    /** The type of what the definition gives. */
    result(type: LinearType | undefined, origin: string): string {
        const result = this.extraction.type(type, origin);
        return this.group.lazy ? optional(result) : result;
    }

    private mayNotEnd(expr: Expr): boolean {
        return this.group.lazy && this.frame.exprMayNotEnd(expr, this.group);
    }

    private call(to: Unit, args: readonly string[]): void {
        this.group.calls.push({
            from: this.unit,
            to,
            args: args.map((arg) => this.parts.get(arg)),
        });
    }

    private pattern(
        pattern: Pattern,
        type: LinearType | undefined,
        values: Map<string, string>,
        origin: string,
        binding: boolean,
        part?: Part,
    ): string {
        const inside = part && { ...part, smaller: true };
        const nested = (item: Pattern, field?: LinearType) =>
            this.pattern(item, field, values, origin, binding, inside);
        switch (pattern.kind) {
            case 'bind': {
                const name = this.bind(pattern.var, values);
                if (part) this.parts.set(name, part);
                return name;
            }
            case 'tuple':
                return tuple(
                    pattern.items.map((item, index) =>
                        nested(item, type?.tag === 'tuple' ? type.items[index] : undefined),
                    ),
                );
            case 'record':
                if (pattern.rest || type?.tag !== 'record' || type.rest)
                    return unsupported('open record patterns', origin);
                return tuple(
                    type.fields.toSorted(byName).map((field) => {
                        const item = pattern.fields.find((item) => item.name === field.name);
                        if (!item) return unsupported('this record pattern', origin);
                        return nested(item.pattern, field.type);
                    }),
                );
            case 'construct': {
                if (binding && !this.extraction.isSingleConstructor(type, pattern.name))
                    return unsupported('refutable let patterns', origin);
                const code = this.extraction.constructorApplication(
                    pattern,
                    type,
                    (fields) => pattern.items.map((item, index) => nested(item, fields[index])),
                    origin,
                );
                return code.includes(' ') ? `(${code})` : code;
            }
            case 'literal':
                if (binding) return unsupported('refutable let patterns', origin);
                if (typeof pattern.value === 'string')
                    return unsupported('string literal patterns', origin);
                return literal(pattern.value, origin);
        }
    }

    /** `lazy` asks for the result in `Option`, as a block that may not end gives it. */
    block(
        block: Block,
        outer: ReadonlyMap<string, string>,
        origin: string,
        expected = block.result.type,
        lazy = false,
    ): string {
        const values = new Map(outer);
        const lines: string[] = [];
        const last = block.statements.findLast((statement) => statement.op === 'let');
        for (const statement of block.statements) {
            if (statement.op === 'drop') continue;
            const at = statement.origin ?? origin;
            const { value, pattern } = statement;
            if (
                statement === last &&
                pattern.kind === 'bind' &&
                pattern.var.id === block.result.id
            ) {
                this.escape(block.result, at);
                const code = this.expression(value, values, at, expected);
                if (!lazy || this.mayNotEnd(value)) return [...lines, code].join('\n');
                if (!code.includes('\n')) return [...lines, some(code)].join('\n');
            }
            this.statement(statement, values, lines, at);
        }
        const result = this.argument(block.result, values, origin, expected);
        return [...lines, lazy ? some(result) : result].join('\n');
    }

    private statement(
        { value, pattern }: Statement & { op: 'let' },
        values: Map<string, string>,
        lines: string[],
        at: string,
    ): void {
        // A copy duplicates an immutable Lean value. Alias its two results so Lean still
        // sees the original constructor field when it checks a recursive call. In a function that
        // makes one, a copy that is taken apart is matched as the original too.
        if (
            (value.op === 'view' ||
                (value.op === 'call' && this.read(value.callee, values, at) === dup)) &&
            pattern.kind === 'tuple' &&
            (pattern.items.every((item) => item.kind === 'bind') || this.frame.recursive)
        ) {
            const from = value.op === 'view' ? value.value : value.args[0]!;
            const copied = this.read(from, values, at);
            const part = this.parts.get(copied);
            for (const item of pattern.items)
                if (item.kind === 'bind') this.bind(item.var, values, copied);
                else {
                    const binder = this.pattern(item, from.type, values, at, true, part);
                    lines.push(`let ${binder} := ${copied}`);
                }
            return;
        }
        const type = pattern.kind === 'bind' ? pattern.var.type : value.type;
        // Another name for a definition is no use of it as a value.
        if (
            pattern.kind === 'bind' &&
            value.op === 'use' &&
            this.frame.globals.has(value.value.id)
        ) {
            this.bind(pattern.var, values, this.read(value.value, values, at));
            return;
        }
        const expr = this.expression(value, values, at, type);
        // Keep scrutinees and constructor fields visible to structural recursion.
        if (pattern.kind === 'bind' && (value.op === 'use' || value.op === 'global')) {
            this.bind(pattern.var, values, expr);
            return;
        }
        const typed = () => this.extraction.type(type, at);
        if (this.mayNotEnd(value)) {
            // The type is for a `match`, whose arms do not all say what they give.
            const run = value.op === 'match' ? `(${expr} : ${optional(typed())})` : atom(expr);
            const name = pattern.kind === 'bind' ? this.bind(pattern.var, values) : this.fresh();
            lines.push(`${run} >>= fun (${name} : ${typed()}) =>`);
            if (pattern.kind !== 'bind') this.takeApart(pattern, name, type, values, lines, at);
            return;
        }
        // Use projections for match joins so Lean can unfold recursive equations
        // without having to eliminate an additional product match.
        if (
            value.op === 'match' &&
            pattern.kind === 'tuple' &&
            pattern.items.length > 1 &&
            pattern.items.every((item) => item.kind === 'bind')
        ) {
            const product = this.fresh();
            lines.push(`let ${product} : ${typed()} :=\n${indent(expr)}`);
            this.takeApart(pattern, product, type, values, lines, at);
            return;
        }
        const binder = this.pattern(pattern, type, values, at, true, this.parts.get(expr));
        const annotation = pattern.kind === 'bind' ? ` : ${typed()}` : '';
        lines.push(
            expr.includes('\n')
                ? `let ${binder}${annotation} :=\n${indent(expr)}`
                : `let ${binder}${annotation} := ${expr}`,
        );
    }

    /** Binds what a pattern names in the variable `name`. */
    private takeApart(
        pattern: Pattern,
        name: string,
        type: LinearType | undefined,
        values: Map<string, string>,
        lines: string[],
        origin: string,
    ): void {
        if (pattern.kind === 'tuple' && pattern.items.every((item) => item.kind === 'bind')) {
            const items = projections(name, pattern.items.length);
            pattern.items.forEach((item, index) => this.bind(item.var, values, items[index]));
        } else lines.push(`let ${this.pattern(pattern, type, values, origin, true)} := ${name}`);
    }

    /**
     * A block whose result goes to `finish`, which is written where the parts of that result are
     * known: in each arm of a `match` that ends the block. So a call that `finish` makes is given
     * what the arm matched, and Lean sees that it is smaller.
     */
    private tail(
        block: Block,
        outer: ReadonlyMap<string, string>,
        origin: string,
        finish: Finish,
    ): string {
        const values = new Map(outer);
        const lines: string[] = [];
        const rest = block.statements.findLastIndex((statement) => !assembles(statement)) + 1;
        const before = block.statements.slice(0, rest);
        const after = block.statements.slice(rest);
        const ending = before.at(-1);
        const split =
            ending?.op === 'let' &&
            ending.value.op === 'match' &&
            (ending.pattern.kind === 'bind' || ending.pattern.kind === 'tuple')
                ? { pattern: ending.pattern, match: ending.value, at: ending.origin ?? origin }
                : undefined;
        for (const statement of split ? before.slice(0, -1) : before)
            if (statement.op === 'let')
                this.statement(statement, values, lines, statement.origin ?? origin);
        const conclude = (inner: Map<string, string>, known: Map<string, Known>, out: string[]) =>
            finish(this.assemble(after, block.result, inner, known, origin), out);
        if (!split) return conclude(values, new Map(), lines);
        const { pattern, match, at } = split;
        const cases = this.arms(match, values, at, (body, inner) =>
            this.tail(body, inner, at, (result, out) => {
                const known = new Map<string, Known>();
                const names = new Map(values);
                this.hold(pattern, result, names, known, out, at);
                return conclude(names, known, out);
            }),
        );
        return [...lines, ...cases].join('\n');
    }

    /** What a pattern binds of a value whose parts may be known. */
    private hold(
        pattern: Pattern,
        value: Known,
        values: Map<string, string>,
        known: Map<string, Known>,
        lines: string[],
        origin: string,
    ): void {
        if (pattern.kind === 'bind') known.set(pattern.var.id, value);
        else if (pattern.kind === 'tuple' && value.items)
            pattern.items.forEach((item, index) =>
                this.hold(item, value.items[index]!, values, known, lines, origin),
            );
        else {
            const binder = this.pattern(pattern, value.type, values, origin, true);
            lines.push(`let ${binder} := ${this.code(value, value.type, origin)}`);
        }
    }

    private assemble(
        statements: readonly Statement[],
        result: Var,
        values: ReadonlyMap<string, string>,
        known: Map<string, Known>,
        origin: string,
    ): Known {
        const look = (variable: Var): Known => {
            const held = known.get(variable.id);
            if (held) return held;
            this.escape(variable, origin);
            return { code: this.read(variable, values, origin), type: variable.type };
        };
        for (const statement of statements) {
            if (statement.op === 'drop' || statement.pattern.kind !== 'bind') continue;
            const { value } = statement;
            const { type } = value;
            const { id } = statement.pattern.var;
            if (value.op === 'constant')
                known.set(id, { code: literal(value.value, statement.origin ?? origin), type });
            else if (value.op === 'use') known.set(id, look(value.value));
            else if (value.op === 'tuple') known.set(id, { items: value.items.map(look), type });
            else if (value.op === 'construct' && value.outcome)
                known.set(id, { items: value.items.map(look), outcome: value.outcome, type });
        }
        return look(result);
    }

    private code(value: Known, expected: LinearType | undefined, origin: string): string {
        if (!value.items) return this.widen(value.code, value.type, expected, origin);
        const items = (fields: readonly LinearType[]) =>
            value.items.map((item, index) => this.code(item, fields[index], origin));
        if (value.outcome)
            return this.extraction.constructorApplication(
                { name: value.outcome, outcome: value.outcome },
                expected,
                items,
                origin,
            );
        return expected?.tag === 'tuple'
            ? tuple(items(expected.items))
            : unsupported('this value conversion', origin);
    }

    /** The several values that one stands for, each as it is expected. */
    private several(
        value: Known,
        expected: LinearType[],
        lines: string[],
        origin: string,
    ): string[] {
        if (value.items && !value.outcome && expected.length !== 1)
            return value.items.map((item, index) => this.code(item, expected[index], origin));
        const code = this.code(value, linearTogether(expected), origin);
        if (expected.length < 2) return expected.map(() => code);
        const name = this.fresh();
        const type = this.extraction.type(linearTogether(expected), origin);
        lines.push(`let ${name} : ${type} := ${code}`);
        return projections(name, expected.length);
    }

    /**
     * The helper of a loop: a definition that takes what a pass is given, and calls itself with what
     * the pass gives the next.
     */
    private helper(loop: Loop, origin: string): Helper {
        const done = this.frame.helpers.get(loop);
        if (done) return done;
        const name = this.frame.helperName(loop);
        const unit = { params: loopParams(loop).length };
        const emit = (group: Group): string => {
            const body = new FunctionBody(this.extraction, this.frame, group, unit);
            const { text, given } = this.extraction.define(name, () =>
                body.loop(loop, qualified(name), origin),
            );
            if (!given.length) return text;
            head = application(
                qualified(name),
                given.map((type) => `(${type} := ${type})`),
            );
            return text.replaceAll(`${qualified(name)} `, `${head} `);
        };
        let head = qualified(name);
        if (this.frame.recurs(loop.body)) {
            this.group.helpers.push(emit(this.group));
            return { head, unit, lazy: this.group.lazy };
        }
        const group = new Group();
        const text = group.settle(
            () => emit(group),
            () => this.frame.mayNotEnd(loop.body, group),
        );
        this.extraction.addDefinition(name, text);
        const helper = { head, unit, lazy: group.lazy };
        this.frame.helpers.set(loop, helper);
        return helper;
    }

    private loop(
        loop: Loop,
        head: string,
        origin: string,
    ): { args: string[]; result: string; code: string } {
        const { each } = loop;
        const { lazy } = this.group;
        const values = new Map<string, string>();
        const list = each && this.fresh();
        const args = [
            ...(list ? [`(${list} : ${this.extraction.type(each.list.type, origin)})`] : []),
            ...loop.params.map((param, index) =>
                this.parameter(param, values, origin, {
                    param: index + (each ? 1 : 0),
                    smaller: false,
                }),
            ),
        ];
        const state = loop.params.map((param) => param.type!);
        // With `each`, whether the list of the elements comes back.
        const back = each && !each.reads;
        const listType = back ? [each.list.type!] : [];
        const elementType = back ? [each.element.type!] : [];
        const outcome = (branch: 'ok' | 'raised', items: string[]): string => {
            if (!loop.throws) return lazy ? some(tuple(items)) : tuple(items);
            const code = this.extraction.constructorApplication(
                { name: branch, outcome: branch },
                loop.type,
                () => items,
                origin,
            );
            return lazy ? some(code) : code;
        };
        const give = (lines: string[], code: string) => [...lines, code].join('\n');
        const cons = (element: string, rest: string) =>
            `_root_.List.cons ${atom(element)} ${atom(rest)}`;

        /** The next pass, over what is left of the list. */
        const next = (left: string | undefined, element: string[], given: string[]): string => {
            const passed = [...(left ? [left] : []), ...given];
            this.call(this.unit, passed);
            const call = application(head, passed.length ? passed.map(atom) : ['()']);
            if (!back) return call;
            const type = this.extraction.type(loop.type, origin);
            const name = this.fresh();
            const run = lazy
                ? `${call} >>= fun (${name} : ${type}) =>`
                : `let ${name} : ${type} := ${call}`;
            const put = (value: string, at: number, count: number) =>
                projections(value, count).map((item, index) =>
                    index === at ? cons(element[0]!, item) : item,
                );
            if (loop.type?.tag !== 'outcome')
                return give([run], outcome('ok', put(name, 0, 1 + state.length)));
            const branches = (['ok', 'raised'] as const).flatMap((branch) => {
                const fields = loop.type?.tag === 'outcome' && loop.type[branch];
                if (!fields) return [];
                const payload = this.fresh();
                const pattern = `${qualified(this.outcome(loop.type))}.${branch} ${payload}`;
                const items = put(payload, branch === 'ok' ? 0 : 1, fields.length);
                return [`| ${pattern} =>\n${indent(outcome(branch, items))}`];
            });
            return give([run, `match ${name} with`], branches.join('\n'));
        };
        const finish =
            (left: string | undefined): Finish =>
            (result, lines) => {
                const passed = (value: Known): string => {
                    const [again, ...rest] = this.several(
                        value,
                        [linearScalar('Bool'), ...elementType, ...state],
                        lines,
                        origin,
                    );
                    const element = rest.slice(0, elementType.length);
                    const given = rest.slice(elementType.length);
                    const stop = () =>
                        outcome('ok', [...(back ? [cons(element[0]!, left!)] : []), ...given]);
                    if (again === 'true') return next(left, element, given);
                    if (again === 'false') return stop();
                    return [
                        `match ${again} with`,
                        `| true =>\n${indent(next(left, element, given))}`,
                        `| false =>\n${indent(stop())}`,
                    ].join('\n');
                };
                const raised = (value: Known, fields: LinearType[]): string => {
                    const [error, ...rest] = this.several(value, fields, lines, origin);
                    return outcome('raised', [
                        error!,
                        ...(back ? [cons(rest[0]!, left!), ...rest.slice(1)] : rest),
                    ]);
                };
                if (!loop.throws) return give(lines, passed(result));
                const declared = loop.type?.tag === 'outcome' ? loop.type.raised : undefined;
                if (!declared) return unsupported('a loop without an outcome', origin);
                const errors = [
                    declared[0]!,
                    ...elementType,
                    ...declared.slice(1 + listType.length),
                ];
                if (result.outcome) {
                    const items = { items: result.items, type: undefined };
                    // `several` takes one value as itself.
                    const value = result.items.length === 1 ? result.items[0]! : items;
                    return give(
                        lines,
                        result.outcome === 'ok' ? passed(value) : raised(value, errors),
                    );
                }
                const { type } = result;
                if (type?.tag !== 'outcome' || result.items)
                    return unsupported('a pass without an outcome', origin);
                const before = lines.splice(0);
                const cases = (['ok', 'raised'] as const).flatMap((branch) => {
                    const fields = type[branch];
                    if (!fields) return [];
                    const payload = this.fresh();
                    const value = { code: payload, type: linearTogether(fields) };
                    const code = branch === 'ok' ? passed(value) : raised(value, errors);
                    const pattern = `${qualified(this.outcome(type))}.${branch} ${payload}`;
                    return [`| ${pattern} =>\n${indent(give(lines.splice(0), code))}`];
                });
                return give(before, [`match ${result.code} with`, ...cases].join('\n'));
            };

        let code: string;
        if (each) {
            const inner = new Map(values);
            const element = this.bind(each.element, inner);
            const left = this.fresh();
            for (const name of [element, left]) this.parts.set(name, { param: 0, smaller: true });
            const none = [
                ...(back ? ['_root_.List.nil'] : []),
                ...loop.params.map((param) => this.read(param, values, origin)),
            ];
            code = [
                `match ${list} with`,
                `| _root_.List.nil =>\n${indent(outcome('ok', none))}`,
                `| (_root_.List.cons ${element} ${left}) =>`,
                indent(this.tail(loop.body, inner, origin, finish(left))),
            ].join('\n');
        } else code = this.tail(loop.body, values, origin, finish(undefined));
        return { args, result: this.result(loop.type, origin), code };
    }

    private outcome(type: LinearType | undefined): string {
        return type?.tag === 'outcome' ? outcomeName(type) : '';
    }

    /** A definition used as a value: a call of it is then not seen here. */
    private escape(variable: Var, origin: string): void {
        const name = this.frame.globals.get(variable.id);
        if (name === undefined) return;
        const recurs = name === this.frame.definition;
        if (recurs) this.call(this.frame.root!, []);
        if (recurs ? this.group.lazy : this.extraction.mayNotEnd(name))
            this.refuseLazyValue(origin);
    }

    private refuseLazyValue(origin: string): never {
        return unsupported('a function value whose call Lean cannot see to end', origin);
    }

    private argument(
        variable: Var,
        values: ReadonlyMap<string, string>,
        origin: string,
        target: LinearType | undefined = variable.type,
    ): string {
        this.escape(variable, origin);
        return this.widen(this.read(variable, values, origin), variable.type, target, origin);
    }

    private read(variable: Var, values: ReadonlyMap<string, string>, origin: string): string {
        return values.get(variable.id) ?? unsupported('an unbound variable', origin);
    }

    private widen(
        value: string,
        actual: LinearType | undefined,
        expected: LinearType | undefined,
        origin: string,
    ): string {
        const from = this.extraction.type(actual, origin);
        const to = this.extraction.type(expected, origin);
        if (from === to) return value;

        const fresh = (fields: LinearType[]) => fields.map(() => this.fresh());
        const adapt = (names: string[], fields: LinearType[], target: LinearType[]) =>
            names.map((name, index) => this.widen(name, fields[index], target[index], origin));
        const constructors: { constructor: Constructor; fields: LinearType[] }[] = [];
        if (actual?.tag === 'outcome' && expected?.tag === 'outcome') {
            for (const outcome of ['ok', 'raised'] as const) {
                const fields = actual[outcome];
                if (fields) constructors.push({ constructor: { name: outcome, outcome }, fields });
            }
        } else if (
            actual?.tag === 'union' &&
            actual.row.tag === 'record' &&
            expected?.tag === 'union'
        ) {
            for (const { name, type } of actual.row.fields) {
                if (type.tag !== 'tuple')
                    return unsupported('a union case without a tuple payload', origin);
                constructors.push({
                    constructor: { name, constructorId: `variant/${name}` },
                    fields: type.items,
                });
            }
        } else if (actual?.tag === 'tuple' && expected?.tag === 'tuple') {
            const names = fresh(actual.items);
            const result = tuple(adapt(names, actual.items, expected.items));
            return `(match ${value} with\n| ${tuple(names)} => ${result})`;
        } else {
            return unsupported('this value conversion', origin);
        }

        const cases = constructors.map(({ constructor, fields }) => {
            const names = fresh(fields);
            const pattern = this.extraction.constructorApplication(
                constructor,
                actual,
                () => names,
                origin,
            );
            const result = this.extraction.constructorApplication(
                constructor,
                expected,
                (target) => adapt(names, fields, target),
                origin,
            );
            return `| ${pattern} =>\n${indent(result)}`;
        });
        // The annotation fixes generic constructor parameters absent from the selected branch.
        return [`(show ${to} from match ${value} with`, ...cases, ')'].join('\n');
    }

    private arms(
        match: Expr & { op: 'match' },
        values: ReadonlyMap<string, string>,
        origin: string,
        emit: (body: Block, values: Map<string, string>) => string,
    ): string[] {
        const scrutinee = this.read(match.value, values, origin);
        const cases = match.arms.map((arm) => {
            const inner = new Map(values);
            const pattern = this.pattern(
                arm.pattern,
                match.value.type,
                inner,
                origin,
                false,
                this.parts.get(scrutinee),
            );
            return `| ${pattern} =>\n${indent(emit(arm.body, inner))}`;
        });
        return [`match ${scrutinee} with`, ...cases];
    }

    private expression(
        expr: Expr,
        values: ReadonlyMap<string, string>,
        origin: string,
        expected = expr.type,
    ): string {
        const read = (variable: Var) => this.read(variable, values, origin);
        const arg = (variable: Var, target?: LinearType) =>
            this.argument(variable, values, origin, target);
        const widen = (value: string) => this.widen(value, expr.type, expected, origin);
        /** A call of a definition, whose result may be in `Option`. */
        const called = (value: string): string => {
            if (!this.mayNotEnd(expr)) return widen(value);
            const type = this.extraction.type(expr.type, origin);
            if (type === this.extraction.type(expected, origin)) return value;
            const result = this.fresh();
            return `${value} >>= fun (${result} : ${type}) =>\n${some(widen(result))}`;
        };
        if (expr.op === 'trap') return unsupported('a reachable trap', origin);
        switch (expr.op) {
            case 'global':
                return widen(
                    this.extraction.global(expr.name, expr.type, origin, this.frame.definition),
                );
            case 'constant':
                // A number is refused by its type, which says more than the literal.
                if (typeof expr.value === 'bigint' || typeof expr.value === 'number')
                    this.extraction.type(expr.type, origin);
                return widen(literal(expr.value, origin));
            case 'use':
                return arg(expr.value, expected);
            case 'tuple':
                return expected?.tag === 'tuple'
                    ? tuple(expr.items.map((item, index) => arg(item, expected.items[index])))
                    : widen(tuple(expr.items.map(read)));
            case 'record':
                if (expr.rest || expected?.tag !== 'record' || expected.rest)
                    return unsupported('open record expressions', origin);
                return tuple(
                    expected.fields.toSorted(byName).map(({ name, type }) => {
                        const field = expr.fields.find((item) => item.name === name);
                        if (!field) return unsupported('this record expression', origin);
                        return arg(field.value, type);
                    }),
                );
            case 'construct':
                return this.extraction.constructorApplication(
                    expr,
                    expected,
                    (fields) => expr.items.map((item, index) => arg(item, fields[index])),
                    origin,
                );
            case 'call': {
                const signature = expr.callee.type;
                if (signature?.tag !== 'fn')
                    return unsupported('a call without a signature', origin);
                const args = expr.args.length
                    ? expr.args.map((item, index) => arg(item, signature.args[index]))
                    : ['()'];
                const callee = read(expr.callee);
                if (this.frame.globals.get(expr.callee.id) === this.frame.definition)
                    this.call(this.frame.root!, args);
                return called(
                    callee === dup ? tuple([args[0]!, args[0]!]) : application(callee, args),
                );
            }
            case 'lambda': {
                if (expr.type?.tag !== 'fn')
                    return unsupported('a lambda without a signature', origin);
                if (this.group.lazy && this.frame.mayNotEnd(expr.body, this.group))
                    this.refuseLazyValue(origin);
                const inner = new Map(values);
                const params = expr.params.map((param) => this.parameter(param, inner, origin));
                const body = this.block(expr.body, inner, origin, expr.type.result);
                return `fun ${params.length ? params.join(' ') : `(_ : ${unit})`} =>\n${indent(body)}`;
            }
            case 'view': {
                const seen = read(expr.value);
                return widen(tuple([seen, seen]));
            }
            case 'match': {
                if (!expr.arms.length) return unsupported('an empty match', origin);
                const lazy = this.mayNotEnd(expr);
                return this.arms(expr, values, origin, (body, inner) =>
                    this.block(body, inner, origin, expected, lazy),
                ).join('\n');
            }
            case 'loop': {
                const { head, unit } = this.helper(expr, origin);
                const given = [...(expr.each ? [expr.each.list] : []), ...expr.initial];
                const params = [...(expr.each ? [expr.each.list] : []), ...expr.params];
                const args = given.map((item, index) => arg(item, params[index]!.type));
                if (this.frame.recurs(expr.body)) this.call(unit, args);
                return called(application(head, args.length ? args.map(atom) : ['()']));
            }
            default:
                return unsupported(`operation ${expr.op}`, origin);
        }
    }
}

export function emitLean(
    program: LinearProgram,
    sourceId: string,
    definition: string,
    origin: string,
): string {
    return new Extraction(program, sourceId, origin).emit(definition);
}
