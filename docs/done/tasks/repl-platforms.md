Currently the web playground only supports laminar:default applications. Let's add support for some more platforms. Here's the vision:

- a platform can define a web UI to be shown in the web playground. I'm not sure how this should look; whether it's plain HTML/JS/CSS or a React component or something, you decide what makes the most sense
- When a document is loaded in the playground requiring that platform, the REPL tab is split into two panes (left/right or top/bottom, whichever makes more sense). One pane has the REPL as normal, and you can call toplevel functions and use toplevel consts and stuff. The other pane is the "platform pane". The "demo-io" platform would list any files that were written, and have a little baby terminal emulator for the 'Console' module, handling getInput and waitKey, and showing the output of print and write. It would also show the final output exit code of the program.
- the image-draw platform would have the form for filling out the Config value, and a button to "run", and it would also display any canvases (including the default canvas)
- the tea-ui platform could render the UI in its pane

For the purposes of this task, only the demo-io platform needs to be supported, but we should design things such that it's not too hard to add in those other platforms.
