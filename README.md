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

## Controls in the headset

| Gesture | Result |
| --- | --- |
| Pinch near the model with one hand | Move and rotate |
| Pinch with both hands | Scale from 0.2x to 4x, and move |
| Both hands with **Explode Mode** on | Spread to explode, close to assemble |
| Poke the panel | Slider and buttons |

**Recenter** brings the desk in front of you. Touch controllers also work: the trigger is the pinch.

## Run locally

```
node scan-models.js
python -m http.server 8123
```

Open http://localhost:8123. WebXR needs HTTPS or localhost, so use the GitHub Pages URL on the headset.
The repo's `manifest.json` is only rebuilt when you run the script; the published one is always fresh.
