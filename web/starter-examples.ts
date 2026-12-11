export const starterExamples = {
    hello: {
        name: 'Hello, Laminar',
        source: `// A small function, compiled as you type.
fn greet(name) {
    "Hello, \${name}!"
}

greet("world")
`,
    },
    generic: {
        name: 'Generic functions',
        source: 'fn identity(x) { x }\n\n(identity(42), identity(true))\n',
    },
};
