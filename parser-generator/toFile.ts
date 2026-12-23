import { validateCaptures } from './highlight-metadata.ts';
import {
    FileItem,
    ConfigValue,
    Grammar,
    Pat,
    collectBindings,
    resolveLayoutMetadata,
} from './grammar-lexer.ts';
import { stringify } from './lexer.ts';

export const toFile = (items: FileItem[], config: ToFileConfig) => {
    const metadata = resolveLayoutMetadata(items);
    const imports = new Set<string>();
    const names: string[] = [];
    const ruleTypes: Record<string, string> = {};
    const grammarConfig: Record<string, ConfigValue> = {};
    items.forEach((item) => {
        if (item.type === 'rule') {
            ruleTypes[item.rule.name.name.text] = item.rule.name.ann
                ? stringify(item.rule.name.ann)
                : item.rule.name.name.text;
        }
        if (item.type === 'config') {
            Object.assign(grammarConfig, item.values);
        }
    });

    const chunks = items.map((item) => {
        if (item.type === 'rule') {
            const { rule } = item;
            if (!rule.name.ann) {
                names.push(rule.name.name.text);
            }
            rule.options.forEach((opt) => dslImports(opt.pat, imports));
            return `grammar.add(${JSON.stringify(rule.name.name.text)}, [
            ${rule.options
                .map(
                    (opt, i) => `    // ${item.rule.name.name.text}:${i + 1}\n    option(
                    ${asDSL(opt.pat)},${
                        opt.res
                            ? `\n    ${dslHead(opt.pat, ruleTypes, stringify(opt.res))}: ${ruleTypes[rule.name.name.text]} => ${stringify(opt.res)}`
                            : ''
                    }
                )`,
                )
                .join(',\n')}
            ]${rule.layout ? `, {layout: ${JSON.stringify(rule.layout.text)}}` : ''})`;
        } else if (item.type === 'const') {
            return `const ${stringify(item.rest)}`;
        } else if (item.type === 'import') {
            return `import ${stringify(item.rest)}`;
        } else if (item.type === 'function') {
            return `function ${stringify(item.rest)}`;
        }
    });
    const body = `
export const grammar = new Grammar(${JSON.stringify(grammarConfig)}${Object.keys(metadata.layouts ?? {}).length ? `, ${JSON.stringify(metadata.layouts)}` : ''});

${chunks.join('\n\n')}
    `;
    // Import only the names the file reads, so that no generated import is unused.
    const libNames = ['Grammar', 'Id', 'Op', 'Node', 'option', ...imports].filter((name) =>
        reads(name, body),
    );
    const typeNames = names.filter((name) => reads(name, body));
    return `\
import {${libNames.join(', ')}} from "${config.lib}";
import {${typeNames.join(', ')}} from "${config.types}";
${body}`;
};
type ToFileConfig = { lib: string; types: string };

const configSyntax = (value: ConfigValue): string =>
    Array.isArray(value) ? '[' + value.map(configSyntax).join(' ') + ']' : JSON.stringify(value);

export const toSyntax = (grammar: Grammar) => {
    const declarations = Object.entries(grammar.layoutDefinitions).map(
        ([name, levels]) =>
            `@layout ${name} = ${levels.map((level) => (typeof level === 'string' ? JSON.stringify(level) : '(' + level.map((kind) => JSON.stringify(kind)).join(' | ') + ')')).join(' < ')}`,
    );
    const config = Object.keys(grammar.config).length
        ? [
              '@config {\n' +
                  Object.entries(grammar.config)
                      .map(([name, value]) => `    ${name}: ${configSyntax(value)}`)
                      .join('\n') +
                  '\n}',
          ]
        : [];
    return [
        ...declarations,
        ...config,
        ...Object.entries(grammar.rules).map(([name, options]) => {
            return `${name}${grammar.ruleOptions[name]?.layout ? ` @layout(${grammar.ruleOptions[name].layout})` : ''} {${options
                .map((option) => {
                    return `\n    ${option.label ? `@${option.label} ` : ''}${asSyntax(option.pat)}${option.res ? ' -> ' + (option.res + '').replace(/^.*?=>/, '').trim() : ''}`;
                })
                .join('')}\n}`;
        }),
    ].join('\n\n');
};

/** Whether the code `body` reads `name` as a variable: not as a property, but as a spread is. */
const reads = (name: string, body: string) =>
    new RegExp(`(?<=^|[^\\w$.]|\\.\\.\\.)${name}(?![\\w$])`).test(body);

/**
 * The parameter of an action: only the bindings and `node` that its body `body` reads, so that the
 * generated parser has no unused names. An action that reads none takes no parameter.
 */
export const dslHead = (pat: Pat, ruleTypes: Record<string, string>, body: string) => {
    const bindings: Record<string, string> = {};
    collectBindings(pat, bindings, { id: 'Id', chars: 'Id', any: 'Node', op: 'Op', ...ruleTypes });
    const fields: Record<string, string> = {};
    for (const [name, value] of Object.entries(bindings))
        if (reads(name, body)) fields[name] = value;
    if (reads('node', body)) fields.node = 'Node';
    const names = Object.keys(fields);
    if (!names.length) return '()';
    return `({${names.join(',')}}: {${Object.entries(fields)
        .map(([name, value]) => `${name}: ${value}`)
        .join(',')}})`;
};

export const dslImports = (pat: Pat, imports: Set<string>): unknown => {
    switch (pat.type) {
        case 'literal':
            return imports.add('lit');
        case 'rule':
            return imports.add('b');
        case 'list':
            pat.items.forEach((pat) => dslImports(pat, imports));
            return imports.add(`list`);
        case 'regexp':
            return imports.add(`re`);
        case 'rest':
            return imports.add(`rest`);
        case 'wrapper':
            imports.add(`wrapper`);
            return pat.child ? dslImports(pat.child, imports) : null;
        case 'many':
            return imports.add(`many`);
        case 'many-items':
            pat.items.forEach((pat) => dslImports(pat, imports));
            return imports.add(`manyItems`);
    }
};

export const asDSL = (pat: Pat): string => {
    switch (pat.type) {
        case 'regexp':
            return `re(${pat.regexp + ''})`;
        case 'literal':
            return `lit(${JSON.stringify(pat.text.text)})`;
        case 'rule':
            return `b(${JSON.stringify(pat.name.text)},${pat.rule.type === 'regex' ? pat.rule.rx + '' : JSON.stringify(pat.rule.text)})`;
        case 'wrapper':
            return `wrapper(${JSON.stringify(pat.kind.text)}, ${pat.child ? asDSL(pat.child) : 'null'})`;
        case 'list':
            return `list(${JSON.stringify(pat.kind.text)}, ${pat.items.map(asDSL).join(', ')})`;
        case 'rest':
            return `rest("${pat.name.text}", "${pat.rule.text}", ${pat.multi})`;
        case 'many':
            return `many("${pat.name.text}", "${pat.rule.text}")`;
        case 'many-items':
            return `manyItems("${pat.name.text}", [${pat.items.map(asDSL).join(', ')}])`;
    }
};

export const asSyntax = (pat: Pat): string => {
    switch (pat.type) {
        case 'regexp':
            return `re${JSON.stringify((pat.regexp + '').slice(1, -1))}`;
        case 'literal':
            return `${JSON.stringify(pat.text.text)}`;
        case 'rule':
            return `${pat.name.text}:${pat.rule.type === 'regex' ? 're' + JSON.stringify((pat.rule.rx + '').slice(1, -1)) : pat.rule.text}`;
        case 'wrapper':
            if (pat.child) {
                return `[${JSON.stringify(pat.kind.text)} ${asSyntax(pat.child)}]`;
            } else {
                return `[${JSON.stringify(pat.kind.text)}]`;
            }
        case 'list':
            return `[${JSON.stringify(pat.kind.text)} ${pat.items.map(asSyntax).join(' ')}]`;
        case 'rest':
            return `...${pat.name.text}:*${pat.multi ? '*' : ''}${pat.rule.text}`;
        case 'many':
            return `...${pat.name.text}:${pat.rule.text}`;
        case 'many-items':
            return `...${pat.name.text}:(${pat.items.map(asSyntax).join(' ')})`;
    }
};

/** Emit syntax alone. Importing this table cannot run compiler actions or AST helpers. */
export const toHighlightFile = (
    items: FileItem[],
    config: { lib: string; metadata: string },
    captures: import('./highlight-metadata.ts').CaptureSpec[],
    keywords: string[],
) => {
    const metadata = resolveLayoutMetadata(items);
    const rules = Object.fromEntries(
        items
            .filter((i) => i.type === 'rule')
            .map((i) => [i.rule.name.name.text, i.rule.options.map((o) => o.pat)]),
    );
    validateCaptures(rules, captures);
    const imports = new Set<string>();
    Object.values(rules)
        .flat()
        .forEach((p) => dslImports(p, imports));
    // Labels are data for the generated syntax only: the strict parser never reads them.
    const labels = Object.fromEntries(
        items.flatMap((i) =>
            i.type === 'rule' && i.rule.options.some((o) => o.label)
                ? [[i.rule.name.name.text, i.rule.options.map((o) => o.label?.text ?? null)]]
                : [],
        ),
    );
    const reserved = items
        .filter((i) => i.type === 'config')
        .flatMap((i) => (i.values.reserved as string[]) ?? []);
    const literals = new Set<string>(reserved);
    const discover = (pat: Pat) => {
        if (pat.type === 'literal') literals.add(pat.text.text);
        const rx =
            pat.type === 'regexp'
                ? pat.regexp
                : pat.type === 'rule' && pat.rule.type === 'regex'
                  ? pat.rule.rx
                  : undefined;
        if (rx) for (const part of rx.source.split('|')) literals.add(part.replace(/^\^|\$$/g, ''));
        if (pat.type === 'wrapper' && pat.child) discover(pat.child);
        if (pat.type === 'list' || pat.type === 'many-items') pat.items.forEach(discover);
    };
    Object.values(rules).flat().forEach(discover);
    for (const keyword of keywords)
        if (!literals.has(keyword)) throw new Error(`Unknown highlight keyword ${keyword}`);
    return `// Generated with the strict parser. Do not edit.\nimport { ${[...imports].join(', ')} } from ${JSON.stringify(config.lib)};\nimport type { SyntaxDescription } from ${JSON.stringify(config.metadata)};\nexport const syntax: SyntaxDescription = {\n${Object.keys(metadata.layouts ?? {}).length ? `layouts: ${JSON.stringify(metadata.layouts)},\ndefaultLayout: ${JSON.stringify(metadata.defaultLayout) ?? 'undefined'},\nruleLayouts: ${JSON.stringify(metadata.ruleLayouts)},\n` : ''}reserved: ${JSON.stringify(reserved)},\nkeywords: ${JSON.stringify(keywords)},\ncaptures: ${JSON.stringify(captures)},\n${Object.keys(labels).length ? `labels: ${JSON.stringify(labels)},\n` : ''}rules: {\n${Object.entries(
        rules,
    )
        .map(([name, pats]) => JSON.stringify(name) + ': [' + pats.map(asDSL).join(',\n') + ']')
        .join(',\n')}\n}};\n`;
};
