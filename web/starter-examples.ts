export const starterExamples = {
    hello: {
        name: 'Hello, Laminar',
        source: `// A small function, compiled as you type.
fn greet(name) {
    "Hello, \${name}!"
}

Console.print(greet("world"))
`,
    },
    generic: {
        name: 'Generic functions',
        source: 'fn identity(x) { x }\n\nConsole.print("${identity(42)}, ${identity(true)}")\n',
    },
    repl: {
        name: 'Using the REPL',
        source: `// Run the document to load its definitions, then use them in the prompt below.
// Paste a cell there and press Enter (or Ctrl/Cmd+Enter) to submit.
// Shift+Enter always adds a new line; Enter also adds one if the cell is incomplete.
// A cell is any declarations followed by at most one expression.
// On the Reference interpreter, this document's top-level expressions also run as cells.
//
// const vs let:
//   const is a shared value at the top level, defined by an expression with no
//   effects. The REPL keeps it for later cells.
//   let is a local binding inside a block. It exists only while that cell
//   runs. The REPL keeps declarations (fn, type, const), never the values of let.
//
// Use Reset session to start over: redefining a name is not allowed, and a
// declaration cannot be changed once it is accepted.
const base = 40

fn inc(n) { n + 1 }

{
    let doubled = base * 2
    // A prompt expression must catch the console itself; a document run does not need to.
    try {
        Console.print("\${inc(doubled)}")
    } catch {
        IoError(_) -> ()
    }
}
`,
    },
};
