A "browser platform" means the glue code (including REPL support and Panel UI) necessary for a laminar platform to support the web playground.
Currently the browser platforms we have are ad-hoc, defined in web/browser-platform-state and web/browser-platforms.
They should instead be defined in the platform directories themselves, e.g. examples/platforms/text-game/host/browser or something like that.

This will make it much easier to add browser support to more platforms.
As part of this, please add browser support to the image-draw and portable-cli platforms.
