// Laminar source snippets used by the schema conformance fixtures.
//
// Each snippet is ordinary Laminar source (no test-only hooks). A fixture supplies the module
// map it needs, keyed by the module path the checker sees. Descriptions are included where the
// existing schema tests pin them in descriptors.

export const SCALARS_MODULE = `type Scalars := {
    b: Bool,
    s: String,
    u8: U8,
    u32: U32,
    i: Int,
    u64: U64,
    f: Float,
}
impl Scalars { derive schema }
`;

export const EXACT_INTS_MODULE = `type Exacts := {
    i: Int,
    u64: U64,
}
impl Exacts { derive schema }
`;

export const EMPTY_MODULE = `type Empty := {}
impl Empty { derive schema }
`;

export const OPTIONS_MODULE = `type Opts := {
    note: Option(String),
    deep: Option(Option(U64)),
}
impl Opts { derive schema }
`;

export const MODE_ENUM_MODULE = `type Mode := [
    /// The compact mode.
    Compact
    /// The full mode.
    Full
]
impl Mode { derive schema }
`;

export const DEFAULTS_MODULE = `type Mode := [Compact, Full]
impl Mode { derive schema }

type UserId := Int
impl UserId { derive schema }

type Inner := {level: U8, enabled: Bool = true}
impl Inner { derive schema }

alias Coord = Inner

type opaque Settings := {
    title: String = "Untitled",
    width: U32 = 800,
    ratio: Float = -0.0,
    mode: Mode = Mode.Compact,
    note: Option(String) = Some("auto"),
    id: UserId = UserId.(7),
    inner: Inner = Inner.{level: 3},
    coord: Coord = Inner.{level: 4},
}

impl Settings {
    derive schema
}
`;

export const NUMS_DEFAULTS_MODULE = `type opaque Nums := {
    u8max: U8 = 255,
    u32max: U32 = 4294967295,
    u64max: U64 = 18446744073709551615,
    intEdge: Int = -9007199254740991,
}
impl Nums { derive schema }
`;

export const IMPORTED_DEFAULT_E_MODULE = `type E := [A, B]
impl E { derive schema }
`;

export const IMPORTED_DEFAULT_X_MODULE = `import E
type opaque X := {e: Option(E) = None}
impl X { derive schema }
`;

export const NAMES_MODULE = `type Names := List(String)
impl Names { derive schema }
`;

export const USER_ID_MODULE = `type UserId := U32
impl UserId { derive schema }
`;

export const LIST_MODEL_MODULE = `type Tag := [Red, Blue]
impl Tag { derive schema }

type Item := {name: String, tag: Tag}
impl Item { derive schema }

type opaque Model := {
    counts: List(Int),
    items: List(Item),
    notes: Option(List(String)),
    grid: List(List(U8)),
    rows: List({id: U32, label: String}),
}
impl Model { derive schema }
`;

export const UNION_SHAPE_MODULE = `type Tag := [Red, Blue]
impl Tag { derive schema }

type opaque Shape := [
    /// Nothing at all.
    Zed
    Circle(Int)
    Rect(Int, Int)
    Labeled(String, List(Int), Option(Tag))
    Alpha
]
impl Shape { derive schema }
`;

export const UNION_SHAPE_MODULE_WITH_NEST = `type Tag := [Red, Blue]
impl Tag { derive schema }

type opaque Shape := [
    Zed
    Circle(Int)
    Rect(Int, Int)
    Labeled(String, List(Int), Option(Tag))
    Alpha
    Nest(List(Shape2))
]
type opaque Shape2 := [Dot, Pair(Int, Int)]
impl Shape2 { derive schema }
impl Shape { derive schema }
`;

export const SHAPE_MODEL_MODULE = `import Shape
type opaque Model := {
    counts: List(Int),
    notes: Option(List(String)),
    shapes: List(Shape),
    grid: List(List(U8)),
    main: Option(Shape),
}
impl Model { derive schema }
`;

export const TREE_MODULE = `type Tree := [Leaf(Int), Branch(List(Tree))]
impl Tree { derive schema }
`;

export const CHAIN_MODULE = `type Chain := [End, Link(Int, Chain)]
impl Chain { derive schema }
`;

export const PAIR_MODULE = `type opaque A := [AEnd, AMore(B)]
type opaque B := {items: List(A), n: Int}
impl A { derive schema }
impl B { derive schema }
`;

export const DOC_MODULE = `import Tree
type Doc := {title: String, body: Option(Doc), kids: List(Doc), tree: Tree}
impl Doc { derive schema }
`;

export const FOREST_MODULE = `import Tree
type Forest := List(Tree)
impl Forest { derive schema }
`;

export const PUBLIC_WIRE_MODULE = `type PublicWire := {n: U8}
impl PublicWire {
    derive schema
    fn make(n: U8): PublicWire { PublicWire.{n: n} }
    fn nOf(wire: PublicWire): U8 { let PublicWire.{n} = wire
 n }
}
`;

export const TOKEN_WIRE_MODULE = `import PublicWire
type opaque Token := Int
impl Token {
    derive schema { wire PublicWire }
    fn decodeWire(wire: PublicWire): Schema.Result(Token, List(Schema.ValidationError)) {
        let PublicWire.{n} = wire
        if n > 0 then { Schema.Result.Ok(Token.(Int.fromInteger(n))) } else {
            Schema.Result.Err([Schema.error([], "zero-token", "a positive token")])
        }
    }
    fn encodeWire(token: Token): Schema.Result(PublicWire, List(Schema.ValidationError)) {
        let Token.(value) = token
        Schema.Result.Ok(PublicWire.make(U8.fromInteger(Int.fromInteger(value))))
    }
    fn valueOf(token: Token): Int { let Token.(value) = token
 value }
}
`;

export const CROSS_INNER_MODULE = `type Inner := {n: U8}
impl Inner { derive schema }
`;

export const CROSS_OUTER_MODULE = `import Inner
type Local := {inner: Inner}
impl Local { derive schema }
alias Alias = Inner
type opaque Settings := {
    inner: Inner,
    other: Alias,
    local: Local,
    title: String,
}
impl Settings { derive schema }
`;

export const RECORD_POLICY_MODULE = `type Mode := [Compact, Full]
impl Mode { derive schema }

type opaque Small := {
    title: String,
    width: U32,
    mode: Mode,
}
impl Small { derive schema }
`;

export const PROTO_MODULE = `type Proto := {a: Bool, __proto__: Bool}
impl Proto { derive schema }
`;
