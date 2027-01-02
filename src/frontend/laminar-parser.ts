import {
    Grammar,
    Id,
    Op,
    Node,
    option,
    many,
    list,
    b,
    lit,
    wrapper,
    rest,
    re,
    manyItems,
} from '@/parser-generator/grammar-lexer.ts';
import {
    File,
    TopItem,
    ImportItem,
    ImportPath,
    ImportPathToken,
    Exposures,
    ConstrainedType,
    WhereClause,
    WhereRequirement,
    PredicateConstraint,
    MethodConstraint,
    FileItem,
    ImplItem,
    DeriveClause,
    RejectedItems,
    TypeDecl,
    Pat,
    PatPart,
    PathPart,
    TypePart,
    TypeSegment,
    EffectfulRun,
    EffectfulName,
    EffectfulSegmentName,
    EffectfulAfterName,
    EffectfulAfterDotted,
    EffectfulContinuation,
    TypeTuple,
    TypeUnion,
    TypeRecord,
    LensPart,
    TypeField,
    Needs,
    EffectTerm,
    NeedsItem,
    UnionPart,
    PatField,
    RecordField,
    RecordItem,
    SoleRecordItem,
    TypeParam,
    Type,
    Term,
    Lens,
    LensOp,
    Linear,
    TightOperand,
    IfPart,
    LinearOps,
    FnArg,
    LinearCase,
    CatchArms,
    LensCase,
    LinearInterp,
    HeaderItem,
    UsesEntry,
    Exposure,
    Requirement,
    Derivation,
} from './ast.ts';

export const grammar = new Grammar(
    {
        defaultLayout: 'statement',
        reserved: [
            'import',
            'inject',
            'async',
            'let',
            'lens',
            'mut',
            'linear',
            'not',
            'if',
            'else',
            'for',
            '~',
            '<-',
            '=',
            ':=',
            'case',
            '::',
            '=>',
            '_',
            '@',
            'alias',
        ],
    },
    { statement: ['\n', ' ', ':'], value: ['\n', ':', ' '] },
);

function sourceName(token: { text: string; loc: number; end?: number }) {
    return {
        loc: token.loc,
        end: token.end ?? token.loc + token.text.length,
    };
}

grammar.add('File', [
    // File:1
    option(list('\n', many('items', 'TopItem')), ({ items }: { items: TopItem[] }): File => items),
    // File:2
    option(b('item', 'TopItem'), ({ item }: { item: TopItem }): File => [item]),
]);

grammar.add('TopItem', [
    // TopItem:1
    option(b('header', 'HeaderItem'), ({ header }: { header: HeaderItem }): TopItem => header),
    // TopItem:2
    option(b('item', 'ImportItem'), ({ item }: { item: ImportItem }): TopItem => item),
    // TopItem:3
    option(
        list(' ', lit('test'), list('"', b('name', 'chars')), b('body', 'Linear')),
        ({ name, body, node }: { name: Id; body: Linear; node: Node }): TopItem =>
            standaloneAssignments({
                type: 'test',
                name: name.text,
                sourceName: sourceName(name),
                body,
                loc: node.loc,
            }),
    ),
    // TopItem:4
    option(
        list(' ', lit('rejects'), list('"', b('code', 'chars')), b('items', 'RejectedItems')),
        ({ code, items, node }: { code: Id; items: RejectedItems; node: Node }): TopItem =>
            standaloneAssignments({
                type: 'rejects',
                code: code.text,
                items,
                loc: node.loc,
            }),
    ),
    // TopItem:5
    option(
        list(
            ' ',
            lit('rejects'),
            list('"', b('code', 'chars')),
            list('"', b('message', 'chars')),
            b('items', 'RejectedItems'),
        ),
        ({
            code,
            message,
            items,
            node,
        }: {
            code: Id;
            message: Id;
            items: RejectedItems;
            node: Node;
        }): TopItem =>
            standaloneAssignments({
                type: 'rejects',
                code: code.text,
                message: message.text,
                items,
                loc: node.loc,
            }),
    ),
    // TopItem:6
    option(b('item', 'FileItem'), ({ item }: { item: FileItem }): TopItem =>
        standaloneAssignments(item),
    ),
]);

grammar.add('ImportItem', [
    // ImportItem:1
    option(
        list(' ', lit('import'), b('path', 'ImportPath')),
        ({ path, node }: { path: ImportPath; node: Node }): ImportItem => ({
            type: 'import',
            path,
            loc: node.loc,
        }),
    ),
    // ImportItem:2
    option(
        list(' ', lit('import'), b('path', 'ImportPath'), lit('as'), b('alias', 'id')),
        ({ path, alias, node }: { path: ImportPath; alias: Id; node: Node }): ImportItem => ({
            type: 'import',
            path,
            alias,
            loc: node.loc,
        }),
    ),
    // ImportItem:3
    option(
        list(
            ' ',
            lit('import'),
            b('path', 'ImportPath'),
            lit('exposing'),
            b('exposing', 'Exposures'),
        ),
        ({
            path,
            exposing,
            node,
        }: {
            path: ImportPath;
            exposing: Exposures;
            node: Node;
        }): ImportItem => ({ type: 'import', path, exposing, loc: node.loc }),
    ),
    // ImportItem:4
    option(
        list(
            ' ',
            lit('import'),
            b('path', 'ImportPath'),
            lit('as'),
            b('alias', 'id'),
            lit('exposing'),
            b('exposing', 'Exposures'),
        ),
        ({
            path,
            alias,
            exposing,
            node,
        }: {
            path: ImportPath;
            alias: Id;
            exposing: Exposures;
            node: Node;
        }): ImportItem => ({
            type: 'import',
            path,
            alias,
            exposing,
            loc: node.loc,
        }),
    ),
]);

grammar.add('ImportPath', [
    // ImportPath:1
    option(b('name', 'id'), ({ name }: { name: Id }): ImportPath => name.text),
    // ImportPath:2
    option(
        list('', many('parts', 'ImportPathToken')),
        ({ parts }: { parts: ImportPathToken[] }): ImportPath => parts.join(''),
    ),
]);

grammar.add('ImportPathToken', [
    // ImportPathToken:1
    option(b('text', 'id'), ({ text }: { text: Id }): ImportPathToken => text.text),
    // ImportPathToken:2
    option(b('text', 'op'), ({ text }: { text: Op }): ImportPathToken => text.text),
]);

grammar.add('Exposures', [
    // Exposures:1
    option(
        wrapper('[', list(',', many('names', 'id'))),
        ({ names }: { names: Id[] }): Exposures => names,
    ),
    // Exposures:2
    option(wrapper('[', b('name', 'id')), ({ name }: { name: Id }): Exposures => [name]),
    // Exposures:3
    option(wrapper('[', null), (): Exposures => []),
]);

function constrained(ann: Type, clauses: WhereClause): ConstrainedType {
    const constraints: MethodConstraint[] = [];
    const predicateConstraints: PredicateConstraint[] = [];
    for (const clause of clauses) {
        if ('predicate' in clause) predicateConstraints.push(clause);
        else constraints.push(clause);
    }
    return {
        ann,
        constraints,
        ...(predicateConstraints.length ? { predicateConstraints } : {}),
    };
}

grammar.add('ConstrainedType', [
    // ConstrainedType:1
    option(
        list(
            ' ',
            wrapper('(', list(',', many('args', 'TypeParam'))),
            lit('=>'),
            rest('body', 'ConstrainedType', false),
        ),
        ({
            args,
            body,
            node,
        }: {
            args: TypeParam[];
            body: ConstrainedType;
            node: Node;
        }): ConstrainedType => ({
            ...body,
            ann: arrow(args, body.ann, undefined, node.loc),
        }),
    ),
    // ConstrainedType:2
    option(
        list(
            ' ',
            wrapper('(', list(',', many('args', 'TypeParam'))),
            list('', lit('='), b('needs', 'Needs'), lit('>')),
            rest('body', 'ConstrainedType', false),
        ),
        ({
            args,
            needs,
            body,
            node,
        }: {
            args: TypeParam[];
            needs: Needs;
            body: ConstrainedType;
            node: Node;
        }): ConstrainedType => ({
            ...body,
            ann: arrow(args, body.ann, needs, node.loc),
        }),
    ),
    // ConstrainedType:3
    option(
        list(' ', lit('mut'), rest('value', 'ConstrainedType', false)),
        ({ value, node }: { value: ConstrainedType; node: Node }): ConstrainedType => ({
            ...value,
            ann: mutType(value.ann, node.loc),
        }),
    ),
    // ConstrainedType:4
    option(
        list(' ', lit('own'), rest('value', 'ConstrainedType', false)),
        ({ value, node }: { value: ConstrainedType; node: Node }): ConstrainedType => ({
            ...value,
            ann: ownType(value.ann, node.loc),
        }),
    ),
    // ConstrainedType:5
    option(
        list(' ', lit('once'), rest('value', 'ConstrainedType', false)),
        ({ value }: { value: ConstrainedType }): ConstrainedType => ({
            ...value,
            ann: kinded(value.ann, 'once'),
        }),
    ),
    // ConstrainedType:6
    option(
        list(' ', lit('linear'), rest('value', 'ConstrainedType', false)),
        ({ value }: { value: ConstrainedType }): ConstrainedType => ({
            ...value,
            ann: kinded(value.ann, 'linear'),
        }),
    ),
    // ConstrainedType:7
    option(
        list(' ', b('ann', 'Type'), lit('where'), b('constraints', 'WhereClause')),
        ({ ann, constraints }: { ann: Type; constraints: WhereClause }): ConstrainedType =>
            constrained(ann, constraints),
    ),
    // ConstrainedType:8
    option(
        list(
            ' ',
            b('ann', 'Type'),
            lit('borrows'),
            b('list', 'BorrowList'),
            lit('where'),
            b('constraints', 'WhereClause'),
        ),
        ({
            ann,
            list,
            constraints,
            node,
        }: {
            ann: Type;
            list: Id[];
            constraints: WhereClause;
            node: Node;
        }): ConstrainedType => constrained(borrowing(ann, list, node.loc), constraints),
    ),
]);

grammar.add('WhereClause', [
    // WhereClause:1
    option(
        wrapper('[', list(',', many('items', 'WhereRequirement'))),
        ({ items }: { items: WhereRequirement[] }): WhereClause => items,
    ),
    // WhereClause:2
    option(
        wrapper('[', list('\n', many('items', 'WhereRequirement'))),
        ({ items }: { items: WhereRequirement[] }): WhereClause => items,
    ),
    // WhereClause:3
    option(
        wrapper('[', b('one', 'WhereRequirement')),
        ({ one }: { one: WhereRequirement }): WhereClause => [one],
    ),
    // WhereClause:4
    option(wrapper('[', null), (): WhereClause => []),
    // WhereClause:5
    option(
        b('bound', 'PredicateConstraint'),
        ({ bound }: { bound: PredicateConstraint }): WhereClause => [bound],
    ),
]);

grammar.add('WhereRequirement', [
    // WhereRequirement:1
    option(
        b('method', 'MethodConstraint'),
        ({ method }: { method: MethodConstraint }): WhereRequirement => method,
    ),
    // WhereRequirement:2
    option(
        b('bound', 'PredicateConstraint'),
        ({ bound }: { bound: PredicateConstraint }): WhereRequirement => bound,
    ),
]);

grammar.add('PredicateConstraint', [
    // PredicateConstraint:1
    option(
        list('', lit('Hashable'), wrapper('(', b('variable', 'id'))),
        ({ variable, node }: { variable: Id; node: Node }): PredicateConstraint => ({
            predicate: 'Hashable',
            variable,
            loc: node.loc,
        }),
    ),
]);

grammar.add('MethodConstraint', [
    // MethodConstraint:1
    option(
        list(
            ' ',
            list(
                ':',
                list('', b('receiver', 'id'), lit('.'), b('member', 'id')),
                wrapper('(', list(',', many('args', 'TypeParam'))),
            ),
            lit('=>'),
            rest('body', 'Type', false),
        ),
        ({
            receiver,
            member,
            args,
            body,
            node,
        }: {
            receiver: Id;
            member: Id;
            args: TypeParam[];
            body: Type;
            node: Node;
        }): MethodConstraint => ({
            receiver: { type: 'id', text: receiver.text, loc: receiver.loc } as Type,
            member,
            ann: arrow(args, body, undefined, node.loc),
            loc: node.loc,
        }),
    ),
    // MethodConstraint:2
    option(
        list(
            ' ',
            list(
                ':',
                list('', b('receiver', 'id'), lit('.'), b('member', 'id')),
                wrapper('(', list(',', many('args', 'TypeParam'))),
            ),
            list('', lit('='), b('needs', 'Needs'), lit('>')),
            rest('body', 'Type', false),
        ),
        ({
            receiver,
            member,
            args,
            needs,
            body,
            node,
        }: {
            receiver: Id;
            member: Id;
            args: TypeParam[];
            needs: Needs;
            body: Type;
            node: Node;
        }): MethodConstraint => ({
            receiver: { type: 'id', text: receiver.text, loc: receiver.loc } as Type,
            member,
            ann: arrow(args, body, needs, node.loc),
            loc: node.loc,
        }),
    ),
    // MethodConstraint:3
    option(
        list(':', list('', b('receiver', 'id'), lit('.'), b('member', 'id')), b('ann', 'Type')),
        ({
            receiver,
            member,
            ann,
            node,
        }: {
            receiver: Id;
            member: Id;
            ann: Type;
            node: Node;
        }): MethodConstraint => ({
            receiver: { type: 'id', text: receiver.text, loc: receiver.loc } as Type,
            member,
            ann,
            loc: node.loc,
        }),
    ),
]);

grammar.add('FileItem', [
    // FileItem:1
    option(
        list(' ', lit('effect'), b('name', 'id')),
        ({ name, node }: { name: Id; node: Node }): FileItem => ({
            type: 'type-alias',
            name,
            alias: { type: 'tuple', items: [], loc: node.loc },
            effectDeclaration: true,
            loc: node.loc,
        }),
    ),
    // FileItem:2
    option(
        list(' ', lit('hosted'), b('name', 'id'), lit('::'), rest('ann', 'Type', false)),
        ({ name, ann, node }: { name: Id; ann: Type; node: Node }): FileItem => ({
            type: 'decl',
            name,
            ann,
            hosted: true,
            loc: node.loc,
        }),
    ),
    // FileItem:3
    option(
        list(' ', b('name', 'id'), lit('::'), rest('signature', 'ConstrainedType', false)),
        ({
            name,
            signature,
            node,
        }: {
            name: Id;
            signature: ConstrainedType;
            node: Node;
        }): FileItem => ({ type: 'decl', name, ...signature, loc: node.loc }),
    ),
    // FileItem:4
    option(
        list(' ', b('name', 'id'), lit('::'), rest('ann', 'Type', false)),
        ({ name, ann, node }: { name: Id; ann: Type; node: Node }): FileItem => ({
            type: 'decl',
            name,
            ann,
            loc: node.loc,
        }),
    ),
    // FileItem:5
    option(b('decl', 'TypeDecl'), ({ decl }: { decl: TypeDecl }): FileItem => decl),
    // FileItem:6
    option(b('impl', 'ImplItem'), ({ impl }: { impl: ImplItem }): FileItem => impl),
    // FileItem:7
    option(
        list(
            ' ',
            lit('derive'),
            b('name', 'id'),
            wrapper('{', list('\n', many('clauses', 'DeriveClause'))),
        ),
        ({ name, clauses, node }: { name: Id; clauses: DeriveClause[]; node: Node }): FileItem => ({
            type: 'derive',
            name,
            clauses,
            loc: node.loc,
        }),
    ),
    // FileItem:8
    option(
        list(' ', lit('derive'), b('name', 'id'), wrapper('{', b('one', 'DeriveClause'))),
        ({ name, one, node }: { name: Id; one: DeriveClause; node: Node }): FileItem => ({
            type: 'derive',
            name,
            clauses: [one],
            loc: node.loc,
        }),
    ),
    // FileItem:9
    option(
        list(' ', lit('derive'), b('name', 'id'), wrapper('{', null)),
        ({ name, node }: { name: Id; node: Node }): FileItem => ({
            type: 'derive',
            name,
            clauses: [],
            loc: node.loc,
        }),
    ),
    // FileItem:10
    option(
        list(' ', lit('derive'), b('name', 'id')),
        ({ name, node }: { name: Id; node: Node }): FileItem => ({
            type: 'derive',
            name,
            clauses: [],
            loc: node.loc,
        }),
    ),
    // FileItem:11
    option(
        list(' ', lit('const'), b('name', 'id'), lit('='), rest('value', 'Linear', false)),
        ({ name, value, node }: { name: Id; value: Linear; node: Node }): FileItem => ({
            type: 'const',
            name,
            value,
            loc: node.loc,
        }),
    ),
    // FileItem:12
    option(b('linear', 'Linear'), ({ linear }: { linear: Linear }): FileItem => linear),
]);

grammar.add('ImplItem', [
    // ImplItem:1
    option(
        list(
            ' ',
            lit('impl'),
            b('name', 'id'),
            wrapper('{', list('\n', many('items', 'FileItem'))),
        ),
        ({ name, items, node }: { name: Id; items: FileItem[]; node: Node }): ImplItem => ({
            type: 'impl',
            name,
            items,
            loc: node.loc,
        }),
    ),
    // ImplItem:2
    option(
        list(
            ' ',
            lit('impl'),
            b('name', 'id'),
            wrapper(
                '{',
                list('\n', b('first', 'LinearLetStatement'), many('rest', 'LinearStatement')),
            ),
        ),
        ({
            name,
            first,
            rest,
            node,
        }: {
            name: Id;
            first: BlockStatement;
            rest: BlockStatement[];
            node: Node;
        }): ImplItem => ({
            type: 'impl',
            name,
            items: [foldLinearRest([first, ...rest], node)],
            loc: node.loc,
        }),
    ),
    // ImplItem:3
    option(
        list(' ', lit('impl'), b('name', 'id'), wrapper('{', null)),
        ({ name, node }: { name: Id; node: Node }): ImplItem => ({
            type: 'impl',
            name,
            items: [],
            loc: node.loc,
        }),
    ),
]);

grammar.add('DeriveClause', [
    // DeriveClause:1
    option(
        list(' ', lit('wire'), rest('target', 'Type', false)),
        ({ target, node }: { target: Type; node: Node }): DeriveClause => ({
            type: 'wire',
            target,
            loc: node.loc,
        }),
    ),
]);

grammar.add('RejectedItems', [
    // RejectedItems:1
    option(
        wrapper('{', list('\n', many('items', 'FileItem'))),
        ({ items }: { items: FileItem[] }): RejectedItems => items,
    ),
    // RejectedItems:2
    option(
        wrapper('{', list('\n', b('first', 'LinearLetStatement'), many('rest', 'LinearStatement'))),
        ({
            first,
            rest,
            node,
        }: {
            first: BlockStatement;
            rest: BlockStatement[];
            node: Node;
        }): RejectedItems => [foldLinearRest([first, ...rest], node)],
    ),
]);

grammar.add('TypeParams', [
    // TypeParams:1
    option(wrapper('(', list(',', many('args', 'id'))), ({ args }: { args: Id[] }): Id[] => args),
    // TypeParams:2
    option(wrapper('<', list(',', many('args', 'id'))), ({ args }: { args: Id[] }): Id[] => args),
]);

grammar.add('TypeArgs', [
    // TypeArgs:1
    option(
        wrapper('(', list(',', many('args', 'Type'))),
        ({ args }: { args: Type[] }): Type[] => args,
    ),
    // TypeArgs:2
    option(
        wrapper('<', list(',', many('args', 'Type'))),
        ({ args }: { args: Type[] }): Type[] => args,
    ),
]);

grammar.add('TypeDecl', [
    // TypeDecl:1
    option(
        list(' ', lit('type'), lit('resource'), b('name', 'id')),
        ({ name, node }: { name: Id; node: Node }): TypeDecl => ({
            type: 'nominal',
            name,
            resource: true,
            backing: {
                type: 'constr',
                name: {
                    type: 'id',
                    text: 'U64',
                    invented: true,
                    loc: node.loc,
                },
                loc: node.loc,
            },
            loc: node.loc,
        }),
    ),
    // TypeDecl:2
    option(
        list(' ', lit('alias'), b('name', 'id'), lit('='), rest('alias', 'Type', false)),
        ({ name, alias, node }: { name: Id; alias: Type; node: Node }): TypeDecl => ({
            type: 'type-alias',
            name,
            alias,
            loc: node.loc,
        }),
    ),
    // TypeDecl:3
    option(
        list(
            ' ',
            lit('alias'),
            list('', b('name', 'id'), b('args', 'TypeParams')),
            lit('='),
            rest('alias', 'Type', false),
        ),
        ({
            name,
            args,
            alias,
            node,
        }: {
            name: Id;
            args: Id[];
            alias: Type;
            node: Node;
        }): TypeDecl => ({
            type: 'type-alias',
            name,
            args,
            alias,
            loc: node.loc,
        }),
    ),
    // TypeDecl:4
    option(
        list(' ', lit('type'), b('name', 'id'), lit('='), rest('backing', 'Type', false)),
        ({ name, backing, node }: { name: Id; backing: Type; node: Node }): TypeDecl => ({
            type: 'nominal',
            name,
            backing,
            loc: node.loc,
        }),
    ),
    // TypeDecl:5
    option(
        list(
            ' ',
            lit('type'),
            list('', b('name', 'id'), b('args', 'TypeParams')),
            lit('='),
            rest('backing', 'Type', false),
        ),
        ({
            name,
            args,
            backing,
            node,
        }: {
            name: Id;
            args: Id[];
            backing: Type;
            node: Node;
        }): TypeDecl => ({
            type: 'nominal',
            name,
            args,
            backing,
            loc: node.loc,
        }),
    ),
    // TypeDecl:6
    option(
        list(
            ' ',
            lit('type'),
            lit('linear'),
            b('name', 'id'),
            lit('='),
            rest('backing', 'Type', false),
        ),
        ({ name, backing, node }: { name: Id; backing: Type; node: Node }): TypeDecl => ({
            type: 'nominal',
            name,
            backing,
            linear: true,
            loc: node.loc,
        }),
    ),
    // TypeDecl:7
    option(
        list(
            ' ',
            lit('type'),
            lit('linear'),
            list('', b('name', 'id'), b('args', 'TypeParams')),
            lit('='),
            rest('backing', 'Type', false),
        ),
        ({
            name,
            args,
            backing,
            node,
        }: {
            name: Id;
            args: Id[];
            backing: Type;
            node: Node;
        }): TypeDecl => ({
            type: 'nominal',
            name,
            args,
            backing,
            linear: true,
            loc: node.loc,
        }),
    ),
    // TypeDecl:8
    option(
        list(
            ' ',
            lit('type'),
            lit('opaque'),
            b('name', 'id'),
            lit('='),
            rest('backing', 'Type', false),
        ),
        ({ name, backing, node }: { name: Id; backing: Type; node: Node }): TypeDecl => ({
            type: 'nominal',
            name,
            backing,
            opaque: true,
            loc: node.loc,
        }),
    ),
    // TypeDecl:9
    option(
        list(
            ' ',
            lit('type'),
            lit('opaque'),
            list('', b('name', 'id'), b('args', 'TypeParams')),
            lit('='),
            rest('backing', 'Type', false),
        ),
        ({
            name,
            args,
            backing,
            node,
        }: {
            name: Id;
            args: Id[];
            backing: Type;
            node: Node;
        }): TypeDecl => ({
            type: 'nominal',
            name,
            args,
            backing,
            opaque: true,
            loc: node.loc,
        }),
    ),
    // TypeDecl:10
    option(
        list(
            ' ',
            lit('type'),
            lit('linear'),
            lit('opaque'),
            b('name', 'id'),
            lit('='),
            rest('backing', 'Type', false),
        ),
        ({ name, backing, node }: { name: Id; backing: Type; node: Node }): TypeDecl => ({
            type: 'nominal',
            name,
            backing,
            linear: true,
            opaque: true,
            loc: node.loc,
        }),
    ),
    // TypeDecl:11
    option(
        list(
            ' ',
            lit('type'),
            lit('linear'),
            lit('opaque'),
            list('', b('name', 'id'), b('args', 'TypeParams')),
            lit('='),
            rest('backing', 'Type', false),
        ),
        ({
            name,
            args,
            backing,
            node,
        }: {
            name: Id;
            args: Id[];
            backing: Type;
            node: Node;
        }): TypeDecl => ({
            type: 'nominal',
            name,
            args,
            backing,
            linear: true,
            opaque: true,
            loc: node.loc,
        }),
    ),
]);

function pcons(items: Pat[], loc: number) {
    let last = items[items.length - 1];
    for (let i = items.length - 2; i >= 0; i--) {
        last = {
            type: 'constructor',
            name: 'cons',
            args: [items[i], last],
            loc,
        };
    }
    return last;
}

function lensCons(items: Lens[], tail: Lens | undefined, loc: number): Lens {
    return items.reduceRight<Lens>(
        (rest, item) => ({
            type: 'constructor',
            name: 'cons',
            args: [item, rest],
            loc,
        }),
        tail ?? { type: 'constructor', name: 'nil', args: [], loc },
    );
}

function spread(list: Linear): Linear {
    return { ...list, spread: true } as Linear;
}

function econs(items: Linear[], loc: number) {
    let last = items[items.length - 1];
    for (let i = items.length - 2; i >= 0; i--) {
        last = {
            type: 'constructor',
            name: 'cons',
            args: [items[i], last],
            loc,
        };
    }
    return last;
}

grammar.add('Pat', [
    // Pat:1
    option(lit('_'), ({ node }: { node: Node }): Pat => ({ type: 'drop', loc: node.loc })),
    // Pat:2
    option(b('bool', /^true$|^false$/), ({ bool, node }: { bool: Id; node: Node }): Pat => ({
        type: 'bool',
        loc: node.loc,
        value: bool.text === 'true',
    })),
    // Pat:3
    option(re(/^'/), ({ node }: { node: Node }): Pat => ({
        type: 'char',
        value: decodeChar((node as Id).text),
        loc: node.loc,
    })),
    // Pat:4
    option(
        list('', b('one', /^[0-9]+$/), lit('.'), b('two', /^[0-9]+$/)),
        ({ one, two, node }: { one: Id; two: Id; node: Node }): Pat => ({
            type: 'number',
            value: +(one.text + '.' + two.text),
            loc: node.loc,
        }),
    ),
    // Pat:5
    option(re(/^[0-9]+$/), ({ node }: { node: Node }): Pat => ({
        type: 'number',
        value: +(node as Id).text,
        int: (node as Id).text,
        loc: node.loc,
    })),
    // Pat:6
    option(re(/^0x[0-9a-fA-F]+$/), ({ node }: { node: Node }): Pat => ({
        type: 'number',
        value: Number((node as Id).text),
        int: String(BigInt((node as Id).text)),
        loc: node.loc,
    })),
    // Pat:7
    option(b('name', /^[A-Z]/), ({ name, node }: { name: Id; node: Node }): Pat => ({
        type: 'constructor',
        name: name.text,
        args: [],
        loc: node.loc,
    })),
    // Pat:8
    option(
        list('', b('of', /^[A-Z]/), lit('.'), b('name', /^[A-Z]/)),
        ({ of, name, node }: { of: Id; name: Id; node: Node }): Pat => ({
            type: 'constructor',
            name: name.text,
            of: dottedName([of]),
            args: [],
            loc: node.loc,
            tagAt: { loc: name.loc, ...endOf(name) },
        }),
    ),
    // Pat:9
    option(
        list(
            '',
            b('of', /^[A-Z]/),
            lit('.'),
            b('name', /^[A-Z]/),
            wrapper('(', list(',', many('args', 'Pat'))),
        ),
        ({ of, name, args, node }: { of: Id; name: Id; args: Pat[]; node: Node }): Pat => ({
            type: 'constructor',
            name: name.text,
            of: dottedName([of]),
            args,
            loc: node.loc,
            tagAt: { loc: name.loc, ...endOf(name) },
        }),
    ),
    // Pat:10
    option(
        list('', b('of', /^[A-Z]/), lit('.'), wrapper('(', list(',', many('args', 'Pat')))),
        ({ of, args, node }: { of: Id; args: Pat[]; node: Node }): Pat =>
            wrapped(of, args, node.loc),
    ),
    // Pat:11
    option(
        list('', b('of', /^[A-Z]/), lit('.'), wrapper('(', null)),
        ({ of, node }: { of: Id; node: Node }): Pat => wrapped(of, [], node.loc),
    ),
    // Pat:12
    option(
        list('', b('of', /^[A-Z]/), lit('.'), wrapper('{', list(',', many('fields', 'PatField')))),
        ({ of, fields, node }: { of: Id; fields: PatField[]; node: Node }): Pat =>
            wrapped(of, [precord(fields, node.loc)], node.loc),
    ),
    // Pat:13
    option(
        list('', b('of', /^[A-Z]/), lit('.'), wrapper('{', b('one', 'PatField'))),
        ({ of, one, node }: { of: Id; one: PatField; node: Node }): Pat =>
            wrapped(of, [precord([one], node.loc)], node.loc),
    ),
    // Pat:14
    option(
        list(
            '',
            b('first', /^[A-Z]/),
            lit('.'),
            b('second', /^[A-Z]/),
            rest('parts', 'PatPart', true),
        ),
        ({
            first,
            second,
            parts,
            node,
        }: {
            first: Id;
            second: Id;
            parts: PatPart[];
            node: Node;
        }): Pat => dottedPat(first, second, parts, node.loc),
    ),
    // Pat:15
    option(b('text', 'id'), ({ text, node }: { text: Id; node: Node }): Pat => ({
        type: 'id',
        text: text.text,
        loc: node.loc,
        sourceName: sourceName(text),
    })),
    // Pat:16
    option(
        list('', lit('~'), b('inner', 'Pat')),
        ({ inner, node }: { inner: Pat; node: Node }): Pat => ({
            type: 'lens',
            inner,
            loc: node.loc,
        }),
    ),
    // Pat:17
    option(
        list('', lit('~'), rest('inner', 'Pat', false)),
        ({ inner, node }: { inner: Pat; node: Node }): Pat => ({
            type: 'lens',
            inner,
            loc: node.loc,
        }),
    ),
    // Pat:18
    option(
        list('', b('name', 'id'), wrapper('(', list(',', many('args', 'Pat')))),
        ({ name, args, node }: { name: Id; args: Pat[]; node: Node }): Pat => ({
            type: 'constructor',
            name: name.text,
            args,
            loc: node.loc,
        }),
    ),
    // Pat:19
    option(
        wrapper('{', list(',', many('fields', 'PatField'))),
        ({ fields, node }: { fields: PatField[]; node: Node }): Pat => precord(fields, node.loc),
    ),
    // Pat:20
    option(
        wrapper('{', b('one', 'PatField')),
        ({ one, node }: { one: PatField; node: Node }): Pat => precord([one], node.loc),
    ),
    // Pat:21
    option(
        wrapper('(', list(',', many('items', 'Pat'))),
        ({ items, node }: { items: Pat[]; node: Node }): Pat =>
            items.length === 1 ? items[0] : { type: 'tuple', items, loc: node.loc },
    ),
    // Pat:22
    option(wrapper('(', null), ({ node }: { node: Node }): Pat => ({
        type: 'tuple',
        items: [],
        loc: node.loc,
    })),
    // Pat:23
    option(wrapper('[', null), ({ node }: { node: Node }): Pat => ({
        type: 'constructor',
        name: 'nil',
        args: [],
        loc: node.loc,
    })),
    // Pat:24
    option(
        wrapper('[', list(',', many('items', 'Pat'))),
        ({ items, node }: { items: Pat[]; node: Node }): Pat =>
            pcons(
                [
                    ...items,
                    {
                        type: 'constructor',
                        name: 'nil',
                        args: [],
                        loc: node.loc,
                    },
                ],
                node.loc,
            ),
    ),
    // Pat:25
    option(
        wrapper(
            '[',
            list(',', many('items', 'Pat'), list('', lit('...'), rest('tail', 'Pat', false))),
        ),
        ({ items, tail, node }: { items: Pat[]; tail: Pat; node: Node }): Pat =>
            pcons([...items, tail], node.loc),
    ),
    // Pat:26
    option(list('"', b('text', 'chars')), ({ text, node }: { text: Id; node: Node }): Pat => ({
        type: 'string',
        text: text.text,
        loc: node.loc,
    })),
    // Pat:27
    option(list('"'), ({ node }: { node: Node }): Pat => ({
        type: 'string',
        text: '',
        loc: node.loc,
    })),
    // Pat:28
    option(list('', b('one', 'Pat')), ({ one }: { one: Pat }): Pat => one),
]);

grammar.add('PatPart', [
    // PatPart:1
    option(list('', lit('.'), b('name', /^[A-Z]/)), ({ name }: { name: Id }): PatPart => ({
        kind: 'name',
        name,
        loc: name.loc,
    })),
    // PatPart:2
    option(
        list('', lit('.'), wrapper('(', list(',', many('args', 'Pat')))),
        ({ args, node }: { args: Pat[]; node: Node }): PatPart => ({
            kind: 'wraps',
            args,
            loc: node.loc,
        }),
    ),
    // PatPart:3
    option(
        list('', lit('.'), wrapper('{', list(',', many('fields', 'PatField')))),
        ({ fields, node }: { fields: PatField[]; node: Node }): PatPart => ({
            kind: 'wraps',
            args: [precord(fields, node.loc)],
            loc: node.loc,
        }),
    ),
    // PatPart:4
    option(
        list('', lit('.'), wrapper('{', b('one', 'PatField'))),
        ({ one, node }: { one: PatField; node: Node }): PatPart => ({
            kind: 'wraps',
            args: [precord([one], node.loc)],
            loc: node.loc,
        }),
    ),
    // PatPart:5
    option(
        list('', wrapper('(', list(',', many('args', 'Pat')))),
        ({ args, node }: { args: Pat[]; node: Node }): PatPart => ({
            kind: 'args',
            args,
            loc: node.loc,
        }),
    ),
]);

grammar.add('PathPart', [
    // PathPart:1
    option(
        list('', lit('.'), b('name', 'NominalTypeSegment')),
        ({ name }: { name: Id }): PathPart => name,
    ),
]);

grammar.add('NominalTypeSegment', [
    // NominalTypeSegment:1
    option(b('name', /^[A-Z]/), ({ name }: { name: Id }): Id => name),
]);

grammar.add('TypePart', [
    // TypePart:1
    option(
        list('', lit('.'), b('name', /^[A-Z]/)),
        ({ name, node }: { name: Id; node: Node }): TypePart =>
            ({ kind: 'segment', name, loc: node.loc }) as TypePart,
    ),
    // TypePart:2
    option(
        list('', lit('/')),
        ({ node }: { node: Node }): TypePart =>
            ({ kind: 'over', fixed: false, loc: node.loc }) as TypePart,
    ),
    // TypePart:3
    option(
        list('', lit('/=')),
        ({ node }: { node: Node }): TypePart =>
            ({ kind: 'over', fixed: true, loc: node.loc }) as TypePart,
    ),
    // TypePart:4
    option(
        list('', b('args', 'TypeArgs')),
        ({ args, node }: { args: Type[]; node: Node }): TypePart =>
            ({ kind: 'args', args, loc: node.loc }) as TypePart,
    ),
    // TypePart:5
    option(
        list('', b('name', 'id')),
        ({ name, node }: { name: Id; node: Node }): TypePart =>
            ({ kind: 'word', name, loc: node.loc }) as TypePart,
    ),
    // TypePart:6
    option(
        list('', b('union', 'TypeUnion')),
        ({ union, node }: { union: TypeUnion; node: Node }): TypePart =>
            ({ kind: 'type', type: union, loc: node.loc }) as TypePart,
    ),
    // TypePart:7
    option(
        list('', b('record', 'TypeRecord')),
        ({ record, node }: { record: TypeRecord; node: Node }): TypePart =>
            ({ kind: 'type', type: record, loc: node.loc }) as TypePart,
    ),
]);

grammar.add('TypeSegment', [
    // TypeSegment:1
    option(
        list('', lit('.'), b('name', /^[A-Z]/)),
        ({ name, node }: { name: Id; node: Node }): TypeSegment =>
            ({ kind: 'segment', name, loc: node.loc }) as TypePart,
    ),
]);

grammar.add('EffectfulRun', [
    // EffectfulRun:1
    option(
        list('', lit('~'), rest('rest', 'EffectfulRun', false)),
        ({ rest, node }: { rest: EffectfulRun; node: Node }): EffectfulRun =>
            [{ kind: 'borrow', fixed: false, loc: node.loc }, ...rest] as TypePart[],
    ),
    // EffectfulRun:2
    option(
        list('', lit('='), rest('rest', 'EffectfulRun', false)),
        ({ rest, node }: { rest: EffectfulRun; node: Node }): EffectfulRun =>
            [{ kind: 'borrow', fixed: true, loc: node.loc }, ...rest] as TypePart[],
    ),
    // EffectfulRun:3
    option(
        list(
            '',
            b('head', 'id'),
            lit('.'),
            b('second', /^[A-Z]/),
            rest('rest', 'EffectfulAfterDotted', false),
        ),
        ({
            head,
            second,
            rest,
        }: {
            head: Id;
            second: Id;
            rest: EffectfulAfterDotted;
        }): EffectfulRun =>
            [
                { kind: 'word', name: head, loc: head.loc },
                { kind: 'segment', name: second, loc: second.loc },
                ...rest,
            ] as TypePart[],
    ),
    // EffectfulRun:4
    option(
        list('', b('word', 'EffectfulName'), rest('rest', 'EffectfulAfterName', false)),
        ({ word, rest }: { word: EffectfulName; rest: EffectfulAfterName }): EffectfulRun =>
            [word, ...rest] as TypePart[],
    ),
    // EffectfulRun:5
    option(
        list('', b('tuple', 'TypeTuple'), rest('rest', 'EffectfulContinuation', false)),
        ({
            tuple,
            rest,
            node,
        }: {
            tuple: TypeTuple;
            rest: EffectfulContinuation;
            node: Node;
        }): EffectfulRun => [{ kind: 'type', type: tuple, loc: node.loc }, ...rest] as TypePart[],
    ),
    // EffectfulRun:6
    option(
        list('', b('union', 'TypeUnion'), rest('rest', 'EffectfulContinuation', false)),
        ({
            union,
            rest,
            node,
        }: {
            union: TypeUnion;
            rest: EffectfulContinuation;
            node: Node;
        }): EffectfulRun => [{ kind: 'type', type: union, loc: node.loc }, ...rest] as TypePart[],
    ),
    // EffectfulRun:7
    option(
        list('', b('record', 'TypeRecord'), rest('rest', 'EffectfulContinuation', false)),
        ({
            record,
            rest,
            node,
        }: {
            record: TypeRecord;
            rest: EffectfulContinuation;
            node: Node;
        }): EffectfulRun => [{ kind: 'type', type: record, loc: node.loc }, ...rest] as TypePart[],
    ),
]);

grammar.add('EffectfulName', [
    // EffectfulName:1
    option(
        b('name', 'id'),
        ({ name, node }: { name: Id; node: Node }): EffectfulName =>
            ({ kind: 'word', name, loc: node.loc }) as TypePart,
    ),
]);

grammar.add('EffectfulSegmentName', [
    // EffectfulSegmentName:1
    option(
        b('name', /^[A-Z]/),
        ({ name, node }: { name: Id; node: Node }): EffectfulSegmentName =>
            ({ kind: 'segment', name, loc: node.loc }) as TypePart,
    ),
]);

grammar.add('EffectfulAfterName', [
    // EffectfulAfterName:1
    option(
        list('', b('args', 'TypeArgs'), rest('rest', 'EffectfulContinuation', false)),
        ({
            args,
            rest,
            node,
        }: {
            args: Type[];
            rest: EffectfulContinuation;
            node: Node;
        }): EffectfulAfterName => [{ kind: 'args', args, loc: node.loc }, ...rest] as TypePart[],
    ),
    // EffectfulAfterName:2
    option(
        b('c', 'EffectfulContinuation'),
        ({ c }: { c: EffectfulContinuation }): EffectfulAfterName => c,
    ),
]);

grammar.add('EffectfulAfterDotted', [
    // EffectfulAfterDotted:1
    option(
        list(
            '',
            lit('.'),
            b('seg', 'EffectfulSegmentName'),
            rest('rest', 'EffectfulAfterDotted', false),
        ),
        ({
            seg,
            rest,
        }: {
            seg: EffectfulSegmentName;
            rest: EffectfulAfterDotted;
        }): EffectfulAfterDotted => [seg, ...rest] as TypePart[],
    ),
    // EffectfulAfterDotted:2
    option(
        list('', b('args', 'TypeArgs'), rest('rest', 'EffectfulContinuation', false)),
        ({
            args,
            rest,
            node,
        }: {
            args: Type[];
            rest: EffectfulContinuation;
            node: Node;
        }): EffectfulAfterDotted => [{ kind: 'args', args, loc: node.loc }, ...rest] as TypePart[],
    ),
    // EffectfulAfterDotted:3
    option(
        b('c', 'EffectfulContinuation'),
        ({ c }: { c: EffectfulContinuation }): EffectfulAfterDotted => c,
    ),
]);

grammar.add('EffectfulContinuation', [
    // EffectfulContinuation:1
    option(
        list('', lit('/'), rest('rest', 'EffectfulRun', false)),
        ({ rest, node }: { rest: EffectfulRun; node: Node }): EffectfulContinuation =>
            [{ kind: 'over', fixed: false, loc: node.loc }, ...rest] as TypePart[],
    ),
    // EffectfulContinuation:2
    option(
        list('', lit('/='), rest('rest', 'EffectfulRun', false)),
        ({ rest, node }: { rest: EffectfulRun; node: Node }): EffectfulContinuation =>
            [{ kind: 'over', fixed: true, loc: node.loc }, ...rest] as TypePart[],
    ),
    // EffectfulContinuation:3
    option(
        list('', lit('!'), b('name', 'id'), rest('extra', 'TypeSegment', true)),
        ({
            name,
            extra,
            node,
        }: {
            name: Id;
            extra: TypeSegment[];
            node: Node;
        }): EffectfulContinuation => effectPart(name, extra, true, node.loc),
    ),
    // EffectfulContinuation:4
    option(
        list('', lit('!'), wrapper('[', null), rest('extra', 'TypeSegment', true)),
        ({ extra, node }: { extra: TypeSegment[]; node: Node }): EffectfulContinuation =>
            effectPart(undefined, extra, false, node.loc),
    ),
    // EffectfulContinuation:5
    option(
        list(
            '',
            lit('!'),
            wrapper('[', list(',', many('effects', 'EffectTerm'))),
            rest('extra', 'TypeSegment', true),
        ),
        ({
            effects,
            extra,
            node,
        }: {
            effects: EffectTerm[];
            extra: TypeSegment[];
            node: Node;
        }): EffectfulContinuation => effectPart(undefined, extra, false, node.loc, effects),
    ),
    // EffectfulContinuation:6
    option(
        list(
            '',
            lit('!'),
            wrapper('[', list('\n', many('effects', 'EffectTerm'))),
            rest('extra', 'TypeSegment', true),
        ),
        ({
            effects,
            extra,
            node,
        }: {
            effects: EffectTerm[];
            extra: TypeSegment[];
            node: Node;
        }): EffectfulContinuation => effectPart(undefined, extra, false, node.loc, effects),
    ),
    // EffectfulContinuation:7
    option(
        list(
            '',
            lit('!'),
            wrapper('[', b('one', 'EffectTerm')),
            rest('extra', 'TypeSegment', true),
        ),
        ({
            one,
            extra,
            node,
        }: {
            one: EffectTerm;
            extra: TypeSegment[];
            node: Node;
        }): EffectfulContinuation => effectPart(undefined, extra, false, node.loc, [one]),
    ),
]);

grammar.add('TypeTuple', [
    // TypeTuple:1
    option(
        wrapper('(', list(',', many('items', 'Type'))),
        ({ items, node }: { items: Type[]; node: Node }): TypeTuple =>
            items.length === 1 ? items[0] : ({ type: 'tuple', items, loc: node.loc } as Type),
    ),
    // TypeTuple:2
    option(wrapper('(', null), ({ node }: { node: Node }): TypeTuple => ({
        type: 'tuple',
        items: [],
        loc: node.loc,
    })),
]);

grammar.add('TypeUnion', [
    // TypeUnion:1
    option(wrapper('[', null), ({ node }: { node: Node }): TypeUnion => tunion([], node.loc)),
    // TypeUnion:2
    option(
        wrapper('[', list(',', many('items', 'UnionPart'))),
        ({ items, node }: { items: UnionPart[]; node: Node }): TypeUnion => tunion(items, node.loc),
    ),
    // TypeUnion:3
    option(
        wrapper('[', list('\n', many('items', 'UnionPart'))),
        ({ items, node }: { items: UnionPart[]; node: Node }): TypeUnion => tunion(items, node.loc),
    ),
    // TypeUnion:4
    option(
        wrapper('[', b('one', 'UnionPart')),
        ({ one, node }: { one: UnionPart; node: Node }): TypeUnion => tunion([one], node.loc),
    ),
]);

grammar.add('TypeRecord', [
    // TypeRecord:1
    option(
        wrapper('{', list(',', many('fields', 'TypeField'))),
        ({ fields, node }: { fields: TypeField[]; node: Node }): TypeRecord =>
            trecord(fields, node.loc),
    ),
    // TypeRecord:2
    option(
        wrapper('{', b('one', 'TypeField')),
        ({ one, node }: { one: TypeField; node: Node }): TypeRecord => trecord([one], node.loc),
    ),
]);

grammar.add('LensPart', [
    // LensPart:1
    option(
        list('', lit('.'), b('name', /^[a-z_]/), wrapper('(', list(',', many('args', 'Term')))),
        ({ name, args, node }: { name: Id; args: Term[]; node: Node }): LensPart => ({
            kind: 'call',
            name,
            args,
            loc: node.loc,
        }),
    ),
    // LensPart:2
    option(list('', lit('.'), b('name', /^[A-Z]/)), ({ name }: { name: Id }): LensPart => ({
        kind: 'name',
        name,
        loc: name.loc,
    })),
    // LensPart:3
    option(
        list('', lit('.'), wrapper('(', list(',', many('args', 'Lens')))),
        ({ args, node }: { args: Lens[]; node: Node }): LensPart => ({
            kind: 'wraps',
            args,
            loc: node.loc,
        }),
    ),
    // LensPart:4
    option(
        list('', wrapper('(', list(',', many('args', 'Lens')))),
        ({ args, node }: { args: Lens[]; node: Node }): LensPart => ({
            kind: 'args',
            args,
            loc: node.loc,
        }),
    ),
]);

grammar.add(
    'TypeField',
    [
        // TypeField:1
        option(list('', lit('...'), lit('_')), ({ node }: { node: Node }): TypeField => ({
            rest: { type: 'id', text: '_', loc: node.loc } as Id,
            loc: node.loc,
        })),
        // TypeField:2
        option(
            list('', lit('...'), b('rest', 'id')),
            ({ rest, node }: { rest: Id; node: Node }): TypeField => ({ rest, loc: node.loc }),
        ),
        // TypeField:3
        option(
            list(
                '',
                lit('...'),
                b('first', /^[A-Z]/),
                lit('.'),
                b('second', /^[A-Z]/),
                rest('more', 'PathPart', true),
            ),
            ({
                first,
                second,
                more,
                node,
            }: {
                first: Id;
                second: Id;
                more: PathPart[];
                node: Node;
            }): TypeField => ({
                rest: dottedName([first, second, ...more]),
                loc: node.loc,
            }),
        ),
        // TypeField:4
        option(
            list(
                ':',
                b('name', 'id'),
                list(' ', b('type', 'Type'), lit('='), rest('value', 'Linear', false)),
            ),
            ({
                name,
                type,
                value,
                node,
            }: {
                name: Id;
                type: Type;
                value: Linear;
                node: Node;
            }): TypeField => ({
                name: name.text,
                type,
                default: value,
                loc: node.loc,
            }),
        ),
        // TypeField:5
        option(
            list(':', b('name', 'id'), b('type', 'Type')),
            ({ name, type, node }: { name: Id; type: Type; node: Node }): TypeField => ({
                name: name.text,
                type,
                loc: node.loc,
            }),
        ),
    ],
    { layout: 'value' },
);

grammar.add('Needs', [
    // Needs:1
    option(wrapper('{', null), (): Needs => [] as NeedsItem[]),
    // Needs:2
    option(
        wrapper('{', list(',', many('items', 'NeedsItem'))),
        ({ items }: { items: NeedsItem[] }): Needs => items,
    ),
    // Needs:3
    option(wrapper('{', b('one', 'NeedsItem')), ({ one }: { one: NeedsItem }): Needs => [one]),
]);

grammar.add('EffectTerm', [
    // EffectTerm:1
    option(b('name', 'id'), ({ name, node }: { name: Id; node: Node }): EffectTerm => ({
        name,
        loc: node.loc,
    })),
    // EffectTerm:2
    option(
        list('', lit('...'), b('name', 'id')),
        ({ name, node }: { name: Id; node: Node }): EffectTerm => ({ name, loc: node.loc }),
    ),
    // EffectTerm:3
    option(
        list(
            '',
            b('first', /^[A-Z]/),
            lit('.'),
            b('second', /^[A-Z]/),
            rest('more', 'PathPart', true),
        ),
        ({
            first,
            second,
            more,
            node,
        }: {
            first: Id;
            second: Id;
            more: PathPart[];
            node: Node;
        }): EffectTerm => ({
            name: dottedName([first, second, ...more]),
            loc: node.loc,
        }),
    ),
]);

grammar.add('NeedsItem', [
    // NeedsItem:1
    option(
        list('', lit('!'), b('name', 'id')),
        ({ name, node }: { name: Id; node: Node }): NeedsItem => ({
            effects: [{ name, loc: node.loc }],
            loc: node.loc,
        }),
    ),
    // NeedsItem:2
    option(
        list(
            '',
            lit('!'),
            b('first', /^[A-Z]/),
            lit('.'),
            b('second', /^[A-Z]/),
            rest('more', 'PathPart', true),
        ),
        ({
            first,
            second,
            more,
            node,
        }: {
            first: Id;
            second: Id;
            more: PathPart[];
            node: Node;
        }): NeedsItem => ({
            effects: [
                {
                    name: dottedName([first, second, ...more]),
                    loc: node.loc,
                },
            ],
            loc: node.loc,
        }),
    ),
    // NeedsItem:3
    option(list('', lit('!'), wrapper('[', null)), ({ node }: { node: Node }): NeedsItem => ({
        effects: [],
        loc: node.loc,
    })),
    // NeedsItem:4
    option(
        list('', lit('!'), wrapper('[', list(',', many('effects', 'EffectTerm')))),
        ({ effects, node }: { effects: EffectTerm[]; node: Node }): NeedsItem => ({
            effects,
            loc: node.loc,
        }),
    ),
    // NeedsItem:5
    option(
        list('', lit('!'), wrapper('[', list('\n', many('effects', 'EffectTerm')))),
        ({ effects, node }: { effects: EffectTerm[]; node: Node }): NeedsItem => ({
            effects,
            loc: node.loc,
        }),
    ),
    // NeedsItem:6
    option(
        list('', lit('!'), wrapper('[', b('one', 'EffectTerm'))),
        ({ one, node }: { one: EffectTerm; node: Node }): NeedsItem => ({
            effects: [one],
            loc: node.loc,
        }),
    ),
    // NeedsItem:7
    option(b('field', 'TypeField'), ({ field }: { field: TypeField }): NeedsItem => field),
    // NeedsItem:8
    option(b('type', 'Type'), ({ type, node }: { type: Type; node: Node }): NeedsItem => ({
        include: type,
        loc: node.loc,
    })),
]);

grammar.add('UnionPart', [
    // UnionPart:1
    option(list('', lit('...'), lit('_')), ({ node }: { node: Node }): UnionPart => ({
        rest: { type: 'id', text: '_', loc: node.loc } as Id,
        loc: node.loc,
    })),
    // UnionPart:2
    option(
        list('', lit('...'), b('rest', 'id')),
        ({ rest, node }: { rest: Id; node: Node }): UnionPart => ({ rest, loc: node.loc }),
    ),
    // UnionPart:3
    option(
        list(
            '',
            lit('...'),
            b('first', /^[A-Z]/),
            lit('.'),
            b('second', /^[A-Z]/),
            rest('more', 'PathPart', true),
        ),
        ({
            first,
            second,
            more,
            node,
        }: {
            first: Id;
            second: Id;
            more: PathPart[];
            node: Node;
        }): UnionPart => ({
            rest: dottedName([first, second, ...more]),
            loc: node.loc,
        }),
    ),
    // UnionPart:4
    option(b('name', /^[A-Z]/), ({ name, node }: { name: Id; node: Node }): UnionPart => ({
        name: name.text,
        args: [],
        loc: node.loc,
    })),
    // UnionPart:5
    option(
        list('', b('name', /^[A-Z]/), wrapper('(', list(',', many('args', 'Type')))),
        ({ name, args, node }: { name: Id; args: Type[]; node: Node }): UnionPart => ({
            name: name.text,
            args,
            loc: node.loc,
        }),
    ),
]);

function applied(name: Id, args: Type[], loc: number): Type {
    return { type: 'constr', name, args, loc };
}

function tunion(items: UnionPart[], loc: number): Type {
    const last = items[items.length - 1];
    const rest = last && 'rest' in last ? last.rest : undefined;
    const cases = rest ? items.slice(0, -1) : items;
    if (cases.some((c) => 'rest' in c)) fault('`...` must be the last part of a union type');
    return {
        type: 'union',
        cases: cases as Extract<UnionPart, { name: string }>[],
        ...(rest ? { rest } : {}),
        loc,
    };
}

function mutType(value: Type, loc: number): Type {
    if (value.type === 'borrows') return { ...value, result: mutType(value.result, loc) };
    return value.type === 'lens' && !value.access
        ? { ...value, access: 'mut' }
        : { type: 'mut', value, loc };
}

function ownType(value: Type, loc: number): Type {
    if (value.type === 'borrows') return { ...value, result: ownType(value.result, loc) };
    if (value.type !== 'lens' || value.access)
        fault('`own` marks a lens type, as in `own ~A`', {
            loc: (value as { loc?: number }).loc ?? loc,
        });
    return { ...value, access: 'own' };
}

function ownArg(pat: Pat, typ?: Type): FnArg {
    if (pat.type !== 'lens') fault('`own` marks a lens parameter, as in `own ~x`', pat);
    return { pat, ...(typ ? { typ } : {}), own: true };
}

function kinded(value: Type, kind: 'once' | 'linear'): Type {
    if (value.type !== 'fn' || value.kind)
        fault('`' + kind + '` is written before a function type, as in `' + kind + ' () => a`');
    return { ...value, kind };
}

function borrowing(result: Type, names: Id[], loc: number): Type {
    return {
        type: 'borrows',
        result,
        names: names.map((name) => ({ text: name.text, ...sourceName(name) })),
        loc,
    };
}

function arrow(params: TypeParam[], body: Type, needs?: NeedsItem[], loc?: number): Type {
    const clause = body.type === 'borrows' ? body : undefined;
    return {
        type: 'fn',
        args: params.map((p) => p.type),
        ...(params.some((p) => p.label) ? { labels: params.map((p) => p.label) } : {}),
        ...(needs ? { needs } : {}),
        body: clause ? clause.result : body,
        ...(clause ? { borrows: { names: clause.names, loc: clause.loc } } : {}),
        ...(loc === undefined ? {} : { loc }),
    } as Type;
}

function trecord(items: TypeField[], loc: number): Type {
    const last = items[items.length - 1];
    const rest = last && 'rest' in last ? last.rest : undefined;
    const fields = rest ? items.slice(0, -1) : items;
    if (fields.some((f) => 'rest' in f)) fault('`...` must be the last part of a record type');
    return {
        type: 'record',
        fields: fields as Extract<TypeField, { name: string }>[],
        ...(rest ? { rest } : {}),
        loc,
    };
}

function precord(items: PatField[], loc: number): Pat {
    const last = items[items.length - 1];
    const rest = last && 'rest' in last ? last.rest : undefined;
    const fields = rest ? items.slice(0, -1) : items;
    if (fields.some((f) => 'rest' in f))
        fault('`...rest` must be the last part of a record pattern');
    return {
        type: 'record',
        fields: fields as Extract<PatField, { name: string }>[],
        ...(rest ? { rest } : {}),
        loc,
    };
}

grammar.add(
    'PatField',
    [
        // PatField:1
        option(
            list('', lit('...'), b('rest', 'Pat')),
            ({ rest, node }: { rest: Pat; node: Node }): PatField => ({ rest, loc: node.loc }),
        ),
        // PatField:2
        option(
            list(':', b('name', 'id'), b('pat', 'Pat')),
            ({ name, pat, node }: { name: Id; pat: Pat; node: Node }): PatField => ({
                name: name.text,
                pat,
                loc: node.loc,
            }),
        ),
        // PatField:3
        option(b('name', 'id'), ({ name, node }: { name: Id; node: Node }): PatField => ({
            name: name.text,
            pat: {
                type: 'id',
                text: name.text,
                loc: node.loc,
                sourceName: sourceName(name),
            } as Pat,
            loc: node.loc,
        })),
    ],
    { layout: 'value' },
);

grammar.add(
    'RecordField',
    [
        // RecordField:1
        option(
            list(':', b('name', 'id'), b('value', 'Linear')),
            ({ name, value, node }: { name: Id; value: Linear; node: Node }): RecordField => ({
                kind: 'field',
                op: 'extend',
                name: name.text,
                value,
                loc: node.loc,
            }),
        ),
    ],
    { layout: 'value' },
);

grammar.add('RecordItem', [
    // RecordItem:1
    option(
        list('', lit('...'), b('head', 'Linear'), rest('suffixes', 'LinearOps', true)),
        ({
            head,
            suffixes,
            node,
        }: {
            head: Linear;
            suffixes: LinearOps[];
            node: Node;
        }): RecordItem => ({
            kind: 'spread',
            value: handleSuffixes(head, suffixes),
            loc: node.loc,
        }),
    ),
    // RecordItem:2
    option(
        list(' ', list('', lit('-'), b('name', 'id')), lit('='), rest('value', 'Linear', false)),
        ({ name, value, node }: { name: Id; value: Linear; node: Node }): RecordItem => ({
            kind: 'field',
            op: 'replace',
            name: name.text,
            value,
            loc: node.loc,
        }),
    ),
    // RecordItem:3
    option(
        list('', lit('-'), b('name', 'id')),
        ({ name, node }: { name: Id; node: Node }): RecordItem => ({
            kind: 'field',
            op: 'remove',
            name: name.text,
            loc: node.loc,
        }),
    ),
    // RecordItem:4
    option(
        list(' ', b('name', 'id'), lit('='), rest('value', 'Linear', false)),
        ({ name, value, node }: { name: Id; value: Linear; node: Node }): RecordItem => ({
            kind: 'field',
            op: 'update',
            name: name.text,
            value,
            loc: node.loc,
        }),
    ),
    // RecordItem:5
    option(b('field', 'RecordField'), ({ field }: { field: RecordField }): RecordItem => field),
]);

grammar.add('SoleRecordItem', [
    // SoleRecordItem:1
    option(
        list('', lit('...'), b('head', 'Linear'), rest('suffixes', 'LinearOps', true)),
        ({
            head,
            suffixes,
            node,
        }: {
            head: Linear;
            suffixes: LinearOps[];
            node: Node;
        }): SoleRecordItem => ({
            kind: 'spread',
            value: handleSuffixes(head, suffixes),
            loc: node.loc,
        }),
    ),
    // SoleRecordItem:2
    option(b('field', 'RecordField'), ({ field }: { field: RecordField }): SoleRecordItem => field),
]);

function erecord(items: RecordItem[], loc: number): Linear {
    if (items.some((i) => i.kind === 'spread' || i.op !== 'extend'))
        return { type: 'update', items, loc };
    return {
        type: 'record',
        fields: items.map((i) => {
            const { name, value, loc } = i as RecordItem & { name: string; value: Linear };
            return { name, value, loc };
        }),
        loc,
    };
}

grammar.add(
    'TypeParam',
    [
        // TypeParam:1
        option(
            list(':', b('label', 'id'), b('type', 'Type')),
            ({ label, type }: { label: Id; type: Type }): TypeParam => ({
                label: { text: label.text, ...sourceName(label) },
                type,
            }),
        ),
        // TypeParam:2
        option(b('type', 'Type'), ({ type }: { type: Type }): TypeParam => ({ type })),
    ],
    { layout: 'value' },
);

grammar.add('BorrowList', [
    // BorrowList:1
    option(
        wrapper('[', list(',', many('names', 'id'))),
        ({ names }: { names: Id[] }): Id[] => names,
    ),
    // BorrowList:2
    option(wrapper('[', b('name', 'id')), ({ name }: { name: Id }): Id[] => [name]),
    // BorrowList:3
    option(wrapper('[', null), (): Id[] => []),
]);

grammar.add('Type', [
    // Type:1
    option(b('text', 'id'), ({ text, node }: { text: Id; node: Node }): Type => ({
        type: 'id',
        text: text.text,
        loc: node.loc,
    })),
    // Type:2
    option(
        list('', lit('~'), b('left', 'Type')),
        ({ left, node }: { left: Type; node: Node }): Type => ({
            type: 'lens',
            left,
            loc: node.loc,
        }),
    ),
    // Type:3
    option(
        list('', lit('='), b('left', 'Type')),
        ({ left, node }: { left: Type; node: Node }): Type => ({
            type: 'lens',
            left,
            replaceable: false,
            loc: node.loc,
        }),
    ),
    // Type:4
    option(
        list('', b('left', 'Type'), lit('/'), b('right', 'Type')),
        ({ left, right, node }: { left: Type; right: Type; node: Node }): Type => ({
            type: 'lens',
            left,
            right,
            loc: node.loc,
        }),
    ),
    // Type:5
    option(
        list('', b('left', 'Type'), lit('/='), b('right', 'Type')),
        ({ left, right, node }: { left: Type; right: Type; node: Node }): Type => ({
            type: 'lens',
            left,
            right,
            replaceable: false,
            loc: node.loc,
        }),
    ),
    // Type:6
    option(
        list('', b('name', 'id'), b('args', 'TypeArgs')),
        ({ name, args, node }: { name: Id; args: Type[]; node: Node }): Type => ({
            type: 'constr',
            name,
            args,
            loc: node.loc,
        }),
    ),
    // Type:7
    option(
        list('', lit('~'), b('name', 'id'), b('args', 'TypeArgs')),
        ({ name, args, node }: { name: Id; args: Type[]; node: Node }): Type => ({
            type: 'lens',
            left: applied(name, args, name.loc),
            loc: node.loc,
        }),
    ),
    // Type:8
    option(
        list('', lit('='), b('name', 'id'), b('args', 'TypeArgs')),
        ({ name, args, node }: { name: Id; args: Type[]; node: Node }): Type => ({
            type: 'lens',
            left: applied(name, args, name.loc),
            replaceable: false,
            loc: node.loc,
        }),
    ),
    // Type:9
    option(
        list('', b('name', 'id'), b('args', 'TypeArgs'), lit('/'), rest('right', 'Type', false)),
        ({
            name,
            args,
            right,
            node,
        }: {
            name: Id;
            args: Type[];
            right: Type;
            node: Node;
        }): Type => ({
            type: 'lens',
            left: applied(name, args, node.loc),
            right,
            loc: node.loc,
        }),
    ),
    // Type:10
    option(
        list('', b('name', 'id'), b('args', 'TypeArgs'), lit('/='), rest('right', 'Type', false)),
        ({
            name,
            args,
            right,
            node,
        }: {
            name: Id;
            args: Type[];
            right: Type;
            node: Node;
        }): Type => ({
            type: 'lens',
            left: applied(name, args, node.loc),
            right,
            replaceable: false,
            loc: node.loc,
        }),
    ),
    // Type:11
    option(
        list('', b('left', 'Type'), lit('/'), rest('right', 'Type', false)),
        ({ left, right, node }: { left: Type; right: Type; node: Node }): Type => ({
            type: 'lens',
            left,
            right,
            loc: node.loc,
        }),
    ),
    // Type:12
    option(
        list('', b('left', 'Type'), lit('/='), rest('right', 'Type', false)),
        ({ left, right, node }: { left: Type; right: Type; node: Node }): Type => ({
            type: 'lens',
            left,
            right,
            replaceable: false,
            loc: node.loc,
        }),
    ),
    // Type:13
    option(
        list(
            '',
            b('first', /^[A-Z]/),
            lit('.'),
            b('second', /^[A-Z]/),
            rest('parts', 'TypePart', true),
        ),
        ({
            first,
            second,
            parts,
            node,
        }: {
            first: Id;
            second: Id;
            parts: TypePart[];
            node: Node;
        }): Type => dottedType(undefined, first, second, parts, node.loc),
    ),
    // Type:14
    option(
        list(
            '',
            lit('~'),
            b('first', /^[A-Z]/),
            lit('.'),
            b('second', /^[A-Z]/),
            rest('parts', 'TypePart', true),
        ),
        ({
            first,
            second,
            parts,
            node,
        }: {
            first: Id;
            second: Id;
            parts: TypePart[];
            node: Node;
        }): Type => dottedType(false, first, second, parts, node.loc),
    ),
    // Type:15
    option(
        list(
            '',
            lit('='),
            b('first', /^[A-Z]/),
            lit('.'),
            b('second', /^[A-Z]/),
            rest('parts', 'TypePart', true),
        ),
        ({
            first,
            second,
            parts,
            node,
        }: {
            first: Id;
            second: Id;
            parts: TypePart[];
            node: Node;
        }): Type => dottedType(true, first, second, parts, node.loc),
    ),
    // Type:16
    option(list('', b('one', 'Type')), ({ one }: { one: Type }): Type => one),
    // Type:17
    option(b('run', 'EffectfulRun'), ({ run, node }: { run: EffectfulRun; node: Node }): Type =>
        effected(run, node.loc),
    ),
    // Type:18
    option(b('t', 'TypeTuple'), ({ t }: { t: TypeTuple }): Type => t),
    // Type:19
    option(b('u', 'TypeUnion'), ({ u }: { u: TypeUnion }): Type => u),
    // Type:20
    option(b('r', 'TypeRecord'), ({ r }: { r: TypeRecord }): Type => r),
    // Type:21
    option(
        list(' ', lit('mut'), rest('value', 'Type', false)),
        ({ value, node }: { value: Type; node: Node }): Type => mutType(value, node.loc),
    ),
    // Type:22
    option(
        list(' ', lit('own'), rest('value', 'Type', false)),
        ({ value, node }: { value: Type; node: Node }): Type => ownType(value, node.loc),
    ),
    // Type:23
    option(
        list(' ', lit('once'), rest('value', 'Type', false)),
        ({ value }: { value: Type }): Type => kinded(value, 'once'),
    ),
    // Type:24
    option(
        list(' ', lit('linear'), rest('value', 'Type', false)),
        ({ value }: { value: Type }): Type => kinded(value, 'linear'),
    ),
    // Type:25
    option(
        list(
            ' ',
            wrapper('(', list(',', many('args', 'TypeParam'))),
            lit('=>'),
            rest('body', 'Type', false),
        ),
        ({ args, body, node }: { args: TypeParam[]; body: Type; node: Node }): Type =>
            arrow(args, body, undefined, node.loc),
    ),
    // Type:26
    option(
        list(
            ' ',
            wrapper('(', list(',', many('args', 'TypeParam'))),
            list('', lit('='), b('needs', 'Needs'), lit('>')),
            rest('body', 'Type', false),
        ),
        ({
            args,
            needs,
            body,
            node,
        }: {
            args: TypeParam[];
            needs: Needs;
            body: Type;
            node: Node;
        }): Type => arrow(args, body, needs, node.loc),
    ),
    // Type:27
    option(
        list(' ', b('result', 'Type'), lit('borrows'), b('list', 'BorrowList')),
        ({ result, list, node }: { result: Type; list: Id[]; node: Node }): Type =>
            borrowing(result, list, node.loc),
    ),
    // Type:28
    option(list(' ', b('one', 'Type')), ({ one }: { one: Type }): Type => one),
]);

grammar.add('Term', [
    // Term:1
    option(list(' ', b('one', 'Term')), ({ one }: { one: Term }): Term => one),
    // Term:2
    option(list('', lit('~'), rest('lens', 'Lens', false)), ({ lens }: { lens: Lens }): Term => ({
        type: 'lens',
        lens,
    })),
    // Term:3
    option(
        wrapper('{', list('', lit('~'), rest('lens', 'Lens', false))),
        ({ lens }: { lens: Lens }): Term => ({ type: 'lens', lens }),
    ),
    // Term:4
    option(
        list(' ', list('', lit('~'), lit('async')), rest('call', 'Linear', false)),
        ({ call, node }: { call: Linear; node: Node }): Term => ({
            type: 'lens',
            lens: asyncCall(call, node.loc),
        }),
    ),
    // Term:5
    option(
        wrapper('{', list(' ', list('', lit('~'), lit('async')), rest('call', 'Linear', false))),
        ({ call, node }: { call: Linear; node: Node }): Term => ({
            type: 'lens',
            lens: asyncCall(call, node.loc),
        }),
    ),
    // Term:6
    option(b('linear', 'Linear'), ({ linear }: { linear: Linear }): Term => linear),
]);

grammar.add('Lens', [
    // Lens:1
    option(b('text', /^[A-Z]/), ({ text }: { text: Id }): Lens => ({
        type: 'constructor',
        name: text.text,
        args: [],
        loc: text.loc,
    })),
    // Lens:2
    option(b('text', 'id'), ({ text, node }: { text: Id; node: Node }): Lens => ({
        type: 'id',
        text: text.text,
        loc: node.loc,
        sourceName: sourceName(text),
    })),
    // Lens:3
    option(list('', b('one', 'Lens')), ({ one }: { one: Lens }): Lens => one),
    // Lens:4
    option(list(' ', b('one', 'Lens')), ({ one }: { one: Lens }): Lens => one),
    // Lens:5
    option(
        list('', b('fn', /^[A-Z]/), wrapper('(', list(',', many('args', 'Lens')))),
        ({ fn, args }: { fn: Id; args: Lens[] }): Lens => ({
            type: 'constructor',
            name: fn.text,
            args,
            loc: fn.loc,
        }),
    ),
    // Lens:6
    option(
        list(
            '',
            b('of', /^[A-Z]/),
            lit('.'),
            b('fn', /^[A-Z]/),
            wrapper('(', list(',', many('args', 'Lens'))),
        ),
        ({ of, fn, args }: { of: Id; fn: Id; args: Lens[] }): Lens => ({
            type: 'constructor',
            name: fn.text,
            of: { type: 'id', text: of.text, loc: of.loc } as Id,
            args,
            loc: of.loc,
        }),
    ),
    // Lens:7
    option(
        list('', b('of', /^[A-Z]/), lit('.'), wrapper('(', list(',', many('args', 'Lens')))),
        ({ of, args }: { of: Id; args: Lens[] }): Lens => wrapped(of, args, of.loc),
    ),
    // Lens:8
    option(list('', b('of', /^[A-Z]/), lit('.'), wrapper('(', null)), ({ of }: { of: Id }): Lens =>
        wrapped(of, [], of.loc),
    ),
    // Lens:9
    option(
        list(
            '',
            b('of', /^[A-Z]/),
            lit('.'),
            b('name', /^[a-z_]/),
            wrapper('(', list(',', many('args', 'Term'))),
        ),
        ({ of, name, args }: { of: Id; name: Id; args: Term[] }): Lens => ({
            type: 'apply',
            fn: memberOf(constructorNamed(of), name, of.loc),
            args,
            loc: of.loc,
        }),
    ),
    // Lens:10
    option(
        list('', b('fn', 'Linear'), wrapper('(', list(',', many('args', 'Term')))),
        ({ fn, args, node }: { fn: Linear; args: Term[]; node: Node }): Lens => ({
            type: 'apply',
            fn,
            args,
            loc: node.loc,
            ...(methodCandidate(fn) ? { method: methodCandidate(fn) } : {}),
        }),
    ),
    // Lens:11
    option(
        list(
            '',
            b('target', 'id'),
            lit('.'),
            b('name', /^[a-z_]/),
            wrapper('(', list(',', many('args', 'Term'))),
        ),
        ({ target, name, args }: { target: Id; name: Id; args: Term[] }): Lens => ({
            type: 'apply',
            fn: {
                type: 'field',
                target: { type: 'id', text: target.text, loc: target.loc } as Id,
                name: name.text,
                loc: name.loc,
            },
            args,
            loc: target.loc,
            method: { name: name.text, loc: name.loc },
        }),
    ),
    // Lens:12
    option(
        list('', b('target', 'Lens'), rest('ops', 'LensOp', true)),
        ({ target, ops, node }: { target: Lens; ops: LensOp[]; node: Node }): Lens =>
            handleLensOps(target, ops, node.loc),
    ),
    // Lens:13
    option(
        list(
            '',
            b('first', /^[A-Z]/),
            lit('.'),
            b('second', /^[A-Z]/),
            rest('parts', 'LensPart', true),
        ),
        ({ first, second, parts }: { first: Id; second: Id; parts: LensPart[] }): Lens =>
            dottedLens(first, second, parts),
    ),
    // Lens:14
    option(wrapper('[', null), ({ node }: { node: Node }): Lens =>
        lensCons([], undefined, node.loc),
    ),
    // Lens:15
    option(
        wrapper('[', list(',', many('items', 'Lens'))),
        ({ items, node }: { items: Lens[]; node: Node }): Lens =>
            lensCons(items, undefined, node.loc),
    ),
    // Lens:16
    option(
        wrapper(
            '[',
            list(',', many('items', 'Lens'), list('', lit('...'), rest('tail', 'Lens', false))),
        ),
        ({ items, tail, node }: { items: Lens[]; tail: Lens; node: Node }): Lens =>
            lensCons(items, tail, node.loc),
    ),
    // Lens:17
    option(
        wrapper('(', list(',', many('items', 'Lens'))),
        ({ items, node }: { items: Lens[]; node: Node }): Lens =>
            items.length === 1 ? items[0] : { type: 'tuple', items, loc: node.loc },
    ),
    // Lens:18
    option(wrapper('(', null), ({ node }: { node: Node }): Lens => ({
        type: 'tuple',
        items: [],
        loc: node.loc,
    })),
    // Lens:19
    option(wrapper('{', b('one', 'Lens')), ({ one }: { one: Lens }): Lens => one),
    // Lens:20
    option(
        wrapper('{', list('\n', b('first', 'LensBlockFirst'), many('rest', 'LensStatement'))),
        ({
            first,
            rest,
            node,
        }: {
            first: LensBlockStatement;
            rest: LensBlockStatement[];
            node: Node;
        }): Lens => foldLensBlockStatements([first, ...rest], node),
    ),
    // Lens:21
    option(
        wrapper(
            '{',
            list(
                '\n',
                list(' ', lit('lens'), b('pat', 'Pat'), lit('<-'), rest('value', 'Linear', false)),
                many('rest', 'LinearStatement'),
            ),
        ),
        ({
            pat,
            value,
            rest,
            node,
        }: {
            pat: Pat;
            value: Linear;
            rest: BlockStatement[];
            node: Node;
        }): Lens => ({
            type: 'aslens',
            pat,
            value,
            body: foldLinearRest(rest, node),
            loc: node.loc,
        }),
    ),
    // Lens:22
    option(
        list(
            ' ',
            lit('match'),
            b('value', 'Term'),
            wrapper('{', list('\n', many('cases', 'LensCase'))),
        ),
        ({ value, cases, node }: { value: Term; cases: LensCase[]; node: Node }): Lens => ({
            type: 'case',
            value,
            cases,
            loc: node.loc,
        }),
    ),
    // Lens:23
    option(
        list(
            ' ',
            lit('match'),
            b('value', 'Term'),
            wrapper('{', list(';', many('cases', 'LensCase'))),
        ),
        ({ value, cases, node }: { value: Term; cases: LensCase[]; node: Node }): Lens => ({
            type: 'case',
            value,
            cases,
            loc: node.loc,
        }),
    ),
    // Lens:24
    option(
        list(' ', lit('match'), b('value', 'Term'), b('prefix', 'LensPrefixedMatch')),
        ({
            value,
            prefix,
            node,
        }: {
            value: Term;
            prefix: { names: Id[]; cases: LensCase[] };
            node: Node;
        }): Lens => ({
            type: 'case',
            value,
            matchType: dottedName(prefix.names),
            cases: prefix.cases,
            loc: node.loc,
        }),
    ),
    // Lens:25
    option(
        list(' ', lit('async'), rest('call', 'Linear', false)),
        ({ call, node }: { call: Linear; node: Node }): Lens => asyncCall(call, node.loc),
    ),
]);

grammar.add('LensBlockFirst', [
    // LensBlockFirst:1
    option(
        list(' ', lit('let'), b('pat', 'Pat'), lit('='), rest('value', 'Term', false)),
        ({ pat, value, node }: { pat: Pat; value: Term; node: Node }): LensBlockStatement => ({
            kind: 'let',
            pat,
            value,
            loc: node.loc,
            end: node.end,
        }),
    ),
    // LensBlockFirst:2
    option(
        list(' ', lit('let'), lit('mut'), b('pat', 'Pat'), lit('='), rest('value', 'Term', false)),
        ({ pat, value, node }: { pat: Pat; value: Term; node: Node }): LensBlockStatement => ({
            kind: 'let',
            pat,
            value,
            mut: true,
            loc: node.loc,
            end: node.end,
        }),
    ),
    // LensBlockFirst:3
    option(
        b('value', 'Term'),
        ({ value, node }: { value: Term; node: Node }): LensBlockStatement => ({
            kind: 'expression',
            value,
            loc: node.loc,
            end: node.end,
        }),
    ),
]);

grammar.add('LensStatement', [
    // LensStatement:1
    option(
        list(' ', lit('let'), b('pat', 'Pat'), lit('='), rest('value', 'Term', false)),
        ({ pat, value, node }: { pat: Pat; value: Term; node: Node }): LensBlockStatement => ({
            kind: 'let',
            pat,
            value,
            loc: node.loc,
            end: node.end,
        }),
    ),
    // LensStatement:2
    option(
        list(' ', lit('let'), lit('mut'), b('pat', 'Pat'), lit('='), rest('value', 'Term', false)),
        ({ pat, value, node }: { pat: Pat; value: Term; node: Node }): LensBlockStatement => ({
            kind: 'let',
            pat,
            value,
            mut: true,
            loc: node.loc,
            end: node.end,
        }),
    ),
    // LensStatement:3
    option(
        b('value', 'Lens'),
        ({ value, node }: { value: Lens; node: Node }): LensBlockStatement => ({
            kind: 'expression',
            value,
            loc: node.loc,
            end: node.end,
        }),
    ),
]);

grammar.add('LensOp', [
    // LensOp:1
    option(
        list('', wrapper('[', b('index', 'Term'))),
        ({ index, node }: { index: Term; node: Node }): LensOp => ({
            type: 'index',
            index,
            loc: node.loc,
        }),
    ),
    // LensOp:2
    option(list('', lit('.')), ({ node }: { node: Node }): LensOp => ({
        type: 'dot',
        loc: node.loc,
    })),
    // LensOp:3
    option(list('', lit('not')), ({ node }: { node: Node }): LensOp => ({
        type: 'name',
        text: 'not',
        loc: node.loc,
    })),
    // LensOp:4
    option(list('', b('name', 'id')), ({ name, node }: { name: Id; node: Node }): LensOp => ({
        type: 'name',
        text: name.text,
        loc: node.loc,
    })),
]);

function isCapitalized(
    next:
        | {
              type: string;
              text?: string;
          }
        | undefined,
): boolean {
    return next?.type === 'name' && /^[A-Z]/.test(next.text!);
}

function typePath(node: Linear): string | undefined {
    if (node.type === 'constructor') {
        if (node.wrapper || node.args.length) return undefined;
        if (!node.of) return /^[A-Z]/.test(node.name) ? node.name : undefined;
        return node.of.text + '.' + node.name;
    }
    if (node.type === 'id') {
        return !node.invented && /^[A-Z]/.test(node.text) ? node.text : undefined;
    }
    if (node.type !== 'field' || !/^[A-Z]/.test(node.name)) return undefined;
    const target = typePath(node.target);
    return target === undefined ? undefined : target + '.' + node.name;
}

function methodCandidate(head: Linear):
    | {
          name: string;
          loc: number;
      }
    | undefined {
    if (head.type !== 'field' || /^[A-Z]/.test(head.name)) return undefined;
    if (typePath(head.target) !== undefined) return undefined;
    const end = (head as { end?: number }).end;
    const loc = end === undefined ? head.loc : end - head.name.length;
    return { name: head.name, loc };
}

function isTypeName(
    target: {
        type: string;
        name?: string;
        of?: unknown;
        args?: unknown[];
    },
    next:
        | {
              type: string;
              text?: string;
          }
        | undefined,
): boolean {
    return (
        target.type === 'constructor' && !target.of && !target.args!.length && isCapitalized(next)
    );
}

function qualified(
    type: {
        name?: string;
        loc: number;
    },
    name: string,
): {
    type: 'constructor';
    name: string;
    of: Id;
    args: never[];
    loc: number;
} {
    return {
        type: 'constructor',
        name,
        of: { type: 'id', text: type.name!, loc: type.loc },
        args: [],
        loc: type.loc,
    };
}

function asType(node: { name: string; of: Id; loc: number }): {
    name: string;
    loc: number;
} {
    return {
        name: node.of.text + '.' + node.name,
        loc: node.loc,
    };
}

function deeper(
    node: {
        name: string;
        of: Id;
        loc: number;
    },
    name: string,
) {
    return qualified(asType(node), name);
}

function dottedName(names: Id[]): Id {
    return {
        type: 'id',
        text: names.map((n) => n.text).join('.'),
        loc: names[0].loc,
        ...endOf(names.at(-1)),
    } as Id;
}

function dottedType(
    borrowed: boolean | undefined,
    first: Id,
    second: Id,
    parts: TypePart[],
    loc: number,
): Type {
    const all: TypePart[] = [
        { kind: 'word', name: first, loc: first.loc },
        { kind: 'segment', name: second, loc: second.loc },
        ...parts,
    ];
    if (borrowed !== undefined) all.unshift({ kind: 'borrow', fixed: borrowed, loc });
    return partsType(all, loc);
}

function effectPart(
    name: Id | undefined,
    more: TypePart[],
    bare: boolean,
    loc: number,
    effects?: EffectTerm[],
): TypePart[] {
    if (more.length && (!bare || name === undefined))
        fault('this cannot follow the effects of a lens', more[0]);
    const list =
        name !== undefined
            ? [
                  {
                      name: more.length
                          ? dottedName([
                                name,
                                ...more.map((p) => (p as TypePart & { kind: 'segment' }).name),
                            ])
                          : name,
                      loc: name.loc,
                  },
              ]
            : (effects ?? []);
    return [{ kind: 'effects', effects: list, bare, loc } as TypePart];
}

function effected(parts: TypePart[], loc: number): Type {
    const at = parts.findIndex((p) => p.kind === 'effects');
    if (at < 0) fault('this cannot follow a type', parts[1] ?? parts[0]);
    const suffix = parts[at] as TypePart & { kind: 'effects' };
    const type = partsType(parts.slice(0, at), loc);
    if (type.type !== 'lens')
        fault(
            'only a lens type takes `!` after it; a function lists its effects in `={...}>`',
            suffix,
        );
    return { ...type, effects: suffix.effects };
}

function partsType(parts: TypePart[], loc: number): Type {
    let at = 0;
    const named = (names: Id[]): Type => {
        while (parts[at]?.kind === 'segment')
            names.push((parts[at++] as TypePart & { kind: 'segment' }).name);
        const name = names.length > 1 ? dottedName(names) : names[0];
        const next = parts[at];
        if (next?.kind !== 'args') return name;
        at++;
        return applied(name, next.args, name.loc);
    };
    const lens = (left: Type, fixed: boolean, right?: Type): Type => ({
        type: 'lens',
        left,
        ...(right ? { right } : {}),
        ...(fixed ? { replaceable: false } : {}),
        loc,
    });
    const operand = (next: TypePart): Type => {
        if (next.kind === 'word') return named([next.name]);
        if (next.kind === 'type') return next.type;
        if (next.kind === 'args')
            return next.args.length === 1 ? next.args[0] : { type: 'tuple', items: next.args };
        return fault('this cannot follow `/`', next);
    };
    const rest = (left: Type): Type => {
        const next = parts[at++];
        if (!next) return left;
        if (next.kind !== 'over') fault('this cannot follow a type', next);
        return lens(left, next.fixed, right());
    };
    const right = (): Type => {
        const next = parts[at++];
        if (!next) fault('a type is missing after `/`', parts[at - 2]);
        if (next.kind === 'borrow') return lens(right(), next.fixed);
        return rest(operand(next));
    };
    const first = parts[at++];
    if (!first) fault('a type is missing here');
    if (first.kind !== 'borrow') return rest(operand(first));
    const next = parts[at++];
    if (!next) fault('a type is missing here', first);
    const left = operand(next);
    if (at < parts.length) fault('this cannot follow a type', parts[at]);
    return lens(left, first.fixed);
}

function dottedPat(first: Id, second: Id, parts: PatPart[], loc: number): Pat {
    const names = [first, second];
    let at = 0;
    while (parts[at]?.kind === 'name') names.push((parts[at++] as PatPart & { kind: 'name' }).name);
    const last = parts[at];
    if (at + (last ? 1 : 0) < parts.length) fault('this cannot follow a pattern', parts[at + 1]);
    if (last?.kind === 'wraps') return wrapped(dottedName(names), last.args, loc);
    const name = names.pop()!;
    return {
        type: 'constructor',
        name: name.text,
        of: dottedName(names),
        args: last?.kind === 'args' ? last.args : [],
        loc,
        tagAt: { loc: name.loc, ...endOf(name) },
    };
}

function dottedLens(first: Id, second: Id, parts: LensPart[]): Lens {
    const names = [first, second];
    let at = 0;
    while (parts[at]?.kind === 'name')
        names.push((parts[at++] as LensPart & { kind: 'name' }).name);
    const last = parts[at];
    if (!last || last.kind === 'name' || at + 1 < parts.length)
        fault('only `.name` and `[index]` can follow a lens', parts[at + 1] ?? first);
    if (last.kind === 'wraps') return wrapped(dottedName(names), last.args, first.loc);
    if (last.kind === 'call') {
        const member = names.pop()!;
        const type = qualified({ name: dottedName(names).text, loc: first.loc }, member.text);
        return {
            type: 'apply',
            fn: memberOf(type, last.name, first.loc),
            args: last.args,
            loc: first.loc,
        };
    }
    const name = names.pop()!;
    return {
        type: 'constructor',
        name: name.text,
        of: dottedName(names),
        args: last.args,
        loc: first.loc,
    };
}

function constructorNamed(name: { text: string; loc: number }): Linear & { type: 'constructor' } {
    return {
        type: 'constructor',
        name: name.text,
        args: [],
        loc: name.loc,
    };
}

function memberOf(target: Linear, name: Id, loc: number): Linear {
    return {
        type: 'field',
        target,
        name: name.text,
        sourceName: sourceName(name),
        loc,
    };
}

function handleLensOps(target: Lens, ops: LensOp[], loc: number): Lens {
    for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        if (op.type === 'dot' && isTypeName(target as any, ops[i + 1] as any)) {
            target = qualified(target as any, (ops[++i] as { text: string }).text);
            while (ops[i + 1]?.type === 'dot' && isCapitalized(ops[i + 2] as any)) {
                target = deeper(target as any, (ops[(i += 2)] as { text: string }).text);
            }
            continue;
        }
        if (op.type === 'index') target = { type: 'index', target, index: op.index, loc };
        else if (op.type === 'dot' && ops[i + 1]?.type === 'name') {
            target = {
                type: 'field',
                target,
                name: (ops[++i] as { text: string }).text,
                loc,
            };
        } else fault('only `.name` and `[index]` can follow a lens', op);
    }
    return target;
}

import {
    droppingAssign,
    standaloneAssignments,
    partition,
    ifExpr,
    forExpr,
    forKey,
    forLens,
    infixOf,
    negate,
    tightRange,
    decodeChar,
    fault,
    endOf,
    asyncCall,
    shortTry,
    foldLinearRest,
    foldBlockStatements,
    foldLensBlockStatements,
    armPat,
} from './laminar-helpers.ts';

import type { BlockStatement, LensBlockStatement } from './laminar-helpers.ts';

grammar.add('LinearLetStatement', [
    // LinearLetStatement:1
    option(
        list(' ', lit('inject'), b('name', 'id'), lit('='), rest('value', 'Linear', false)),
        ({ name, value, node }: { name: Id; value: Linear; node: Node }): BlockStatement => ({
            kind: 'inject',
            name: name.text,
            value,
            loc: node.loc,
            end: node.end,
        }),
    ),
    // LinearLetStatement:2
    option(
        list(' ', lit('let'), b('pat', 'Pat'), lit('='), rest('value', 'Term', false)),
        ({ pat, value, node }: { pat: Pat; value: Term; node: Node }): BlockStatement => ({
            kind: 'let',
            pat,
            value,
            loc: node.loc,
            end: node.end,
        }),
    ),
    // LinearLetStatement:3
    option(
        list(' ', lit('let'), lit('mut'), b('pat', 'Pat'), lit('='), rest('value', 'Term', false)),
        ({ pat, value, node }: { pat: Pat; value: Term; node: Node }): BlockStatement => ({
            kind: 'let',
            pat,
            value,
            mut: true,
            loc: node.loc,
            end: node.end,
        }),
    ),
]);

grammar.add('LinearStatement', [
    // LinearStatement:1
    option(
        list(' ', lit('inject'), b('name', 'id'), lit('='), rest('value', 'Linear', false)),
        ({ name, value, node }: { name: Id; value: Linear; node: Node }): BlockStatement => ({
            kind: 'inject',
            name: name.text,
            value,
            loc: node.loc,
            end: node.end,
        }),
    ),
    // LinearStatement:2
    option(
        list(' ', lit('let'), b('pat', 'Pat'), lit('='), rest('value', 'Term', false)),
        ({ pat, value, node }: { pat: Pat; value: Term; node: Node }): BlockStatement => ({
            kind: 'let',
            pat,
            value,
            loc: node.loc,
            end: node.end,
        }),
    ),
    // LinearStatement:3
    option(
        list(' ', lit('let'), lit('mut'), b('pat', 'Pat'), lit('='), rest('value', 'Term', false)),
        ({ pat, value, node }: { pat: Pat; value: Term; node: Node }): BlockStatement => ({
            kind: 'let',
            pat,
            value,
            mut: true,
            loc: node.loc,
            end: node.end,
        }),
    ),
    // LinearStatement:4
    option(
        b('value', 'Linear'),
        ({ value, node }: { value: Linear; node: Node }): BlockStatement => ({
            kind: 'expression',
            value,
            loc: node.loc,
            end: node.end,
        }),
    ),
]);

function tightOperandId(text: Id, node: Node): Linear {
    if (text.text === 'try' || text.text === 'catch' || text.text === 'throw')
        fault('`' + text.text + '` is a keyword, so it cannot be the operand of `try`', text);
    return {
        type: 'id',
        text: text.text,
        loc: node.loc,
        sourceName: sourceName(text),
    };
}

grammar.add('Linear', [
    // Linear:1
    option(
        list('', b('one', /^[0-9]+$/), lit('.'), b('two', /^[0-9]+$/)),
        ({ one, two, node }: { one: Id; two: Id; node: Node }): Linear => ({
            type: 'number',
            value: +(one.text + '.' + two.text),
            loc: node.loc,
        }),
    ),
    // Linear:2
    option(re(/^[0-9]+$/), ({ node }: { node: Node }): Linear => ({
        type: 'number',
        value: +(node as Id).text,
        int: (node as Id).text,
        loc: node.loc,
    })),
    // Linear:3
    option(re(/^0x[0-9a-fA-F]+$/), ({ node }: { node: Node }): Linear => ({
        type: 'number',
        value: Number((node as Id).text),
        int: String(BigInt((node as Id).text)),
        loc: node.loc,
    })),
    // Linear:4
    option(re(/^true$|^false$/), ({ node }: { node: Node }): Linear => ({
        type: 'bool',
        value: (node as Id).text === 'true',
        loc: node.loc,
    })),
    // Linear:5
    option(re(/^'/), ({ node }: { node: Node }): Linear => ({
        type: 'char',
        value: decodeChar((node as Id).text),
        loc: node.loc,
    })),
    // Linear:6
    option(b('text', /^[A-Z]/), ({ text }: { text: Id }): Linear => ({
        type: 'constructor',
        name: text.text,
        args: [],
        loc: text.loc,
    })),
    // Linear:7
    option(b('text', 'id'), ({ text, node }: { text: Id; node: Node }): Linear => ({
        type: 'id',
        text: text.text,
        loc: node.loc,
        sourceName: sourceName(text),
    })),
    // Linear:8
    option(
        list('', lit('!'), b('value', 'id')),
        ({ value, node }: { value: Id; node: Node }): Linear => ({
            type: 'apply',
            fn: {
                type: 'id',
                text: 'dup',
                invented: true,
                loc: node.loc,
            } as Id,
            args: [
                {
                    type: 'lens',
                    lens: { ...value, sourceName: sourceName(value) },
                },
            ],
            loc: node.loc,
        }),
    ),
    // Linear:9
    option(
        list('', lit('!'), b('target', 'id'), rest('ops', 'LensOp', true)),
        ({ target, ops, node }: { target: Id; ops: LensOp[]; node: Node }): Linear => ({
            type: 'apply',
            fn: {
                type: 'id',
                text: 'dup',
                invented: true,
                loc: node.loc,
            } as Id,
            args: [
                {
                    type: 'lens',
                    lens: handleLensOps(
                        { ...target, sourceName: sourceName(target) },
                        ops,
                        node.loc,
                    ),
                },
            ],
            loc: node.loc,
        }),
    ),
    // Linear:10
    option(
        list('', lit('!'), b('target', 'id'), rest('suffixes', 'LinearOps', true)),
        ({ target, suffixes, node }: { target: Id; suffixes: LinearOps[]; node: Node }): Linear =>
            copyRange({ ...target, sourceName: sourceName(target) }, suffixes, node.loc),
    ),
    // Linear:11
    option(list('"', b('text', 'chars')), ({ text, node }: { text: Id; node: Node }): Linear => ({
        type: 'string',
        head: text.text,
        interp: [],
        loc: node.loc,
    })),
    // Linear:12
    option(
        list('', lit('#'), b('name', 'id'), rest('suffixes', 'LinearOps', true)),
        ({ name, suffixes, node }: { name: Id; suffixes: LinearOps[]; node: Node }): Linear =>
            handleSuffixes({ type: 'need', name: name.text, loc: node.loc }, suffixes),
    ),
    // Linear:13
    option(list('', b('one', 'Linear')), ({ one }: { one: Linear }): Linear => one),
    // Linear:14
    option(
        list('', b('fn', /^[A-Z]/), wrapper('(', list(',', many('args', 'Linear')))),
        ({ fn, args }: { fn: Id; args: Linear[] }): Linear => ({
            type: 'constructor',
            name: fn.text,
            args,
            loc: fn.loc,
        }),
    ),
    // Linear:15
    option(
        list('', lit('-'), rest('arg', 'Linear', false)),
        ({ arg, node }: { arg: Linear; node: Node }): Linear => negate(arg, node.loc),
    ),
    // Linear:16
    option(
        list('', b('target', 'Linear'), rest('suffixes', 'LinearOps', true)),
        ({ target, suffixes }: { target: Linear; suffixes: LinearOps[] }): Linear =>
            handleSuffixes(target, suffixes),
    ),
    // Linear:17
    option(b('block', 'BraceBlock'), ({ block }: { block: Linear }): Linear => block),
    // Linear:18
    option(
        wrapper('(', list(',', many('items', 'Linear'))),
        ({ items, node }: { items: Linear[]; node: Node }): Linear => ({
            type: 'tuple',
            items,
            loc: node.loc,
        }),
    ),
    // Linear:19
    option(wrapper('(', null), ({ node }: { node: Node }): Linear => ({
        type: 'tuple',
        items: [],
        loc: node.loc,
    })),
    // Linear:20
    option(
        list('"', b('head', 'chars'), rest('interp', 'LinearInterp', true)),
        ({ head, interp, node }: { head: Id; interp: LinearInterp[]; node: Node }): Linear => ({
            type: 'string',
            head: head.text,
            interp,
            loc: node.loc,
        }),
    ),
    // Linear:21
    option(
        list(
            ' ',
            lit('match'),
            b('value', 'Term'),
            wrapper('{', list('\n', many('cases', 'LinearCase'))),
        ),
        ({ value, cases, node }: { value: Term; cases: LinearCase[]; node: Node }): Linear => ({
            type: 'case',
            value,
            cases,
            loc: node.loc,
        }),
    ),
    // Linear:22
    option(
        list(
            ' ',
            lit('match'),
            b('value', 'Term'),
            wrapper('{', list(';', many('cases', 'LinearCase'))),
        ),
        ({ value, cases, node }: { value: Term; cases: LinearCase[]; node: Node }): Linear => ({
            type: 'case',
            value,
            cases,
            loc: node.loc,
        }),
    ),
    // Linear:23
    option(
        list(' ', lit('match'), b('value', 'Term'), b('prefix', 'LinearPrefixedMatch')),
        ({
            value,
            prefix,
            node,
        }: {
            value: Term;
            prefix: { names: Id[]; cases: LinearCase[] };
            node: Node;
        }): Linear => ({
            type: 'case',
            value,
            matchType: dottedName(prefix.names),
            cases: prefix.cases,
            loc: node.loc,
        }),
    ),
    // Linear:24
    option(
        list(' ', lit('try'), b('body', 'Linear'), lit('catch'), b('cases', 'CatchArms')),
        ({ body, cases, node }: { body: Linear; cases: CatchArms; node: Node }): Linear => ({
            type: 'try',
            body,
            cases,
            loc: node.loc,
        }),
    ),
    // Linear:25
    option(
        list(' ', lit('try'), b('body', 'TightOperand'), rest('parts', 'IfPart', true)),
        ({ body, parts, node }: { body: TightOperand; parts: IfPart[]; node: Node }): Linear =>
            infixOf(
                [
                    {
                        kind: 'value',
                        value: shortTry(body, node.loc),
                        loc: node.loc,
                    },
                    ...parts,
                ],
                node.loc,
            ),
    ),
    // Linear:26
    option(
        list(' ', lit('async'), rest('call', 'Linear', false)),
        ({ node }: { node: Node }): Linear =>
            fault(
                '`async` gives a lens on a task, not a value; write `~async`, as in `let task = ~async f()`',
                node,
            ),
    ),
    // Linear:27
    option(
        list(' ', list('', lit('~'), lit('async')), rest('call', 'Linear', false)),
        ({ node }: { node: Node }): Linear =>
            fault(
                '`~async` gives a lens on a task, which is no value; name it with `let task = ~async f()`, or hand it to `Task.await`, `Task.cancel` or `Task.detach`',
                node,
            ),
    ),
    // Linear:28
    option(
        list(' ', lit('throw'), rest('value', 'Linear', false)),
        ({ value, node }: { value: Linear; node: Node }): Linear => ({
            type: 'throw',
            value,
            loc: node.loc,
        }),
    ),
    // Linear:29
    option(wrapper('[', null), ({ node }: { node: Node }): Linear => ({
        type: 'constructor',
        name: 'nil',
        args: [],
        loc: node.loc,
    })),
    // Linear:30
    option(
        wrapper('[', list(',', many('items', 'Linear'))),
        ({ items, node }: { items: Linear[]; node: Node }): Linear =>
            econs(
                [
                    ...items,
                    {
                        type: 'constructor',
                        name: 'nil',
                        args: [],
                        loc: node.loc,
                    },
                ],
                node.loc,
            ),
    ),
    // Linear:31
    option(
        wrapper(
            '[',
            list(',', many('items', 'Linear'), list('', lit('...'), rest('tail', 'Linear', false))),
        ),
        ({ items, tail, node }: { items: Linear[]; tail: Linear; node: Node }): Linear =>
            spread(econs([...items, tail], node.loc)),
    ),
    // Linear:32
    option(
        wrapper('[:', list(',', many('items', 'Linear'))),
        ({ items, node }: { items: Linear[]; node: Node }): Linear => ({
            type: 'vector',
            items,
            loc: node.loc,
        }),
    ),
    // Linear:33
    option(
        list(
            ' ',
            lit('fn'),
            list(
                ':',
                list('', b('name', 'id'), wrapper('(', list(',', many('args', 'FnArg')))),
                b('ann', 'Type'),
            ),
            b('body', 'Term'),
        ),
        ({
            name,
            args,
            ann,
            body,
            node,
        }: {
            name: Id;
            args: FnArg[];
            ann: Type;
            body: Term;
            node: Node;
        }): Linear => ({
            type: 'fn',
            name: name.text,
            sourceName: sourceName(name),
            args,
            ann,
            body,
            loc: node.loc,
        }),
    ),
    // Linear:34
    option(
        list(
            ' ',
            lit('fn'),
            list(
                ':',
                list('', b('name', 'id'), wrapper('(', list(',', many('args', 'FnArg')))),
                lit('mut'),
            ),
            b('ann', 'Type'),
            b('body', 'Term'),
        ),
        ({
            name,
            args,
            ann,
            body,
            node,
        }: {
            name: Id;
            args: FnArg[];
            ann: Type;
            body: Term;
            node: Node;
        }): Linear => ({
            type: 'fn',
            name: name.text,
            sourceName: sourceName(name),
            args,
            ann: mutType(ann, (ann as { loc?: number }).loc ?? node.loc),
            body,
            loc: node.loc,
        }),
    ),
    // Linear:35
    option(
        list(
            ' ',
            lit('fn'),
            list('', b('name', 'id'), wrapper('(', list(',', many('args', 'FnArg')))),
            b('body', 'Term'),
        ),
        ({
            name,
            args,
            body,
            node,
        }: {
            name: Id;
            args: FnArg[];
            body: Term;
            node: Node;
        }): Linear => ({
            type: 'fn',
            name: name.text,
            sourceName: sourceName(name),
            args,
            body,
            loc: node.loc,
        }),
    ),
    // Linear:36
    option(
        list(
            ' ',
            lit('fn'),
            list(':', wrapper('(', list(',', many('args', 'FnArg'))), b('ann', 'Type')),
            b('body', 'Term'),
        ),
        ({
            args,
            ann,
            body,
            node,
        }: {
            args: FnArg[];
            ann: Type;
            body: Term;
            node: Node;
        }): Linear => ({ type: 'fn', args, ann, body, loc: node.loc }),
    ),
    // Linear:37
    option(
        list(
            ' ',
            lit('fn'),
            list(':', wrapper('(', list(',', many('args', 'FnArg'))), lit('mut')),
            b('ann', 'Type'),
            b('body', 'Term'),
        ),
        ({
            args,
            ann,
            body,
            node,
        }: {
            args: FnArg[];
            ann: Type;
            body: Term;
            node: Node;
        }): Linear => ({
            type: 'fn',
            args,
            ann: mutType(ann, (ann as { loc?: number }).loc ?? node.loc),
            body,
            loc: node.loc,
        }),
    ),
    // Linear:38
    option(
        list(' ', lit('fn'), wrapper('(', list(',', many('args', 'FnArg'))), b('body', 'Term')),
        ({ args, body, node }: { args: FnArg[]; body: Term; node: Node }): Linear => ({
            type: 'fn',
            args,
            body,
            loc: node.loc,
        }),
    ),
    // Linear:39
    option(
        list(' ', b('lens', 'Lens'), lit(':='), rest('value', 'Linear', false)),
        ({ lens, value, node }: { lens: Lens; value: Linear; node: Node }): Linear => ({
            type: 'assign',
            lens,
            value,
            loc: node.loc,
        }),
    ),
    // Linear:40
    option(
        list(' ', b('lens', 'Lens'), lit('='), rest('value', 'Linear', false)),
        ({ lens, value, node }: { lens: Lens; value: Linear; node: Node }): Linear =>
            droppingAssign(lens, value, node.loc),
    ),
    // Linear:41
    option(
        list(' ', b('left', 'Linear'), manyItems('right', [b('op', 'op'), b('right', 'Linear')])),
        ({ left, right }: { left: Linear; right: { op: Op; right: Linear }[] }): Linear =>
            partition(left, right),
    ),
    // Linear:42
    option(
        list(' ', lit('not'), rest('parts', 'IfPart', true)),
        ({ parts, node }: { parts: IfPart[]; node: Node }): Linear =>
            infixOf([{ kind: 'not', loc: node.loc }, ...parts], node.loc),
    ),
    // Linear:43
    option(
        list(' ', b('left', 'Linear'), rest('parts', 'IfPart', true)),
        ({ left, parts, node }: { left: Linear; parts: IfPart[]; node: Node }): Linear =>
            infixOf([{ kind: 'value', value: left, loc: left.loc }, ...parts], node.loc),
    ),
    // Linear:44
    option(
        list(' ', lit('if'), rest('parts', 'IfPart', true)),
        ({ parts, node }: { parts: IfPart[]; node: Node }): Linear => ifExpr(parts, node.loc),
    ),
    // Linear:45
    option(
        list(' ', lit('for'), b('pat', 'Pat'), lit('in'), rest('parts', 'IfPart', true)),
        ({ pat, parts, node }: { pat: Pat; parts: IfPart[]; node: Node }): Linear =>
            forExpr({ pat }, parts, node.loc),
    ),
    // Linear:46
    option(
        list(
            ' ',
            lit('for'),
            lit('mut'),
            b('pat', 'Pat'),
            lit('in'),
            rest('parts', 'IfPart', true),
        ),
        ({ pat, parts, node }: { pat: Pat; parts: IfPart[]; node: Node }): Linear =>
            forExpr({ pat, mut: true }, parts, node.loc),
    ),
    // Linear:47
    option(
        list(
            ' ',
            lit('for'),
            b('pat', 'Pat'),
            lit('in'),
            list('', lit('~'), rest('lens', 'Lens', false)),
            b('body', 'BraceBlock'),
        ),
        ({ pat, lens, body, node }: { pat: Pat; lens: Lens; body: Linear; node: Node }): Linear =>
            forLens({ pat }, lens, body, node.loc),
    ),
    // Linear:48
    option(
        list(
            ' ',
            lit('for'),
            lit('mut'),
            b('pat', 'Pat'),
            lit('in'),
            list('', lit('~'), rest('lens', 'Lens', false)),
            b('body', 'BraceBlock'),
        ),
        ({ pat, lens, body, node }: { pat: Pat; lens: Lens; body: Linear; node: Node }): Linear =>
            forLens({ pat, mut: true }, lens, body, node.loc),
    ),
    // Linear:49
    option(
        list(
            ',',
            list(' ', lit('for'), b('key', 'Pat')),
            list(' ', b('pat', 'Pat'), lit('in'), rest('parts', 'IfPart', true)),
        ),
        ({ key, pat, parts, node }: { key: Pat; pat: Pat; parts: IfPart[]; node: Node }): Linear =>
            forExpr({ key: forKey(key), pat }, parts, node.loc),
    ),
    // Linear:50
    option(
        list(
            ',',
            list(' ', lit('for'), b('key', 'Pat')),
            list(' ', lit('mut'), b('pat', 'Pat'), lit('in'), rest('parts', 'IfPart', true)),
        ),
        ({ key, pat, parts, node }: { key: Pat; pat: Pat; parts: IfPart[]; node: Node }): Linear =>
            forExpr({ key: forKey(key), pat, mut: true }, parts, node.loc),
    ),
    // Linear:51
    option(
        list(
            ',',
            list(' ', lit('for'), b('key', 'Pat')),
            list(
                ' ',
                b('pat', 'Pat'),
                lit('in'),
                list('', lit('~'), rest('lens', 'Lens', false)),
                b('body', 'BraceBlock'),
            ),
        ),
        ({
            key,
            pat,
            lens,
            body,
            node,
        }: {
            key: Pat;
            pat: Pat;
            lens: Lens;
            body: Linear;
            node: Node;
        }): Linear => forLens({ key: forKey(key), pat }, lens, body, node.loc),
    ),
    // Linear:52
    option(
        list(
            ',',
            list(' ', lit('for'), b('key', 'Pat')),
            list(
                ' ',
                lit('mut'),
                b('pat', 'Pat'),
                lit('in'),
                list('', lit('~'), rest('lens', 'Lens', false)),
                b('body', 'BraceBlock'),
            ),
        ),
        ({
            key,
            pat,
            lens,
            body,
            node,
        }: {
            key: Pat;
            pat: Pat;
            lens: Lens;
            body: Linear;
            node: Node;
        }): Linear => forLens({ key: forKey(key), pat, mut: true }, lens, body, node.loc),
    ),
    // Linear:53
    option(list(' ', b('one', 'Linear')), ({ one }: { one: Linear }): Linear => one),
]);

grammar.add('BraceBlock', [
    // BraceBlock:1
    option(wrapper('{', null), ({ node }: { node: Node }): Linear => ({
        type: 'record',
        fields: [],
        loc: node.loc,
    })),
    // BraceBlock:2
    option(
        wrapper('{', list(',', b('first', 'SoleRecordItem'), many('items', 'RecordItem'))),
        ({
            first,
            items,
            node,
        }: {
            first: SoleRecordItem;
            items: RecordItem[];
            node: Node;
        }): Linear => erecord([first, ...items], node.loc),
    ),
    // BraceBlock:3
    option(
        wrapper('{', b('one', 'SoleRecordItem')),
        ({ one, node }: { one: SoleRecordItem; node: Node }): Linear => erecord([one], node.loc),
    ),
    // BraceBlock:4
    option(
        wrapper('{', list('\n', many('items', 'LinearStatement'))),
        ({ items, node }: { items: BlockStatement[]; node: Node }): Linear =>
            foldBlockStatements(items, node),
    ),
]);

grammar.add('TightOperand', [
    // TightOperand:1
    option(
        list('', b('one', /^[0-9]+$/), lit('.'), b('two', /^[0-9]+$/)),
        ({ one, two, node }: { one: Id; two: Id; node: Node }): TightOperand => ({
            type: 'number',
            value: +(one.text + '.' + two.text),
            loc: node.loc,
        }),
    ),
    // TightOperand:2
    option(re(/^[0-9]+$/), ({ node }: { node: Node }): TightOperand => ({
        type: 'number',
        value: +(node as Id).text,
        int: (node as Id).text,
        loc: node.loc,
    })),
    // TightOperand:3
    option(re(/^0x[0-9a-fA-F]+$/), ({ node }: { node: Node }): TightOperand => ({
        type: 'number',
        value: Number((node as Id).text),
        int: String(BigInt((node as Id).text)),
        loc: node.loc,
    })),
    // TightOperand:4
    option(re(/^true$|^false$/), ({ node }: { node: Node }): TightOperand => ({
        type: 'bool',
        value: (node as Id).text === 'true',
        loc: node.loc,
    })),
    // TightOperand:5
    option(re(/^'/), ({ node }: { node: Node }): TightOperand => ({
        type: 'char',
        value: decodeChar((node as Id).text),
        loc: node.loc,
    })),
    // TightOperand:6
    option(b('text', /^[A-Z]/), ({ text }: { text: Id }): TightOperand => ({
        type: 'constructor',
        name: text.text,
        args: [],
        loc: text.loc,
    })),
    // TightOperand:7
    option(b('text', 'id'), ({ text, node }: { text: Id; node: Node }): TightOperand =>
        tightOperandId(text, node),
    ),
    // TightOperand:8
    option(
        list('', lit('!'), b('value', 'id')),
        ({ value, node }: { value: Id; node: Node }): TightOperand => ({
            type: 'apply',
            fn: {
                type: 'id',
                text: 'dup',
                invented: true,
                loc: node.loc,
            } as Id,
            args: [
                {
                    type: 'lens',
                    lens: { ...value, sourceName: sourceName(value) },
                },
            ],
            loc: node.loc,
        }),
    ),
    // TightOperand:9
    option(
        list('', lit('!'), b('target', 'id'), rest('ops', 'LensOp', true)),
        ({ target, ops, node }: { target: Id; ops: LensOp[]; node: Node }): TightOperand => ({
            type: 'apply',
            fn: {
                type: 'id',
                text: 'dup',
                invented: true,
                loc: node.loc,
            } as Id,
            args: [
                {
                    type: 'lens',
                    lens: handleLensOps(
                        { ...target, sourceName: sourceName(target) },
                        ops,
                        node.loc,
                    ),
                },
            ],
            loc: node.loc,
        }),
    ),
    // TightOperand:10
    option(
        list('', lit('!'), b('target', 'id'), rest('suffixes', 'LinearOps', true)),
        ({
            target,
            suffixes,
            node,
        }: {
            target: Id;
            suffixes: LinearOps[];
            node: Node;
        }): TightOperand =>
            copyRange({ ...target, sourceName: sourceName(target) }, suffixes, node.loc),
    ),
    // TightOperand:11
    option(
        list('"', b('text', 'chars')),
        ({ text, node }: { text: Id; node: Node }): TightOperand => ({
            type: 'string',
            head: text.text,
            interp: [],
            loc: node.loc,
        }),
    ),
    // TightOperand:12
    option(
        list('', lit('#'), b('name', 'id'), rest('suffixes', 'LinearOps', true)),
        ({ name, suffixes, node }: { name: Id; suffixes: LinearOps[]; node: Node }): TightOperand =>
            handleSuffixes({ type: 'need', name: name.text, loc: node.loc }, suffixes),
    ),
    // TightOperand:13
    option(
        list('', b('fn', /^[A-Z]/), wrapper('(', list(',', many('args', 'Linear')))),
        ({ fn, args }: { fn: Id; args: Linear[] }): TightOperand => ({
            type: 'constructor',
            name: fn.text,
            args,
            loc: fn.loc,
        }),
    ),
    // TightOperand:14
    option(
        list('', lit('-'), rest('arg', 'TightOperand', false)),
        ({ arg, node }: { arg: TightOperand; node: Node }): TightOperand => negate(arg, node.loc),
    ),
    // TightOperand:15
    option(
        list('', b('target', 'TightOperand'), rest('suffixes', 'LinearOps', true)),
        ({ target, suffixes }: { target: TightOperand; suffixes: LinearOps[] }): TightOperand =>
            handleSuffixes(target, suffixes),
    ),
    // TightOperand:16
    option(b('block', 'BraceBlock'), ({ block }: { block: Linear }): TightOperand => block),
    // TightOperand:17
    option(
        wrapper('(', list(',', many('items', 'Linear'))),
        ({ items, node }: { items: Linear[]; node: Node }): TightOperand => ({
            type: 'tuple',
            items,
            loc: node.loc,
        }),
    ),
    // TightOperand:18
    option(wrapper('(', null), ({ node }: { node: Node }): TightOperand => ({
        type: 'tuple',
        items: [],
        loc: node.loc,
    })),
    // TightOperand:19
    option(
        list('"', b('head', 'chars'), rest('interp', 'LinearInterp', true)),
        ({
            head,
            interp,
            node,
        }: {
            head: Id;
            interp: LinearInterp[];
            node: Node;
        }): TightOperand => ({
            type: 'string',
            head: head.text,
            interp,
            loc: node.loc,
        }),
    ),
    // TightOperand:20
    option(wrapper('[', null), ({ node }: { node: Node }): TightOperand => ({
        type: 'constructor',
        name: 'nil',
        args: [],
        loc: node.loc,
    })),
    // TightOperand:21
    option(
        wrapper('[', list(',', many('items', 'Linear'))),
        ({ items, node }: { items: Linear[]; node: Node }): TightOperand =>
            econs(
                [
                    ...items,
                    {
                        type: 'constructor',
                        name: 'nil',
                        args: [],
                        loc: node.loc,
                    },
                ],
                node.loc,
            ),
    ),
    // TightOperand:22
    option(
        wrapper(
            '[',
            list(',', many('items', 'Linear'), list('', lit('...'), rest('tail', 'Linear', false))),
        ),
        ({ items, tail, node }: { items: Linear[]; tail: Linear; node: Node }): TightOperand =>
            spread(econs([...items, tail], node.loc)),
    ),
    // TightOperand:23
    option(
        wrapper('[:', list(',', many('items', 'Linear'))),
        ({ items, node }: { items: Linear[]; node: Node }): TightOperand => ({
            type: 'vector',
            items,
            loc: node.loc,
        }),
    ),
]);

grammar.add('IfPart', [
    // IfPart:1
    option(list('', lit('not')), ({ node }: { node: Node }): IfPart => ({
        kind: 'not',
        loc: node.loc,
    })),
    // IfPart:2
    option(list('', lit('if')), ({ node }: { node: Node }): IfPart => ({
        kind: 'if',
        loc: node.loc,
    })),
    // IfPart:3
    option(list('', lit('else')), ({ node }: { node: Node }): IfPart => ({
        kind: 'else',
        loc: node.loc,
    })),
    // IfPart:4
    option(list('', b('op', 'op')), ({ op, node }: { op: Op; node: Node }): IfPart => ({
        kind: 'op',
        op,
        loc: node.loc,
    })),
    // IfPart:5
    option(
        list('', b('one', 'BraceBlock')),
        ({ one, node }: { one: Linear; node: Node }): IfPart => ({
            kind: 'value',
            value: one,
            braced: true,
            loc: node.loc,
        }),
    ),
    // IfPart:6
    option(list('', b('one', 'Linear')), ({ one, node }: { one: Linear; node: Node }): IfPart => ({
        kind: 'value',
        value: one,
        braced: false,
        loc: node.loc,
    })),
]);

grammar.add('LinearOps', [
    // LinearOps:1
    option(
        list('', wrapper('[', b('index', 'Linear'))),
        ({ index, node }: { index: Linear; node: Node }): LinearOps => ({
            type: 'index',
            index,
            loc: node.loc,
        }),
    ),
    // LinearOps:2
    option(
        list('', wrapper('(', list(',', many('args', 'Term')))),
        ({ args, node }: { args: Term[]; node: Node }): LinearOps => ({
            type: 'apply',
            args,
            loc: node.loc,
        }),
    ),
    // LinearOps:3
    option(list('', wrapper('(', null)), ({ node }: { node: Node }): LinearOps => ({
        type: 'apply',
        args: [],
        loc: node.loc,
    })),
    // LinearOps:4
    option(
        list(
            '',
            wrapper('{', list(',', b('first', 'SoleRecordItem'), many('items', 'RecordItem'))),
        ),
        ({
            first,
            items,
            node,
        }: {
            first: SoleRecordItem;
            items: RecordItem[];
            node: Node;
        }): LinearOps => ({
            type: 'braced',
            value: erecord([first, ...items], node.loc),
            loc: node.loc,
        }),
    ),
    // LinearOps:5
    option(
        list('', wrapper('{', b('one', 'SoleRecordItem'))),
        ({ one, node }: { one: SoleRecordItem; node: Node }): LinearOps => ({
            type: 'braced',
            value: erecord([one], node.loc),
            loc: node.loc,
        }),
    ),
    // LinearOps:6
    option(list('', lit('.')), ({ node }: { node: Node }): LinearOps => ({
        type: 'dot',
        loc: node.loc,
    })),
    // LinearOps:7
    option(
        list('', lit('..'), b('to', 'Linear')),
        ({ to, node }: { to: Linear; node: Node }): LinearOps => ({
            type: 'range',
            to,
            loc: node.loc,
        }),
    ),
    // LinearOps:8
    option(list('', lit('..')), ({ node }: { node: Node }): LinearOps => ({
        type: 'range',
        loc: node.loc,
    })),
    // LinearOps:9
    option(list('', lit('not')), ({ node }: { node: Node }): LinearOps => ({
        type: 'name',
        text: 'not',
        loc: node.loc,
    })),
    // LinearOps:10
    option(list('', b('name', 'id')), ({ name, node }: { name: Id; node: Node }): LinearOps => ({
        type: 'name',
        text: name.text,
        loc: node.loc,
    })),
]);

function copyRange(target: Lens, suffixes: LinearOps[], loc: number): Linear {
    const dots = suffixes.findIndex((s) => s.type === 'range');
    const place = suffixes.slice(0, dots);
    if (dots === -1 || place.some((s) => s.type === 'apply' || s.type === 'braced'))
        fault('`!` copies a place, such as `!n`, `!r.x` or `!v[i]`');
    const copy: Linear = {
        type: 'apply',
        fn: { type: 'id', text: 'dup', invented: true, loc } as Id,
        args: [
            {
                type: 'lens',
                lens: handleLensOps(target, place as LensOp[], loc),
            },
        ],
        loc,
    };
    return handleSuffixes(copy, suffixes.slice(dots));
}

function isTypeHead(head: { type: string; of?: unknown; args?: unknown[] }): boolean {
    return head.type === 'constructor' && !head.of && !head.args!.length;
}

function wrapped(
    type: {
        name?: string;
        text?: string;
        loc: number;
        end?: number;
    },
    args: any[],
    loc: number,
): any {
    const name = (type.name ?? type.text)!;
    const inner = args.length === 1 ? args[0] : { type: 'tuple', items: args, loc };
    return {
        type: 'constructor',
        name,
        of: {
            type: 'id',
            text: name,
            loc: type.loc,
            ...endOf(type),
        },
        wrapper: true,
        args: [inner],
        loc,
    };
}

function wrapping(
    type: {
        name?: string;
        loc: number;
    },
    written: LinearOps & { type: 'apply' | 'braced' },
    loc: number,
): Linear {
    if (written.type === 'apply' && written.args.some((a) => a.type === 'lens'))
        fault('a constructor cannot take a lens; write `~` before the whole constructor', written);
    const args = written.type === 'braced' ? [written.value] : (written.args as Linear[]);
    return {
        ...wrapped({ name: type.name, loc }, args, loc),
        ...endOf(written),
    };
}

function handleSuffixes(head: Linear, suffixes: LinearOps[]): Linear {
    for (let i = 0; i < suffixes.length; i++) {
        const suffix = suffixes[i];
        switch (suffix.type) {
            case 'range':
                return tightRange(
                    head,
                    suffix.to && handleSuffixes(suffix.to, suffixes.slice(i + 1)),
                );
            case 'index':
                head = {
                    type: 'index',
                    index: suffix.index,
                    target: head,
                    loc: head.loc,
                    ...endOf(suffix),
                };
                continue;
            case 'apply': {
                const method = methodCandidate(head);
                head = {
                    type: 'apply',
                    fn: head,
                    args: suffix.args,
                    loc: head.loc,
                    ...(method ? { method } : {}),
                    ...endOf(suffix),
                };
                continue;
            }
            case 'dot': {
                const name = suffixes[i + 1];
                if (
                    isTypeHead(head as any) &&
                    (name?.type === 'apply' || name?.type === 'braced')
                ) {
                    head = wrapping(head as any, name, head.loc);
                    i++;
                    continue;
                }
                if (name?.type !== 'name') break;
                if (
                    head.type === 'number' &&
                    head.int !== undefined &&
                    /^[0-9]+$/.test(name.text)
                ) {
                    head = {
                        type: 'number',
                        value: +(head.int + '.' + name.text),
                        loc: head.loc,
                        ...endOf(name),
                    };
                    i++;
                    continue;
                }
                if (isTypeName(head as any, name)) {
                    head = {
                        ...qualified(head as any, name.text),
                        ...endOf(name),
                    };
                    i++;
                    while (suffixes[i + 1]?.type === 'dot') {
                        const after = suffixes[i + 2];
                        if (after && isCapitalized(after as any)) {
                            head = {
                                ...deeper(head as any, (after as { text: string }).text),
                                ...endOf(after),
                            };
                            i += 2;
                        } else if (after?.type === 'apply' || after?.type === 'braced') {
                            head = wrapping(asType(head as any), after, head.loc);
                            i += 2;
                            break;
                        } else break;
                    }
                    if ((head as { wrapper?: true }).wrapper) continue;
                    const next = suffixes[i + 1];
                    if (next?.type === 'apply') {
                        if (next.args.some((a) => a.type === 'lens'))
                            fault(
                                'a constructor cannot take a lens; write `~` before the whole constructor',
                                next,
                            );
                        head = {
                            ...(head as Linear & { type: 'constructor' }),
                            args: next.args as Linear[],
                            ...endOf(next),
                        };
                        i++;
                    }
                    continue;
                }
                head = {
                    type: 'field',
                    target: head,
                    name: name.text,
                    sourceName: sourceName(name),
                    loc: head.loc,
                    ...endOf(name),
                };
                i++;
                continue;
            }
        }
        fault('`.` needs the name of a field after it', suffix);
    }
    return head;
}

grammar.add(
    'FnArg',
    [
        // FnArg:1
        option(b('pat', 'Pat'), ({ pat }: { pat: Pat }): FnArg => ({ pat })),
        // FnArg:2
        option(
            list(':', b('pat', 'Pat'), b('typ', 'Type')),
            ({ pat, typ }: { pat: Pat; typ: Type }): FnArg => ({
                pat,
                typ,
                ...(typ.type === 'fn' && typ.kind ? { mut: true } : {}),
            }),
        ),
        // FnArg:3
        option(list(' ', lit('mut'), b('pat', 'Pat')), ({ pat }: { pat: Pat }): FnArg => ({
            pat,
            mut: true,
        })),
        // FnArg:4
        option(
            list(':', list(' ', lit('mut'), b('pat', 'Pat')), b('typ', 'Type')),
            ({ pat, typ }: { pat: Pat; typ: Type }): FnArg => ({ pat, typ, mut: true }),
        ),
        // FnArg:5
        option(list(' ', lit('own'), b('pat', 'Pat')), ({ pat }: { pat: Pat }): FnArg =>
            ownArg(pat),
        ),
        // FnArg:6
        option(
            list(':', list(' ', lit('own'), b('pat', 'Pat')), b('typ', 'Type')),
            ({ pat, typ }: { pat: Pat; typ: Type }): FnArg => ownArg(pat, typ),
        ),
        // FnArg:7
        option(
            list(
                ' ',
                list(':', b('pat', 'Pat'), wrapper('(', list(',', many('args', 'TypeParam')))),
                lit('=>'),
                rest('body', 'Type', false),
            ),
            ({ pat, args, body }: { pat: Pat; args: TypeParam[]; body: Type }): FnArg => ({
                pat,
                typ: arrow(args, body),
            }),
        ),
        // FnArg:8
        option(
            list(
                ' ',
                list(':', b('pat', 'Pat'), wrapper('(', list(',', many('args', 'TypeParam')))),
                list('', lit('='), b('needs', 'Needs'), lit('>')),
                rest('body', 'Type', false),
            ),
            ({
                pat,
                args,
                needs,
                body,
            }: {
                pat: Pat;
                args: TypeParam[];
                needs: Needs;
                body: Type;
            }): FnArg => ({ pat, typ: arrow(args, body, needs) }),
        ),
        // FnArg:9
        option(
            list(
                ' ',
                lit('mut'),
                list(':', b('pat', 'Pat'), wrapper('(', list(',', many('args', 'TypeParam')))),
                lit('=>'),
                rest('body', 'Type', false),
            ),
            ({ pat, args, body }: { pat: Pat; args: TypeParam[]; body: Type }): FnArg => ({
                pat,
                typ: arrow(args, body),
                mut: true,
            }),
        ),
        // FnArg:10
        option(
            list(
                ' ',
                lit('mut'),
                list(':', b('pat', 'Pat'), wrapper('(', list(',', many('args', 'TypeParam')))),
                list('', lit('='), b('needs', 'Needs'), lit('>')),
                rest('body', 'Type', false),
            ),
            ({
                pat,
                args,
                needs,
                body,
            }: {
                pat: Pat;
                args: TypeParam[];
                needs: Needs;
                body: Type;
            }): FnArg => ({ pat, typ: arrow(args, body, needs), mut: true }),
        ),
    ],
    { layout: 'value' },
);

grammar.add('LinearPrefixedMatch', [
    // LinearPrefixedMatch:1
    option(
        list(
            '',
            b('name', 'NominalTypeSegment'),
            lit('.'),
            wrapper('{', list('\n', many('cases', 'LinearCase'))),
        ),
        ({
            name,
            cases,
        }: {
            name: Id;
            cases: LinearCase[];
        }): { names: Id[]; cases: LinearCase[] } => ({ names: [name], cases }),
    ),
    // LinearPrefixedMatch:2
    option(
        list(
            '',
            b('name', 'NominalTypeSegment'),
            lit('.'),
            wrapper('{', list(';', many('cases', 'LinearCase'))),
        ),
        ({
            name,
            cases,
        }: {
            name: Id;
            cases: LinearCase[];
        }): { names: Id[]; cases: LinearCase[] } => ({ names: [name], cases }),
    ),
    // LinearPrefixedMatch:3
    option(
        list(
            '',
            b('name', 'NominalTypeSegment'),
            lit('.'),
            rest('tail', 'LinearPrefixedMatch', false),
        ),
        ({
            name,
            tail,
        }: {
            name: Id;
            tail: { names: Id[]; cases: LinearCase[] };
        }): { names: Id[]; cases: LinearCase[] } => ({
            names: [name, ...tail.names],
            cases: tail.cases,
        }),
    ),
]);

grammar.add('LensPrefixedMatch', [
    // LensPrefixedMatch:1
    option(
        list(
            '',
            b('name', 'NominalTypeSegment'),
            lit('.'),
            wrapper('{', list('\n', many('cases', 'LensCase'))),
        ),
        ({ name, cases }: { name: Id; cases: LensCase[] }): { names: Id[]; cases: LensCase[] } => ({
            names: [name],
            cases,
        }),
    ),
    // LensPrefixedMatch:2
    option(
        list(
            '',
            b('name', 'NominalTypeSegment'),
            lit('.'),
            wrapper('{', list(';', many('cases', 'LensCase'))),
        ),
        ({ name, cases }: { name: Id; cases: LensCase[] }): { names: Id[]; cases: LensCase[] } => ({
            names: [name],
            cases,
        }),
    ),
    // LensPrefixedMatch:3
    option(
        list(
            '',
            b('name', 'NominalTypeSegment'),
            lit('.'),
            rest('tail', 'LensPrefixedMatch', false),
        ),
        ({
            name,
            tail,
        }: {
            name: Id;
            tail: { names: Id[]; cases: LensCase[] };
        }): { names: Id[]; cases: LensCase[] } => ({
            names: [name, ...tail.names],
            cases: tail.cases,
        }),
    ),
]);

grammar.add('LinearCase', [
    // LinearCase:1
    option(
        list(' ', list('', lit('...'), b('rest', 'Pat')), lit('->'), rest('body', 'Linear', false)),
        ({ rest, body, node }: { rest: Pat; body: Linear; node: Node }): LinearCase => ({
            pat: { type: 'others', inner: rest, loc: node.loc } as Pat,
            body,
        }),
    ),
    // LinearCase:2
    option(
        list(
            ' ',
            b('pat', 'Pat'),
            manyItems('more', [lit('|'), b('pat', 'Pat')]),
            lit('->'),
            rest('body', 'Linear', false),
        ),
        ({ pat, more, body }: { pat: Pat; more: { pat: Pat }[]; body: Linear }): LinearCase => ({
            pat: armPat(pat, more),
            body,
        }),
    ),
    // LinearCase:3
    option(
        list(
            ' ',
            lit('mut'),
            b('pat', 'Pat'),
            manyItems('more', [lit('|'), b('pat', 'Pat')]),
            lit('->'),
            rest('body', 'Linear', false),
        ),
        ({ pat, more, body }: { pat: Pat; more: { pat: Pat }[]; body: Linear }): LinearCase => ({
            pat: armPat(pat, more),
            body,
            mut: true,
        }),
    ),
]);

grammar.add('CatchArms', [
    // CatchArms:1
    option(
        wrapper('{', list('\n', many('cases', 'LinearCase'))),
        ({ cases }: { cases: LinearCase[] }): CatchArms => cases,
    ),
    // CatchArms:2
    option(
        wrapper('{', list(';', many('cases', 'LinearCase'))),
        ({ cases }: { cases: LinearCase[] }): CatchArms => cases,
    ),
    // CatchArms:3
    option(wrapper('{', b('one', 'LinearCase')), ({ one }: { one: LinearCase }): CatchArms => [
        one,
    ]),
]);

grammar.add('LensCase', [
    // LensCase:1
    option(
        list(' ', list('', lit('...'), b('rest', 'Pat')), lit('->'), rest('body', 'Lens', false)),
        ({ rest, body, node }: { rest: Pat; body: Lens; node: Node }): LensCase => ({
            pat: { type: 'others', inner: rest, loc: node.loc } as Pat,
            body,
        }),
    ),
    // LensCase:2
    option(
        list(
            ' ',
            b('pat', 'Pat'),
            manyItems('more', [lit('|'), b('pat', 'Pat')]),
            lit('->'),
            rest('body', 'Lens', false),
        ),
        ({ pat, more, body }: { pat: Pat; more: { pat: Pat }[]; body: Lens }): LensCase => ({
            pat: armPat(pat, more),
            body,
        }),
    ),
    // LensCase:3
    option(
        list(
            ' ',
            lit('mut'),
            b('pat', 'Pat'),
            manyItems('more', [lit('|'), b('pat', 'Pat')]),
            lit('->'),
            rest('body', 'Lens', false),
        ),
        ({ pat, more, body }: { pat: Pat; more: { pat: Pat }[]; body: Lens }): LensCase => ({
            pat: armPat(pat, more),
            body,
            mut: true,
        }),
    ),
]);

grammar.add('LinearInterp', [
    // LinearInterp:1
    option(
        list('"', b('value', 'Linear'), b('tail', 'chars')),
        ({ value, tail }: { value: Linear; tail: Id }): LinearInterp => ({
            value,
            tail: tail.text,
        }),
    ),
]);

grammar.add('HeaderItem', [
    // HeaderItem:1
    option(
        list(' ', lit('app'), b('app', 'AppPlatform')),
        ({ app, node }: { app: { alias: Id; path: string }; node: Node }): HeaderItem => ({
            type: 'app-header',
            ...app,
            loc: node.loc,
        }),
    ),
    // HeaderItem:2
    option(
        list(' ', lit('platform'), list('"', b('name', 'chars'))),
        ({ name, node }: { name: Id; node: Node }): HeaderItem => ({
            type: 'platform-header',
            name: name.text,
            loc: node.loc,
        }),
    ),
    // HeaderItem:3
    option(
        list(' ', lit('requires'), wrapper('{', list('\n', many('items', 'Requirement')))),
        ({ items, node }: { items: Requirement[]; node: Node }): HeaderItem => ({
            type: 'requires-header',
            items,
            loc: node.loc,
        }),
    ),
    // HeaderItem:4
    option(
        list(' ', lit('requires'), wrapper('{', b('item', 'Requirement'))),
        ({ item, node }: { item: Requirement; node: Node }): HeaderItem => ({
            type: 'requires-header',
            items: [item],
            loc: node.loc,
        }),
    ),
    // HeaderItem:5
    option(
        list(' ', lit('requires'), wrapper('{', null)),
        ({ node }: { node: Node }): HeaderItem => ({
            type: 'requires-header',
            items: [],
            loc: node.loc,
        }),
    ),
    // HeaderItem:6
    option(
        list(' ', lit('uses'), wrapper('{', list('\n', many('entries', 'UsesEntry')))),
        ({ entries, node }: { entries: UsesEntry[]; node: Node }): HeaderItem => ({
            type: 'uses-header',
            entries,
            loc: node.loc,
        }),
    ),
    // HeaderItem:7
    option(
        list(' ', lit('uses'), wrapper('{', b('entry', 'UsesEntry'))),
        ({ entry, node }: { entry: UsesEntry; node: Node }): HeaderItem => ({
            type: 'uses-header',
            entries: [entry],
            loc: node.loc,
        }),
    ),
    // HeaderItem:8
    option(list(' ', lit('uses'), wrapper('{', null)), ({ node }: { node: Node }): HeaderItem => ({
        type: 'uses-header',
        entries: [],
        loc: node.loc,
    })),
    // HeaderItem:9
    option(
        list(' ', lit('exposes'), wrapper('[', list(',', many('items', 'Exposure')))),
        ({ items, node }: { items: Exposure[]; node: Node }): HeaderItem => ({
            type: 'exposes-header',
            items,
            loc: node.loc,
        }),
    ),
    // HeaderItem:10
    option(
        list(' ', lit('exposes'), wrapper('[', b('item', 'Exposure'))),
        ({ item, node }: { item: Exposure; node: Node }): HeaderItem => ({
            type: 'exposes-header',
            items: [item],
            loc: node.loc,
        }),
    ),
    // HeaderItem:11
    option(
        list(' ', lit('exposes'), wrapper('[', null)),
        ({ node }: { node: Node }): HeaderItem => ({
            type: 'exposes-header',
            items: [],
            loc: node.loc,
        }),
    ),
]);

grammar.add('UsesEntry', [
    // UsesEntry:1
    option(
        list(
            ' ',
            list(':', b('alias', 'id'), list('"', b('path', 'chars'))),
            b('modules', 'Exposures'),
        ),
        ({
            alias,
            path,
            modules,
            node,
        }: {
            alias: Id;
            path: Id;
            modules: Exposures;
            node: Node;
        }): UsesEntry => ({ alias, path, modules, loc: node.loc }),
    ),
]);

grammar.add('Exposure', [
    // Exposure:1
    option(b('name', 'id'), ({ name, node }: { name: Id; node: Node }): Exposure => ({
        name,
        loc: node.loc,
    })),
    // Exposure:2
    option(
        b('module', 'UsedModule'),
        ({ module, node }: { module: { alias: Id; name: Id }; node: Node }): Exposure => ({
            ...module,
            loc: node.loc,
        }),
    ),
    // Exposure:3
    option(
        list(' ', b('module', 'UsedModule'), lit('as'), b('target', 'id')),
        ({
            module,
            target,
            node,
        }: {
            module: { alias: Id; name: Id };
            target: Id;
            node: Node;
        }): Exposure => ({ ...module, as: target, loc: node.loc }),
    ),
]);

grammar.add('UsedModule', [
    // UsedModule:1
    option(
        list('', b('alias', 'id'), lit('.'), b('name', 'id')),
        ({ alias, name }: { alias: Id; name: Id }): { alias: Id; name: Id } => ({ alias, name }),
    ),
]);

grammar.add('Requirement', [
    // Requirement:1
    option(
        b('value', 'ValueRequirement'),
        ({ value }: { value: Requirement }): Requirement => value,
    ),
    // Requirement:2
    option(
        list(' ', lit('type'), b('name', 'id')),
        ({ name, node }: { name: Id; node: Node }): Requirement => ({
            kind: 'type',
            name,
            derives: [],
            loc: node.loc,
        }),
    ),
    // Requirement:3
    option(
        list(' ', lit('type'), b('name', 'id'), lit('derives'), many('derives', 'Derivation')),
        ({
            name,
            derives,
            node,
        }: {
            name: Id;
            derives: Derivation[];
            node: Node;
        }): Requirement => ({
            kind: 'type',
            name,
            derives: derives.flat(),
            loc: node.loc,
        }),
    ),
    // Requirement:4
    option(
        list(' ', b('name', 'id'), lit('::'), rest('ann', 'Type', false)),
        ({ name, ann, node }: { name: Id; ann: Type; node: Node }): Requirement => ({
            kind: 'value',
            name,
            ann,
            loc: node.loc,
        }),
    ),
]);

grammar.add('Derivation', [
    // Derivation:1
    option(list(',', many('names', 'id')), ({ names }: { names: Id[] }): Derivation => names),
    // Derivation:2
    option(b('name', 'id'), ({ name }: { name: Id }): Derivation => [name]),
]);

grammar.add(
    'AppPlatform',
    [
        // AppPlatform:1
        option(
            wrapper(
                '{',
                list(
                    ':',
                    b('alias', 'id'),
                    list(' ', lit('platform'), list('"', b('path', 'chars'))),
                ),
            ),
            ({ alias, path }: { alias: Id; path: Id }): { alias: Id; path: string } => ({
                alias,
                path: path.text,
            }),
        ),
    ],
    { layout: 'value' },
);

grammar.add(
    'ValueRequirement',
    [
        // ValueRequirement:1
        option(
            list(':', b('name', 'id'), b('ann', 'Type')),
            ({ name, ann, node }: { name: Id; ann: Type; node: Node }): Requirement => ({
                kind: 'value',
                name,
                ann,
                loc: node.loc,
            }),
        ),
    ],
    { layout: 'value' },
);
