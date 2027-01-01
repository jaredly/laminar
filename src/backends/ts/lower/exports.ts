import { tsWireType } from '@/src/backend/boundary-wire.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { ASYNC, namedCases } from '@/src/core/semantic.ts';
import { onlyCancelled } from '@/src/typed-ir/cancellation.ts';
import { mapSemantic, mapSemanticFlow, type IRUnit } from '@/src/typed-ir/typed-ir.ts';
import type { SemanticType, SemanticFlow } from '@/src/frontend/elaborated.ts';
import { localNames } from '../names.ts';
import { identifier, printExpression } from '../syntax.ts';
import { fromPublic, needsAdapter, toPublic } from '../wire.ts';
import {
    checksHost,
    exportSubstitution,
    resourceIdentity,
    type ExportedUnit,
    type TsExport,
    type TsModule,
} from './module.ts';
import { typeParameters } from './type-parameters.ts';

const q = JSON.stringify;

/** A lens anywhere in a type, including in a function it contains. */
function containsFlow(t: SemanticType): boolean {
    switch (t.tag) {
        case 'fn':
            return t.args.some(containsFlowValue) || containsFlowValue(t.result);
        case 'con':
            return t.args.some(containsFlow);
        case 'tuple':
            return t.items.some(containsFlow);
        case 'record':
            return t.fields.some((f) => containsFlow(f.type)) || (!!t.rest && containsFlow(t.rest));
        case 'union':
            return containsFlow(t.row);
        case 'needs':
            return (
                t.entries.some((e) => containsFlow(e.type)) || (!!t.rest && containsFlow(t.rest))
            );
        case 'variable':
            return false;
    }
}
const containsFlowValue = (f: SemanticFlow): boolean => f.tag === 'flow' || containsFlow(f.value);
/** What calling this, or a function it returns, can throw; undefined if nothing can. */
function throwsOf(t: SemanticType): string[] | undefined {
    switch (t.tag) {
        case 'fn': {
            // The host runs an export as a main task, which is never cancelled.
            const named = t.throws?.tag === 'record' ? namedCases(t.throws.fields) : [];
            if (t.throws && (named.length || !onlyCancelled(t.throws)))
                return named.map((f) => f.name);
            return t.result.tag === 'plain' ? throwsOf(t.result.value) : undefined;
        }
        case 'tuple':
            return t.items.map(throwsOf).find((v) => v !== undefined);
        case 'record':
            return t.fields.map((f) => throwsOf(f.type)).find((v) => v !== undefined);
        default:
            return undefined;
    }
}
/** A returned closure whose call consumes it, which a host could drop instead. */
function holdsLinearClosure(t: SemanticType): boolean {
    switch (t.tag) {
        case 'fn':
            return t.capture === 'linear';
        case 'con':
            return t.args.some(holdsLinearClosure);
        case 'tuple':
            return t.items.some(holdsLinearClosure);
        case 'record':
            return (
                t.fields.some((f) => holdsLinearClosure(f.type)) ||
                (!!t.rest && holdsLinearClosure(t.rest))
            );
        case 'union':
            return holdsLinearClosure(t.row);
        case 'variable':
        case 'needs':
            return false;
    }
}

/**
 * The export boundary is deliberately narrow: ordinary generic signatures over data, with no
 * lenses (but see below), thrown errors, dependencies, or returned linear closures. An exact Int
 * argument is wrapped to 64 bits; a default one must already be a safe integer. The one lens a
 * host may pass in is a call-scoped borrow of a resource (host-owned lending): a bare handle at
 * the public signature, a lens only inside the program.
 */
function borrowedHandle(m: TsModule, a: SemanticFlow): boolean {
    return (
        a.tag === 'flow' &&
        a.lensMode !== 'own' &&
        resourceIdentity(m.program, a.read) !== undefined
    );
}

/**
 * The reference interface (ABI 3) also lets a host lend a call-scoped place for `~T`: the wrapper
 * hands the host's lens to the program untouched and the host restores it afterwards. An owned
 * lens, a lens of another type and a lens result stay rejected by `checkExport`.
 */
function borrowedPlace(m: TsModule, a: SemanticFlow): boolean {
    return (
        m.options.reference !== undefined &&
        a.tag === 'flow' &&
        a.lensMode !== 'own' &&
        a.replaceable !== false &&
        resourceIdentity(m.program, a.read) === undefined &&
        !containsFlow(a.read)
    );
}

/** Lowers every export, in order. The checks of one export run before its wrapper is printed. */
export function lowerExports(m: TsModule): { wrappers: string[]; factoryExports: string[] } {
    const exportNames = new Set<string>();
    const wrappers: string[] = [];
    const factoryExports: string[] = [];
    for (const exported of m.exported) {
        const { wrapper, factory } = lowerExport(m, exported, exportNames);
        wrappers.push(wrapper);
        if (factory !== undefined) factoryExports.push(factory);
    }
    return { wrappers, factoryExports };
}

function lowerExport(
    m: TsModule,
    { spec, unit }: ExportedUnit,
    exportNames: Set<string>,
): { wrapper: string; factory: string | undefined } {
    const rootClosure = unit.entry.instructions.find((i) => i.op === 'closure');
    const rootFunction =
        rootClosure?.op === 'closure' && unit.functions.find((f) => f.id === rootClosure.function);
    const publicParameters = rootFunction
        ? localNames(m.moduleNames, unit, rootFunction).parameters
        : [];
    const publicName = identifier(spec.name);
    checkExport(m, spec, unit, publicName, exportNames);
    exportNames.add(publicName);
    return printExport(m, spec, unit, publicName, publicParameters);
}

/**
 * Rejects an export the host cannot use. It only throws, and the first failing check is the
 * message the user sees, so the order of the checks is part of the behaviour.
 */
function checkExport(
    m: TsModule,
    spec: TsExport,
    unit: IRUnit,
    publicName: string,
    exportNames: ReadonlySet<string>,
): void {
    const { options } = m;
    const signature = unit.signature;
    const t = signature.type;
    const reject = (why: string): never => {
        throw new BackendDiagnostic('ts-export', `Cannot export ${spec.name}: ${why}`);
    };
    if (t.tag !== 'fn') reject('it is not a function');
    const fn = t as SemanticType & { tag: 'fn' };
    if (
        fn.args.some(
            (a) => !borrowedHandle(m, a) && !borrowedPlace(m, a) && containsFlowValue(a),
        ) ||
        containsFlowValue(fn.result)
    )
        reject(
            options.reference
                ? 'an owned lens, a lens result or a nested lens crosses the module boundary'
                : 'a lens crosses the module boundary',
        );
    if (
        [...fn.args.filter((a) => !borrowedHandle(m, a) && !borrowedPlace(m, a)), fn.result].some(
            (flow) =>
                flow.tag === 'flow'
                    ? resourceIdentity(m.program, flow.read) !== undefined
                    : resourceIdentity(m.program, flow.value) !== undefined,
        )
    )
        reject('a resource crosses the module boundary');
    const thrown = throwsOf(fn);
    if (thrown)
        reject(`it can throw ${thrown.join(', ') || 'errors'}, which a host cannot catch yet`);
    if (fn.needs) {
        const names = fn.needs.tag === 'needs' ? fn.needs.entries.map((e) => e.name) : [];
        reject(`it needs ${names.join(', ') || 'dependencies'}, which a host cannot supply yet`);
    }
    if (fn.result.tag === 'plain' && holdsLinearClosure(fn.result.value))
        reject('it returns a closure that must be called, which a host could drop instead');
    const quantified = signature.quantified;
    const chosen = spec.typeArguments;
    if (chosen && chosen.length !== quantified.length)
        reject(`it takes ${quantified.length} type argument(s), not ${chosen.length}`);
    const dictParams = m.required.get(unit.definition!)!;
    if (dictParams.length && !chosen) {
        const evidence = dictParams.some(({ kind }) => kind === 'hash') ? 'Hashable' : 'numeric';
        reject(`it needs a ${evidence} dictionary, so exporting it requires typeArguments`);
    }
    if (
        exportNames.has(publicName) ||
        publicName === 'main' ||
        publicName === 'disposalCount' ||
        publicName === 'startProgram' ||
        publicName === 'setHost' ||
        publicName === 'program' ||
        (options.reference !== undefined &&
            (publicName === 'values' || publicName === 'createProgram' || publicName === 'hot')) ||
        (m.library && (options.runtimeExports?.has(publicName) ?? false))
    )
        reject(`the public name ${publicName} is already taken`);
}

/** Prints the wrapper of an export that `checkExport` accepted. */
function printExport(
    m: TsModule,
    spec: TsExport,
    unit: IRUnit,
    publicName: string,
    publicParameters: readonly string[],
): { wrapper: string; factory: string | undefined } {
    const { options, exact, suspending, flow, type, name, dictionary, cast } = m;
    const signature = unit.signature;
    const fn = signature.type as SemanticType & { tag: 'fn' };
    const chosen = spec.typeArguments;
    const dictParams = m.required.get(unit.definition!)!;
    const substitution = exportSubstitution(spec, unit);
    const sub = (value: SemanticType) => mapSemantic(value, (id) => substitution.get(id));
    const subFlow = (value: SemanticFlow) => mapSemanticFlow(value, (id) => substitution.get(id));
    const normalize = (expr: string, value: SemanticFlow): string => {
        if (value.tag === 'flow') return expr;
        const valueType = sub(value.value);
        return valueType.tag === 'con' && valueType.name === 'Int'
            ? exact
                ? `BigInt.asIntN(64, ${expr})`
                : `checkedInt(${expr})`
            : expr;
    };
    const variableType = (p: string): SemanticType => ({
        tag: 'variable',
        id: p,
        rigid: false,
    });
    const dictionaries = dictParams.map(({ kind, parameter }) =>
        dictionary(kind, sub(variableType(parameter))),
    );
    const parameters = typeParameters(signature);
    const typeArguments = parameters.length
        ? `<${parameters.map((p) => (chosen ? type(sub(variableType(p))) : name(p))).join(', ')}>`
        : '';
    // A borrowed resource arrives as its bare handle; the program sees the ordinary lens over
    // the one-case resource wrapper, which only this call can reach.
    const wire = options.boundary?.exports.find((entry) => entry.symbol === spec.name)?.signature;
    const publicParameter = (k: number) =>
        wire?.parameters[k] && needsAdapter(wire.parameters[k]!) ? wire.parameters[k] : undefined;
    const publicResult = wire && needsAdapter(wire.result) ? wire.result : undefined;
    const referenceSignature = options.reference?.exports.get(spec.name);
    const argument = (a: SemanticFlow, k: number): string => {
        const plan = publicParameter(k);
        // The reference interface hands the program's runtime value over unchanged; the public
        // declaration and the internal type describe one layout, and the cast only bridges the
        // two spellings (a vector, an opaque nominal) without touching the value.
        if (referenceSignature && !borrowedHandle(m, a))
            return normalize(cast(publicParameters[k]!, flow(subFlow(a)), true), subFlow(a));
        return borrowedHandle(m, a)
            ? `rt.cell<unknown, unknown>({tag: ${q(resourceIdentity(m.program, (a as SemanticFlow & { tag: 'flow' }).read)!)}, items: [${publicParameters[k]}]}) as any`
            : plan
              ? fromPublic(plan, publicParameters[k]!, q(`${spec.name} parameter ${k}`))
              : normalize(publicParameters[k]!, subFlow(a));
    };
    const call = `${name(unit.definition!)}${typeArguments}(${[
        ...dictionaries,
        ...fn.args.map(argument),
    ].join(',')})`;
    // In suspending mode the definition is a generator. The exported wrapper drives the
    // program's scheduler to completion, so a host gets an ordinary value and language
    // control flow, not a half-run generator. A host that needs to answer input requests
    // must call `setHost` first; that keeps the exported signature free of host plumbing.
    // An entry that performs `!Async` gives a promise, since the host has to go on for what it waits
    // for to happen. That goes by its type, whether or not this program ever waits.
    const async = fn.effects?.names.includes(ASYNC) ?? false;
    const resultFlow = subFlow(fn.result);
    const result = flow(resultFlow);
    // A host is given a value of its own: a constant's is the program's, shared and frozen.
    const ran = !suspending
        ? call
        : async
          ? `(await rt.runAsync(${call})) as ${result}`
          : `rt.runProgram(${call}) as ${result}`;
    const internal =
        unit.constant && resultFlow.tag === 'plain'
            ? printExpression(m.copy(resultFlow.value, { kind: 'opaque', source: ran }))
            : ran;
    // Debug builds freeze a shared result before the host sees it (decision 7); owned results are not frozen.
    const frozenResult = options.reference?.freeze?.results.get(spec.name);
    const handed = frozenResult ? `__lm_ref_freeze(${frozenResult}, ${internal})` : internal;
    const run = referenceSignature
        ? cast(`(${handed})`, referenceSignature.result, true)
        : publicResult
          ? toPublic(publicResult, `(${internal})`)
          : internal;
    const check = checksHost(m) ? '__lm_check_host(); ' : '';
    const body = options.entryGuard
        ? `${check}if (entryActive) throw new LifecycleError('entry is not available'); entryActive = true; try { return ${run}; } finally { entryActive = false; }`
        : `${check}return ${run};`;
    // The reference interface (ABI 3) builds the program inside a factory: the wrapper is a
    // local function the factory returns, bound to that instance's runtime and entry guard.
    const given = referenceSignature
        ? referenceSignature.result
        : publicResult
          ? tsWireType(publicResult, false, m.options.boundary?.typeNames)
          : result;
    const wrapper = `${options.reference ? '' : 'export '}${async ? 'async ' : ''}function ${publicName}${chosen || !parameters.length ? '' : `<${parameters.map(name).join(', ')}>`}(${fn.args
        .map(
            (a, k) =>
                `${publicParameters[k]}: ${referenceSignature ? referenceSignature.parameters[k]! : borrowedHandle(m, a) ? 'bigint' : publicParameter(k) ? tsWireType(publicParameter(k)!, true, m.options.boundary?.typeNames) : flow(subFlow(a))}`,
        )
        .join(', ')}): ${async ? `Promise<${given}>` : given} { ${body} }`;
    return {
        wrapper,
        factory: options.reference ? `${q(spec.name)}: ${publicName}` : undefined,
    };
}
