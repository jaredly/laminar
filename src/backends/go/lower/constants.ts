import type { ConcreteCode, ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { importNode } from '../reachable.ts';
import type { GoFunction, Statement } from '../syntax.ts';
import type { GoLowering } from './module.ts';

/** The code of each constant (`IRUnit.constant`), which gives one value. */
export function constantCodes(program: ConcreteProgram): Set<ConcreteCode> {
    const constantUnits = new Set(
        program.semantic.program.units.filter((u) => u.constant).map((u) => u.id),
    );
    return new Set(
        program.code.filter((c) => c.function !== undefined && constantUnits.has(c.unit)),
    );
}

/**
 * A constant's function builds its value, and runs once for the whole program: what it
 * gives is kept in a package variable that nothing writes again, which holds the value for
 * as long as the program is loaded, and each read is that same value. Go's collector keeps
 * it for as long as the variable is reachable, and nothing here ever drops it. `built` is the
 * function that was lowered, which becomes the builder.
 */
export function constantFunctions(
    low: GoLowering,
    c: ConcreteCode,
    built: GoFunction,
    /** What the reader does first. */
    first: readonly Statement[] = [],
): GoFunction[] {
    const { codes, type, use } = low.names;
    const { declare, hostImports, pkg } = low.registry;
    const name = codes.get(c.id)!;
    const build = low.names.package.unique(`${name}_build`);
    const kept = low.names.package.unique(`${name}_kept`);
    const once = low.names.package.unique(`${name}_once`);
    hostImports.add('sync');
    pkg('sync');
    use(build);
    use(kept);
    use(once);
    const result = type(c.body.layout);
    declare(kept, `var ${kept} ${result}`, [result]);
    declare(once, `var ${once} sync.Once`, [importNode('sync')]);
    return [
        { ...built, signature: built.signature.replace(`func ${name}(`, `func ${build}(`) },
        {
            signature: built.signature,
            body: [...first, `${once}.Do(func() { ${kept} = ${build}() })`, `return ${kept}`],
        },
    ];
}
