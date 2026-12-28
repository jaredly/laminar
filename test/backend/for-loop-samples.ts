export const ownedForLoop = {
    name: 'retains strings, lists, and records across passes',
    source: `type Card = {title: String}
{
    let text = "text"
    let words = ["first", "second"]
    let card = Card.{title: "card"}
    let loopOnly = "copy again"
    let mut seen = ""
    for i in 0..3 {
        let local = "\${loopOnly}\${i}"
        let _ = (text, words, card, loopOnly)
        seen := "\${local}"
        let _ = [local]
        ()
    }
    (text, words, card.title, seen)
}`,
    expected: ['text', ['first', 'second'], 'card', 'copy again2'],
};

/** Programs shared by the targets that execute loops. */
export const forLoopSamples = [
    {
        name: 'range bounds run once in order, even for an empty range',
        source: `fn bound(mut ~order: mut ~Int, digit: Int, value: Int) {
    order := dup(~order) * 10 + digit
    value
}
fn digits(mut ~result: mut ~Int, i: Int, end: Int) {
    if i < end {
        result := dup(~result) * 10 + i
        digits(~result, i + 1, end)
    } else { () }
}
{
    let mut order = 0
    let mut value = 0
    for i in bound(~order, 1, 2)..bound(~order, 2, 5) {
        value := dup(~value) * 10 + i
    }
    for i in bound(~order, 3, 4)..bound(~order, 4, 2) {
        value := i + 0
    }
    let mut recursed = 0
    digits(~recursed, 2, 5)
    (value, recursed, order)
}`,
        expected: [234, 234, 1234],
    },
    {
        name: 'a nested loop in a match visits the elements of a slice',
        source: `{
    let mut values = [:10, 20, 30, 40:]
    for i in 0..3 {
        match i {
            1 -> for ~item in ~Vector.slice(1, 3, ~values) { item := dup(~item) + i }
            _ -> ()
        }
    }
    let mut sum = 0
    for ~item in ~values { sum := dup(~sum) + dup(~item) }
    (sum, dup(~values[0]), dup(~values[1]), dup(~values[2]), dup(~values[3]))
}`,
        expected: [102, 10, 21, 31, 40],
    },
    {
        name: 'a throw restores the element and vector loans before the catch',
        source: `fn visit(mut ~values: mut ~Vector(Int), i: Int, end: Int) {
    if i < end {
        let n = {
            let item = ~values[i]
            let n = dup(~item)
            item := n + 10
            n
        }
        if n == 2 { throw Stop(n) } else { visit(~values, i + 1, end) }
    } else { () }
}
{
    let mut values = [:1, 2, 3:]
    let caught = try {
        for ~item in ~values {
            let n = dup(~item)
            item := n + 10
            if n == 2 { throw Stop(n) } else { () }
        }
        0
    } catch { Stop(n) -> n }
    let mut recursed = [:1, 2, 3:]
    let caughtRecursed = try {
        visit(~recursed, 0, 3)
        0
    } catch {
        Stop(n) -> n
        IndexOutOfBounds(_) -> -1
    }
    let loopResult = (caught, dup(~values[0]), dup(~values[1]), dup(~values[2]))
    let recursiveResult = (caughtRecursed, dup(~recursed[0]), dup(~recursed[1]), dup(~recursed[2]))
    (loopResult, recursiveResult)
}`,
        expected: [
            [2, 11, 12, 3],
            [2, 11, 12, 3],
        ],
    },
    {
        name: 'an element loop reads a shared vector',
        source: `{
    let values = [:1, 2, 3:]
    let mut sum = 0
    for ~item in ~values { sum := dup(~sum) + dup(~item) }
    (sum, Vector.size(~values))
}`,
        expected: [6, 3],
    },
    ownedForLoop,
];

export const cancelledForLoop = {
    source: `fn say(text) { try { print(text) } catch { IoError(_) -> () } }
fn openVector() ~{
    lens held <- [:1, 2:]
    let first = try { dup(~held[0]) } catch { IndexOutOfBounds(_) -> 0 }
    say("close vector \${first}")
}
fn openPass() ~{
    lens held <- "pass"
    say("close \${held}")
}
fn job(ready) {
    for ~item in ~openVector() {
        let pass = ~openPass()
        item := dup(~item) + 10
        chanSend(ready, 1)
        sleep(100000)
        say("not reached")
    }
}
{
    let ready = chanNew()
    let task = ~async job(ready)
    let _ = chanRecv(ready) + 1
    Task.cancel(~task)
    say("after")
    1
}`,
    expected: 1,
    output: 'close pass\nclose vector 11\nafter\n',
};
