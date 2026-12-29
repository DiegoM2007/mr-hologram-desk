# MR Hologram Desk

Static WebXR app: all app code is in `index.html`, with no build step. This repo and its site are **public**.

- AR passthrough only. Never add a VR fallback.
- Allocate nothing in the render loop.
- Test hand gestures with the IWER emulator before pushing. It isn't part of the app.

## "Sync my models"

Imports the user's own Claude 3D Builds designs as encrypted models. Run it only when asked.

1. List the user's 3D Builds artifacts and compare them with `.private/sync.json` (slug, version, file).
   Skip unchanged ones. Skip scans or likenesses of people unless the user names one in that request.
2. Download each new or changed design into a temporary folder, outside this repo. Follow the 3D Builds
   type's instructions for its checksum-verified command, and never edit or republish the artifact.
3. Export the built design with `model.export` and a `.json` file name. It keeps every part, colour and position.
4. Convert it: `node tools/build-glb.mjs design.json .private/models/<name>.glb`.
   Put its display name in `.private/names.json`.
5. Run `node tools/lock-models.mjs`. If there is no key yet, ask the user to run it with `--set-password`
   in their own terminal. Never ask for, type or read the password.
6. Compare the part count, colours and shape with the original, then update `.private/sync.json`.
7. Before pushing, `git ls-files .private "*.glb" "*.gltf"` must print nothing unexpected. Keep private
   model names and artifact links out of commits, docs and code.
8. Commit `models/locked/` and `models/manifest.json`, push to `main`, wait for the deploy, then check the live site.
