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
};
