# MR Hologram Desk

A WebXR hologram desk for Meta Quest 3S: grab, scale and explode 3D models over your real desk.
No build step. Three.js loads from a CDN.

## Add a Claude Artifact model in 10 seconds

1. Drop `my-model.js`, `.glb` or `.gltf` into `models/`.
2. Push to `main`. The GitHub Action rebuilds the manifest and redeploys.
3. Press **Reload Models** on the desk panel once the deploy finishes (about a minute).

A `.js` model exports one function:

```js
export default function buildModel(THREE) {
  const group = new THREE.Group();
  // group.add(new THREE.Mesh(...)) - use one mesh per part for a better exploded view
  return group;
}
```

Leave out the artifact's scene, camera, renderer and animation loop. Size and position don't matter,
because every model is centred and fitted. For motion, set
`group.userData.update = (seconds, delta) => { ... }` and rotate parts there.

Models run as code on your page, so only add `.js` files you trust.

## Private models

Anything in `models/` is public. To keep a model private, encrypt it instead:

1. Once, in a terminal: `node tools/lock-models.mjs --set-password`. Use at least four random words.
2. Put `.glb` files in `.private/models/`, which git ignores, and run `node tools/lock-models.mjs`.
3. Commit `models/locked/` and `models/manifest.json`, then push.

On the headset, type the password under **Your models are locked** before entering MR. That browser
remembers it until you press **Lock my models**.

Files are encrypted with AES-256-GCM, names included. Anyone can download them and guess passwords
offline, so a long password matters. Changing it re-encrypts everything, but Git history keeps the old copies.

With Claude Code, open this folder and say "sync my models" to import your Claude 3D Builds designs. `CLAUDE.md` has the steps.

## Controls in the headset

| Gesture | Result |
| --- | --- |
| Pinch or close one hand on the model | Move and rotate |
| Pinch with both hands, spread or close | Zoom from 0.2x to 4x, and move |
| Two open palms facing each other around the model, spread or close | Explode or assemble |
| Poke a model's name on the panel | Switch to that model without leaving AR |
| Poke a panel button | Next Model, Reset, Recenter, Reload Models |

The base ring brightens when a hand can grab, turns amber while you hold or zoom, and pink while you explode.

Touch controllers also work: the trigger is the pinch, and squeezing both grips is the open palms.

To tune the feel, edit the constants under "Hand feel" at the top of `index.html`.

## Run locally

```
node scan-models.js
python -m http.server 8123
```

Open http://localhost:8123. WebXR needs HTTPS or localhost, so use the GitHub Pages URL on the headset.
The repo's `manifest.json` is only rebuilt when you run the script; the published one is always fresh.
