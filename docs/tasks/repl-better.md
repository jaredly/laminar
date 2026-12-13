
- repl should support imports, and there should be a sticky header listing all definitions & imports
- repl should automatically import the editor's source as `Scratch`, so you can define `fn greet()` in the scratch

...
hmmmmm
so on the one hand, I want the editor's source to be wrapped in

type Scratch := []
impl Scratch {

/* the editable source in the editor */

}

/* with like any toplevel expressions being dropped outside of the impl so they're legal */

On the other hand, I want the editor's source to be normal source...
also there's the platforms angle...

I also want the editor's source to autoeval, not requiring you to click 'run'
