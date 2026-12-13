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
        source: `// The REPL tab (next to Console) has its own session, separate from this editor.
// Paste a cell there and press Ctrl/Cmd+Enter. Plain Enter adds a new line, so
// multiline functions work. A cell is any declarations followed by at most one
// expression.
//
// const vs let:
//   const is literal data at the top level. The REPL keeps it for later cells.
//   let is a local binding inside a block. It exists only while that cell
//   runs. The REPL keeps declarations (fn, type, const), never computed values.
//
// Use Reset session to start over: redefining a name is not allowed, and a
// declaration cannot be changed once it is accepted.
const base = 40

fn inc(n) { n + 1 }

{
    let doubled = base * 2
    inc(doubled)
}
`,
    },
};
