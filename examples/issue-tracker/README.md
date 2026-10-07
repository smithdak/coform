# Representative browser application

A dependency-free issue tracker with create, edit, completion, search/filter, and browser-local persistence. It is a representative application for the offline Linux build and independent browser verification profile. It is not a claim of live-provider execution or shared server persistence.

Build with `COFORM_OUTPUT_DIR=/absolute/output node build.mjs` from this directory, then serve that output over HTTP. The same script runs under Coform's existing protected Docker build driver. Its source path policy can expose `src/index.html`, `src/client.js`, and `src/site.css` while protecting `build.mjs`.

The independent scenario configuration lives outside this candidate repository, in `packages/delivery/src/issue-tracker-profile.ts`. It verifies behavior, keyboard input, mobile layout, reload persistence, and automated accessibility against the exact built artifact. Source authors cannot edit those scenarios through the engineering broker.
