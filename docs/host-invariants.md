# What a native host must keep true

Under ABI 3 a C or Go host works on the program's own values. Nothing checks what it does with them, and breaking a rule below usually corrupts memory without an error. This is the contract for hosts, and for the generated glue between them and the program.

Status: C and Go programs of ABI 3 can be built, with entries, hosted operations and functions, and [hot-reloaded](#under-hot-reload). For a whole platform with both hosts, see the [platform author guide](platform-author-guide.md#an-example-with-functions). The tests in `test/boundary/host-invariants.test.ts` follow each rule with a hand-written host.

## Words

- A **box** is one heap allocation that a value points at: a boxed payload (such as a list cell, or a record that contains other types), a vector's elements, a string, or a function's environment.
- A **hold** is one reference to a value. On C it is counted in each box the value points at directly. What is further inside is held by the box it is in. Copying a C struct with `=` copies the pointers and is not a hold.
- A value is **alone** if nothing else reaches any of its list cells, boxed payloads or vector elements, however deep, and it reaches each of them once. Strings and functions in it may have other holders, because nothing writes a string and a call copies what a shared function captured.

## Who holds what

The Laminar signature says which values are alone. `mut` is a promise that the compiler keeps inside the program and that the host keeps outside it.

| In the signature | Host calls an entry | Program calls a hosted operation |
| --- | --- | --- |
| Argument `T` | Lent for the call. The host still has its hold afterwards | Lent for the call. Share it to keep it |
| Argument `mut T` | Given away. It must be alone, and the host must not use it again | The host receives it alone, with one hold to end |
| Argument `mut ~T` | The host lends its variable. What it holds must be alone before the call, and is alone after it | The host may write through the pointer until it returns, and must leave a whole value that is alone |
| Result `T` | One hold, for the host to end. Not known to be alone | One hold, given to the program. It may have other holders |
| Result `mut T` | One hold, and alone | One hold, given to the program. It must be alone |

A declared error's payload is like a result `T`, in both directions.

On Go there is nothing to count, so "lent", "hold" and "end" only say who may still use a value.

## What the C header has

`bindings.h` declares every type in the signatures of the entries and the hosted operations, with all that it holds. The program is compiled against the same declarations. Names follow from the types alone, with `lm_` in front: `State` is `lm_State`, `List(Int)` is `lm_List_Int`, and `Probe.Model` is `lm_Probe_Model`. Types that would share a name all get a digest at the end, except that a type which the platform's package declares keeps its name if only types of the application have it too. So a host may name the types of its platform, whatever application it is compiled with, and leaves the application's own types to `__typeof__`.

| Laminar | C |
| --- | --- |
| `String` | `lm_String`, a pointer to a length and bytes, with no zero at the end. `lm_String_length` and `lm_String_bytes` also take the empty string, which is `NULL` |
| A union | `tag`, a constant such as `LM_Tree_Node`, and `as`, with a member for each case. It is a pointer if the payload is in a box. Several payload items are `item0`, `item1` and so on |
| A tuple | `item0`, `item1` and so on |
| A record | The struct of the tuple of its fields in name order, and `lm_State_at_count(&state)` for where each field is. Use the function: it stays right when a field is added or a box appears |
| `Vector(T)` | `elements`, `length` and `capacity` |
| An opaque type | Its struct, to hold it by value. The host has no constructor for it and should not look inside |
| A function | A record of code that only the program calls. Hold it by value, and use the helpers [below](#functions-on-c). One that an opaque type hides is an `lm_Hidden_…`, without helpers |

For each type `T` that a host can hold there are `T_share`, `T_dup`, `T_drop`, and constructors that start with `T_make`. A function has no `T_dup`, because copying a value shares the functions in it.

An entry is a function of the instance, its arguments by value, and an outcome to fill in. For `step :: (mut State, Msg) ={![]}> mut State`:

```c
lm_step_outcome stepped;
if (step(instance, state, msg, &stepped) == LM_STATUS_OK) state = stepped.as.ok.value;
```

With a plain `State` argument the host would still have its hold on the old state, and would have to drop it.

A `mut ~T` argument is a pointer to the host's variable, which the program updates where it is:

```c
lm_tick_outcome ticked;
if (tick(instance, &state, &ticked) == LM_STATUS_OK) draw(&state);
```

A variable of a tuple or a record is lent whole, as one struct.

| Status | The outcome has | Arguments given as `mut` | Variables lent as `mut ~T` |
| --- | --- | --- | --- |
| `LM_STATUS_OK` | `as.ok.value`, a hold for the host to end | Gone | Updated |
| `LM_STATUS_DECLARED_ERROR` | `as.declared.error`, a union of the errors and also a hold | Gone | Whole, with what was written |
| `LM_STATUS_FATAL` | `as.failure`, whose text lasts until `lm_destroy` | Gone: see rule 5 | Not to be used: see rule 5 |
| `LM_STATUS_LIFECYCLE_ERROR` | `as.failure`. The entry did not run, because the instance was busy, finished or failed, or an argument it needs was `NULL` | Still the host's | Untouched |

The header says of each entry which arguments it takes from the host, which it writes through, and whether the result is alone. An entry is called outside `lm_begin` and `lm_end` of its instance. A resource is passed as the host's handle, a `uint64_t`.

A hosted operation is a member of `lm_host`: a function of the host's context, its arguments by value, and an outcome to fill in. It is the same call the other way round, so what an entry does for its host, the host does here:

```c
static lm_status log_line(void *context, lm_String line, lm_log_line_outcome *out) { ... }
static lm_status shop_buy(void *context, lm_Cart *cart, lm_Item item, lm_shop_buy_outcome *out) {
    if (sold_out(context, item)) {
        out->as.declared.error = lm_Union_SoldOut_make_SoldOut();
        return LM_STATUS_DECLARED_ERROR;
    }
    lm_List_Item *items = lm_Cart_at_items(cart);
    *items = lm_List_Item_make_cons(lm_Item_dup(item), *items); /* the cart must stay alone */
    out->as.ok.value = lm_Item_share(item);                     /* a result `T` may be shared */
    return LM_STATUS_OK;
}
```

| It returns | It has filled in | Arguments given as `mut` | Variables lent as `mut ~T` |
| --- | --- | --- | --- |
| `LM_STATUS_OK` | `as.ok.value`, unless the result is `()` | Ended, kept or given back by the host | Whole and alone |
| `LM_STATUS_DECLARED_ERROR` | `as.declared.error` | As above | Whole and alone |
| `LM_STATUS_FATAL` | `as.failure`. Its text is copied after the return, so it cannot be in the operation's own frame. A code that the program does not know becomes `host-fault` | Do not matter | Do not matter |

The status that it returns is the only one: this outcome has no `status`. Another status, or a declared error from an operation that has none, ends the entry with `invalid-value`. The header says of each operation which arguments the host is given, which it may write through, and whether the result must be alone. `lm_create` needs every member of the table, also those that the program never calls.

- The operation needs no `lm_begin`, which is refused in it, as are the entries of its instance. It can call functions of the instance. Another instance can be used.
- It has to return. Do not jump out of it, and in C++ let no exception leave it.
- A `mut ~(A, B)` argument may be of two variables of the program that lie apart. The host still gets one struct: the glue puts the items together before the call, and writes them back after it.
- A resource is its handle, a `uint64_t`, whether it is given, lent or returned.
- It runs on the thread of the entry and holds it up. There is no scheduler on C, so an entry that performs `!Async` is refused when it is checked (`boundary/no-scheduler`).

### Functions on C

A function type is named after how it is called: `(Int) => String` is `lm_Fn_Int_to_String`, `(mut ~State) => ()` is `lm_Fn_ref_State_to_Unit`, and `once (mut State) => mut State` is `lm_Once_mut_State_to_mut_State`. Types that differ only in `once` and `mut` are names for one struct, so C does not tell them apart. Take the name that the signature has, because its helpers follow the rules of that type.

```c
lm_Fn_ref_State_to_Unit_outcome done;
if (lm_Fn_ref_State_to_Unit_call(instance, handler, &state, &done) == LM_STATUS_OK) draw(&state);

static lm_status add(void *context, int64_t a0, lm_Fn_Int_to_Int_outcome *out) {
    out->as.ok.value = a0 + ((Adder *)context)->by;
    return LM_STATUS_OK;
}
lm_Fn_Int_to_Int f = lm_Fn_Int_to_Int_make(add, adder, free);
```

- **`T_call`** takes its arguments as an entry does. An ordinary function stays the host's. The call of a `once` function ends the hold on it. It is allowed between entries, between `lm_begin` and `lm_end`, in a hosted operation, and in a function of the host that the program called. With `LM_STATUS_LIFECYCLE_ERROR` nothing ran and nothing was taken.
- **A fault in a call** gives `LM_STATUS_FATAL` there, so it never jumps over a frame of the host. The instance has failed all the same: from then on every call is refused, and when the operation, the host's function or the span that the call was made in is over, the entry ends with that same fault, or the instance is failed. What the host returns then does not matter.
- **`T_make`** makes a function from one of the host's and a context, inside a span or an operation. The program calls it as it calls a hosted operation: the same arguments, statuses and rules. It cannot throw.
- **`release`** gets the context when the last hold ends, and at the latest in `lm_destroy`, exactly once. It may be `NULL`. It may drop values of the program that the context holds, except those that rule 5 leaves unusable. It cannot call anything in `lm_destroy`.

`LM_ABI_FINGERPRINT` names the interface: the signatures and all these declarations. It differs when an opaque type holds something else, and not when only the code of the program does. The record of a function has a pointer for each way that the program calls functions of the type, and the fingerprint covers how each is called, so a program that uses one in a new way can change it too, even if the text of the header stays the same.

## What the Go package has

`bindings.go`, in the package `laminar_generated/bindings` of the host's module, declares the same types as the C header does, by the same rule for their names without `lm_`: `State`, `List_Int`, `Probe_Model`. A type of the platform named like something of the package, such as `Host` or `Status`, gets the digest. The fields and constants are exported, so a host in another package reads and builds the program's values directly. What the package does not publish is not exported.

| Laminar | Go |
| --- | --- |
| `String` | `string` |
| A union | A struct with `Tag`, a constant such as `Tree_Node`, and a field for each case, named after it. It is a pointer if the payload is in a box. Several payload items are `Item0`, `Item1` and so on |
| A tuple | A struct of `Item0`, `Item1` and so on |
| A record | The struct of the tuple of its fields in name order, and `State_at_count(&state)` for where each field is |
| `Vector(T)` | A slice type, `Vector_Int`. A conversion of a slice makes one, with no copy |
| `()` | `Unit` |
| An opaque type | Its struct. The host has no constructor for it and should not look inside |
| A function | A struct whose fields are not exported. It has the name that it has on C, such as `Fn_Int_to_String` |

For each type `T` that a host can hold there are `T_dup` and constructors that start with `T_make`. They need no instance, except for functions.

A function is called with `T_call(instance, f, ...)`, which gives an outcome, and made with `T_make(instance, call)` from a Go function that gives one. When a call is allowed, and what a fault in it does, is as [on C](#functions-on-c). There is no hold to end and nothing to release, and a Go function has its own context:

```go
double := bindings.Fn_Int_to_Int_make(instance, func(a0 int64) bindings.Fn_Int_to_Int_outcome {
    return bindings.Fn_Int_to_Int_outcome{Value: 2 * a0}
})
called := bindings.Fn_Int_to_Int_call(instance, double, 21)
```

An entry is a method of the instance, and a hosted operation is a method of the `Host` interface. Both take their arguments by value, and give an outcome. Here the entry is `step :: (mut ~State, Msg) ={![]}> Bool`:

```go
stepped := instance.Step(&state, msg)          // mut ~State: updated where it is
if stepped.Status == bindings.StatusOk { draw(stepped.Value) }

func (h *host) ShopBuy(cart *bindings.Cart, item bindings.Item) bindings.LmShopBuyOutcome {
    if h.soldOut(item) {
        return bindings.LmShopBuyOutcome{Status: bindings.StatusDeclaredError, Error: bindings.Union_SoldOut_make_SoldOut()}
    }
    items := bindings.Cart_at_items(cart)
    *items = bindings.List_Item_make_cons(bindings.Item_dup(item), *items) // the cart must stay alone
    return bindings.LmShopBuyOutcome{Value: item}                          // a result `T` may be shared
}
```

- **Statuses** mean what they do on C. An outcome has a `Value`, an `Error` or a `Failure` (a `*Fatal`) to go with its `Status`. A nil pointer for a `mut ~T` argument is refused with `StatusLifecycleError`.
- **An operation** may return `StatusOk`, `StatusDeclaredError` if it declares errors, or `StatusFatal`. Any other status ends the entry with `invalid-value`. If it panics, the entry ends with `StatusFatal`, too.
- **A resource** is its handle, a `uint64`, also where an entry or an operation borrows it.
- **A `mut ~(A, B)` argument** of an operation is one struct, put together before the call and written back after it if the program's variables lie apart.
- **Tasks** need an adapter that says `"scheduler": true`. Without it an entry that performs `!Async` is refused (`boundary/no-scheduler`), and one goroutine at a time uses the instance. With it [more is allowed, and more is asked](#tasks-on-go).
- **An `!Async` operation** takes a `context.Context` first, as under ABI 1 and 2, whether or not there is a scheduler.

`LmAbiFingerprint` names the interface, as `LM_ABI_FINGERPRINT` does.

## The rules on C

### 1. End every hold once

`_share` makes a hold, and so do the constructors, `_dup` and a result. `_drop` ends one, and so does giving the value away as a `mut` argument or as part of a value being built. A variable whose hold has ended still contains the old pointers: do not read it, drop it or lend it. A zeroed variable is not an empty value either, since tag 0 may be a case with a box.

### 2. Write only what is alone

The host must own the only path to what it writes, lends as `mut ~T` or gives as `mut T`.

- **The program does not check.** A write through a lens goes straight into the box, whatever its count, so every other holder sees it. Taking apart a `mut` argument assumes one holder and frees parts that another holder still points at. Only drops, matches on shared values, and calls of a function test the count.
- **A count of one is not enough.** `unique_context` on the outer box says nothing about the boxes inside it.
- **To write a value that may be shared, `_dup` it first**, and write the copy. That covers any result `T`. It may be, or contain, one of the program's constants, which no one may write.
- **`_share` before a call does not keep an old version.** Both holds are of the same boxes. For undo, or to compare, keep a `_dup`.
- **Building:** a value made with a constructor is alone if each part given to it was alone. A shared string or function does not change that.

### 3. Count inside the instance

`_share`, `_dup`, `_drop` and the constructors run between `lm_begin` and `lm_end` of the instance that made the value, or in a hosted operation that it called, on the thread of that call. Counts are not atomic and the pool has no lock.

- Values never move between instances. A small block dropped in another instance joins that instance's pool and is used after its own instance is destroyed.
- Dropping a small block with no instance current crashes, because the pool is found through the current instance. **AddressSanitizer hides this**, since it turns the pool off. Test a host with `-DLM_POOLED=1` as well.
- One thread at a time may use an instance and its values, and handing them to another thread needs the usual synchronization. Reading fields between entries needs no `lm_begin`.
- `lm_begin` returns `LM_STATUS_LIFECYCLE_ERROR` while an entry of the instance runs, in a second `lm_begin`, and after a fault. A hosted operation needs neither call. Inside the span of one instance a host may begin another, and must end it first.
- **Running out of memory between `lm_begin` and `lm_end`, or in a hosted operation, ends the process**, with a message on stderr. Jumping out of a helper would skip the host's own frames. The other choice was a status from every helper, which a host would have to test at each step of building a value.
- `_dup` and `_drop` go along a list in one stack frame, and along whatever is last in a recursive case, such as the right side of a tree. Other nesting uses the stack for each level, also a chain through a second type such as `Option(Node)`.

### 4. Nothing outlives `lm_destroy`

It frees every box of the instance, whatever its count. Dropping values first is allowed and not needed. Copy out what must last, such as the bytes of a string.

### 5. After a fault, only destroy

A fault (`LM_STATUS_FATAL`) jumps out of the program wherever it was. What was lent as `mut ~T` or given may be half written or freed: do not read or drop it. A value the host held apart from it can still be read. Nothing can begin on a failed instance, so nothing can be dropped, and `lm_destroy` frees it all.

A **declared error** is not a fault. The lent variable is whole and alone, and keeps what the program had written, since nothing is rolled back.

### 6. While a value is lent, leave it alone

- During the call, do not touch the variable, from a hosted operation either: the program may hold newer fields in locals and write them at the end.
- Do not lend one variable twice in a call, or pass a value that shares boxes with it.
- After the call, start again from the variable. The boxes that it pointed at may be freed.
- A pointer that a hosted operation receives for `mut ~T` ends when the operation returns. To replace the value, drop the old one and store one that is alone. The value must be whole however the operation ends, except after a fault.

### 7. Call a `once` function at most once

Calling it with the helpers of its `once` type ends the hold on it, so do not use it again, and never share it. Drop it if it is not called. An ordinary function is called any number of times and dropped at the end, like any value. A function belongs to its instance, and cannot be called once that has failed.

### Building valid values

Constructors take care of these, except that `lm_String_make` trusts the host to give it valid UTF-8. A host that fills in the structs itself must keep them:

- The tag is one of the type's cases, and a boxed case has a box.
- An empty string is `NULL`. Other strings are valid UTF-8, and are not written after they are made.
- A vector has `length <= capacity`, and `elements` is `NULL` if the capacity is zero. A capacity of `SIZE_MAX` is the program's mark for a view of another vector, which cannot be dropped, shared or grown.
- There are no cycles.

## The rules on Go

There is nothing to count, release or begin. The other rules are the same, because assigning a value copies its pointers and slices:

- **Write only what is alone.** Writes through a lens and appends go straight into shared memory. Keep a `T_dup`, not a copy of the struct, before lending a value or giving it as `mut`. A vector made from a slice is not alone while the host uses the slice, or another with the same array. Constants belong to the whole process, so writing one changes it for every instance.
- **After a fault**, do not use what was lent or given. A value held apart is still good, even after `Destroy`, and in another instance.
- **While a value is lent**, do not touch it, and do not keep a pointer that an operation was given for `mut ~T`. One goroutine at a time may use an instance and its values, unless there are [tasks](#tasks-on-go). Two may read a value that no one writes.
- **Valid values:** a string is valid UTF-8, the tag is one of the type's cases, and a boxed case has a pointer that is not nil. The zero value of a union is its first case, which is not valid if that case is boxed. There are no cycles.
- **A function** belongs to its instance. Calling does not use up a hold, but a `once` function is still called at most once.

### Tasks on Go

With `"scheduler": true` tasks are goroutines that run in parallel. The generated code keeps the instance itself safe, so nothing here needs a lock of the host's. What the host shares with itself, such as the fields of its `Host`, is its own to protect.

| What | When and on which goroutine |
| --- | --- |
| An operation, or a function of the host's | Called by several tasks at the same time, each on its own goroutine. A detached task calls between entries too, also after the entry of a `single` instance |
| `T_call` | Allowed at any time and on any goroutine, also several at once: in an operation, beside one, during an entry, or between entries. It does not hold up an entry |
| An entry | One at a time. Another is refused with `StatusLifecycleError` while one runs. It may be called from an operation that a detached task called, if none runs |
| `Destroy` | On any goroutine, but refused while an entry runs. It does not wait: see below |
| `T_make`, `T_dup`, constructors | At any time |

- **What crosses without `mut` is shared from then on.** That is a plain argument of an entry, an operation or a `T_call`, and a plain result of any of them. A task may keep it after the call has returned, so any goroutine may read it, and no one may write it, ever. To go on writing a value, pass a `T_dup` of it.
- **`mut` means what it did.** What is given or lent must be alone, so no other goroutine may use it. No task can borrow a variable that is lent (`borrowed-capture`), so it is the host's alone again once the call has returned.
- **A context is done** when the operation's task is cancelled. Then return `StatusCancelled`, or a result or a declared error after all. Returning it when the context is not done is a fault. An operation that is given a value which must not be lost, such as `close :: (mut Conn) ={!Async}> ()`, is never interrupted, and its context is done only when the instance is stopped. It may not return `StatusCancelled`.
- **A fault stops the whole instance**, whether it is in the entry, in any task or in a `T_call`, and the first one is what counts. Every context is done. Whatever waits, or is about to call the host, goes no further, without a cleanup. The entry returns `StatusFatal` with that fault. If none runs, the next is refused, with the fault in its message. ABI 1 and 2 end the process if a task panics.
- **`Destroy` stops the tasks** that are left in the same way.
- **After a fault or `Destroy` a task may still be on its way out.** An operation that it is in goes on until it returns, and what it returns is dropped. One may be just about to begin. So let operations return soon once their context is done, and do not take away what they use before they have. A task that only computes is not stopped before it waits or calls the host.

## Under hot reload

`run --hot-reload` replaces the program under a running host, between any two of its instructions. The rules stay the
same, and the host needs nothing more:

- **Every version has the layouts that the host was compiled with.** An edit that changes them
  [asks for a restart](hot-reload.md#hosts-that-hold-the-programs-values).
- **Versions do not matter to a value.** What one of them made, constants included, can be read, shared, copied, lent,
  given and dropped with any other, and is still ended once.
- **A function that the host holds** keeps the body that it was made with, and what it captured. What it calls
  by name is new.

## What checks the rules

| Broken rule | What finds it |
| --- | --- |
| 1, a missing drop | A count of the instance's allocations with the pool off. A leak checker finds nothing after `lm_destroy` |
| 1, an extra drop; 2, a shared `mut` argument; 4; 6 | AddressSanitizer, if the freed box is touched |
| 2, a shared value that is lent, also on Go | Nothing. The other holder's value changes |
| 3, no instance | A crash with the pool on. Nothing under AddressSanitizer |
| 3, two threads at once | ThreadSanitizer, if a test does it. On Go, the race detector (`go build -race`) |
| Tasks on Go: a shared value that is written | The race detector, if a test reads it in another task |
