# MR Hologram Desk

Static WebXR app: the app is `index.html`, talking to Claude is `voice.js`, and
`workshop.js` runs the modelling code that Claude writes. `physics.js` is gravity for the model on the board. There is no build step. This repo and its site are **public**.

- AR passthrough only. Never add a VR fallback.
- Allocate nothing in the render loop.
- Never put an API key in the repo, or ask for one: the user types it on the page. Test `voice.js` with a fake API.
- `tools/claude-bridge.mjs` lets Claude Code on the user's PC answer instead of an API key. Keep it tool-less, for the
  user's own use, and serving only `index.html`, `voice.js`, `workshop.js`, `physics.js` and `models/`. Never print or commit its code or certificate.
  With whisper.cpp it also turns speech into text. Keep Whisper on 127.0.0.1, and never save or log recordings or what was heard.
  It keeps the user's built models in the folder named in `.private/bridge/builds.txt`. It may only touch files there that are named
  by a build's id, and it moves deleted ones to `deleted/`. The one exception is `stl/` there: exported STL files, always new ones with a cleaned name. Never put those models in the repo.
- When `voice.js`, `workshop.js` or `physics.js` changes, raise `?v=` in its import in `index.html`.
- Code that Claude writes runs only in the sandboxed worker in `workshop.js`. Never run it in the page or on the PC.
- Every text the user sees needs its Spanish version in `ES` in `index.html`, or in `SPANISH` in `voice.js`.
- Several models can be on the board. Each has a slot; `enter(slot)` makes `current`, `holder`, `body` and the rest its own, and must go back to `selected`.
- The board can be empty: one slot stays, and `current` is null. Every visit starts that way.
- The user's drawings are sent only when Claude calls `look_at_whiteboard` or `look_at_sketch` (3D pencil and rulers). The `<desk>` block only says how much is drawn.
- Rulers with the same number in `tie` share a corner: move it with `moveCorner`, never one end alone.
- The headset sees raised hands badly. `steady()` and `h.raise` smooth them and forgive a flickering pinch; hands at table height stay untouched.
- Test hand gestures with the IWER emulator before pushing. It isn't part of the app.

## "Sync my models"

Imports the user's own Claude 3D Builds designs. Run it only when asked.

The user chose to publish the first four object models without a password. For a new design, ask whether
it should be public or locked, unless they already said.

1. List the user's 3D Builds artifacts and compare them with `.private/sync.json` (slug, version, file).
   Skip unchanged ones. Skip scans or likenesses of people unless the user names one in that request.
2. Download each new or changed design into a temporary folder, outside this repo. Follow the 3D Builds
   type's instructions for its checksum-verified command, and never edit or republish the artifact.
3. Export the built design with `model.export` and a `.json` file name. It keeps every part, colour and position.
4. Convert it: `node tools/build-glb.mjs design.json .private/models/<name>.glb`.
   Put its display name in `.private/names.json`.
5. Public: copy the `.glb` into `models/`, run `node scan-models.js` and set its name in `models/manifest.json`.
   Locked: run `node tools/lock-models.mjs`. If there is no key yet, ask the user to run it with `--set-password`
   in their own terminal. Never ask for, type or read the password. That tool locks everything in
   `.private/models/`, so keep public models out of that folder first.
6. Compare the part count, colours and shape with the original, then update `.private/sync.json`.
7. Before pushing, check `git diff --cached --name-only`: nothing from `.private/`, and only the `.glb` files
   that the user agreed to make public. Keep locked models' names and all artifact links out of the repo.
8. Commit the changes in `models/`, push to `main`, wait for the deploy, then check the live site.
