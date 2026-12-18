Currently, platform 'laminar_generated' files are depended on by backend-specific host files (for example examples/platforms/image-draw/host/ts-browser/index.ts), but these files aren't actually present in the source tree while developing. This makes IDE support worse, as all such imports show up as errors.
I presume those files are generated in some temporary directory on an as-needed basis.
I'd like them to just be generated into the source tree (and .gitignored if the user wants to).

Plan: [`docs/plans/platform-build-in-place.md`](../plans/platform-build-in-place.md)
