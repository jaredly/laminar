// What to do about an error, for the codes where one fix is usually the right one. A site
// that can be more particular gives its own help.

const help: Record<string, string> = {
    'declaration-name': 'put the function it names right after the signature',
    'opaque-representation': 'use an exported operation from the type’s declaring module',
    'orphan-declaration': 'put the function it names right after the signature',
    'invalid-effects': 'write `![]` alone for no effects, or leave it out and list the effects',
    'unknown-effect':
        'import the module that declares the effect (for example `import pf.Console`), or remove the `!` entry',
    'missing-effects': 'write `![]` for a function that has no effects, as in `() ={![]}> ()`',
    'open-effects': 'list the effects the function may perform, as in `={![Stdout]}>`',
    'effect-in-constant': 'declare it as a function instead, with `fn`, and call that',
    'dual-only': 'start the file with `// laminar: dual`, or compile it with `--mode dual`',
    'field-target': 'bind the value with `let` first, then take the field of that name',
    'immutable-definition': 'a definition cannot change: copy it into a `let mut` binding',
    'infinite-type': 'recursive data needs a type of its own, declared with `type Name := ...`',
    'throw-not-union': 'throw a named case, such as `throw NotFound`',
    'uncaught-error': 'handle it with `try ... catch`',
    'undeclared-throw': 'list it in the `={...}>` of the signature, or catch it first',
    'use-after-move':
        'a value is used once: where it is first used, pass a copy with `dup(~name)` to keep it',
    'unrestored-lens': 'assign a value back with `:=` before the lens ends',
    'linear-unconsumed': 'use it up on every path, by matching on it or passing it on',
    'member-field-collision': 'rename the method or the field',
    'method-not-callable': 'call it by its qualified name instead',
    'method-receiver': 'write the qualified member, or bind the receiver to call a record field',
};

export const helpFor = (code: string): string[] => (Object.hasOwn(help, code) ? [help[code]!] : []);
