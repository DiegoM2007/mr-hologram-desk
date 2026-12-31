# MR Hologram Desk

A WebXR hologram desk for Meta Quest 3S: grab, scale and explode 3D models over your real desk.
No build step. Three.js loads from a CDN.

## Add a Claude Artifact model in 10 seconds

1. Drop `my-model.js`, `.glb` or `.gltf` into `models/`.
2. Push to `main`. The GitHub Action rebuilds the manifest and redeploys.
3. Poke **Settings**, then **Reload Models** on the panel once the deploy finishes (about a minute).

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

The page and the panel are in Spanish while the speech language is Spanish, and in English otherwise. The English names are used here.

| Gesture | Result |
| --- | --- |
| Pinch near the model with one hand | Move and rotate. Let go and it falls onto the board; let go of it tilted and it tips over |
| Pinch a white bar at the front of the board | Raise or lower the board, with the model on it |
| Pinch with both hands | Scale from 0.2x to 4x, and move |
| Close both fists around the model | Move them apart to explode, together to assemble. A sign shows how far. Open your hands to leave it there. Not while **Ruler** is on |
| **Settings**, then **Gravity** | Off: the model floats where you let go of it. On: it falls onto the board |
| Poke **Ruler** | Poke **New**, or pinch with both hands away from other rulers, to add one, up to 16. Pinch near an end to move that end, or near the middle to move it all: white dots show what you will take. A second hand takes the other end. Bring two ends within 3 cm of each other and they turn green: let go to join them. A joined corner moves as one, and the middle of any ruler moves the whole figure. To take a corner apart, hold it with one hand and pull one ruler out with the other. Slide along the numbers on the panel to choose one, and poke **Delete** to remove it. Rulers stay until you reload the page. They also show the length on the real thing when the model isn't at its true size |
| Poke **Whiteboard** | Shows a whiteboard, on your left the first time. Pinch within 13 cm of it to paint, like holding a marker, and open your fingers to stop. A ring shows where the line will go. Below it are four colours, **Thick**, **Eraser**, **Undo** and **Clear**, which **Undo** also takes back. The drawing is saved in this browser |
| Poke **3D pencil** | Pinch in the air to draw lines in 3D. An end near the end of another line or ruler joins it, and a line that ends where it began is closed. The panel shows four colours, **Eraser**, which removes the lines you pass through, and **Clear**, and its **Undo** takes back lines. Models can't be grabbed meanwhile. The sketch is saved in this browser, and hidden while the pencil is off |
| Slide along **Explode** | Takes the selected model apart, or puts it back together |
| Poke **New one** | Empties the board for a new project. The models stay in the list, and **Undo** puts them back. Every visit starts with an empty board too. Drawings and rulers aren't touched |
| Poke **Models** | Opens the list. Poke a model to show it instead of the selected one. The lit ones are on the board |
| **Models**, then **Add** or **Remove** | Then poke a model, to put it beside the others, up to six, or to take it off the board but not out of the list. You can take off the last one too. The last model you took in your hand is the selected one: the panel and Claude work on it |
| **Settings**, then **True size** | Shows the selected model as big as the real thing. Poke it again for the normal size |
| **Settings**, then **Motion** | Stops or starts the moving parts of models that have them |
| **Settings**, then **Reset model** | Puts the selected model back in its place |
| **Settings**, then **Export STL** | Saves the selected model for a 3D printer, assembled, in millimetres. It goes to your PC when you are connected to it, otherwise it is a download |
| Poke **Undo** | Take back Claude's last change |
| Poke **Talk** | Speak to Claude; poke again to send, stop or interrupt |

Poke **Unlock** to arrange things: pinch the panel to move it, or the board to move the whole desk. Pinch the board with both hands, far apart, to turn it as well. The whiteboard moves and turns the same way, on its own. Then poke **Lock**.
That fixes both to their places in your room, so they are there again next time. If the headset doesn't recognise a place within ten seconds, or it is more than three metres away, that board starts next to you.
The place of the panel is remembered too. A model that falls off the board comes back. **Reset layout**, which is there while things are unlocked, forgets the fixed places and brings everything back in front of you. So does holding the Meta button when no place is fixed. Touch controllers also work: the trigger is the pinch.

## Talk to Claude

Say "make the rails red", "hide the laptop", "lift the left pad ten centimetres" or "undo that".
Claude can change the colour, size, visibility and position of parts, switch models, and explode them.

It can also build: "build me a lighthouse on a rock", "add a sailing boat next to it", "cut a round hole in the tank".
You can have it add a model beside the others, make wheels or propellers turn, or set a measurement: "make it 12 cm long".
It can also build what you sketch: draw on the whiteboard and say "build what I drew". It can also develop
what you draw in the air with the 3D pencil, or shapes made of joined rulers: "develop what I drew", "make a tent with this shape",
"add this lid to the mug". A new model gets the size of the drawing. Drawings are sent to Claude only when it looks at them for a request like that.
Claude writes modelling code, which `workshop.js` runs in a sealed worker with no access to the page, your data or the
network. Built models are saved in that browser only, and clearing its site data deletes them, unless
you use your PC (see [Your models on your PC](#your-models-on-your-pc)). Changing one of the models
in `models/` makes a copy. Colour and size changes to those models last until you reload them.

1. Create an API key in the [Claude Console](https://platform.claude.com/). Make a separate key for this page,
   with a low spending limit and an expiry date. Requests are billed to that account.
2. On the headset, open the page, paste the key under **Talk to Claude**, press **Connect** and allow the microphone.
3. Enter MR and poke **Talk**.

The key stays in the page's memory, or in this browser if you tick **Remember on this device**. It is sent only to
`api.anthropic.com`. Any code running on the page could read it, including `.js` models and the CDN scripts,
so use a key you can revoke. Never put a key in this repo.

With **Say "Claude" to talk in AR** turned on, you can start a sentence with "Claude" instead of poking **Talk**, for
example "Claude, pinta el depósito de verde". It is off at first, because it keeps restarting the browser's speech
recognition and the Quest can beep each time. Speech is Spanish unless you choose another language. **Exit AR** on the
panel takes you back to the page.

The bar under the panel shows how much of Claude you have used, after the first reply. With an API key it is an estimate
in dollars since you opened the page. With Claude Code on your PC it is the share of your plan's session and weekly limits,
which also counts what you use elsewhere.

Speech recognition needs Quest Browser 158 or later. The browser may send your voice to its own speech service.
Replies are always shown on the panel, and read aloud if the browser has a voice.

### Without an API key

If you use Claude Code on your PC, it can answer instead, using the plan it is signed in to. This is for your own use:
don't share the link or code with other people.

1. Sign in with `claude auth login`, then run `node tools/claude-bridge.mjs` and keep that window open.
2. On the headset, on the same network, open the `https://` address it shows. The browser warns that the certificate
   is unknown, because your PC made it itself.
3. Under **Talk to Claude**, type the code from the window and press **Connect**.

The PC serves the whole desk, so models come from this folder. Claude Code runs with no tools: it can't read files
or run commands. The code and certificate stay in `.private/`. `--new-code` makes a new code, and `--local` opens the
desk to this PC only.

#### Voice on your PC

The PC can also turn your speech into text, with [whisper.cpp](https://github.com/ggml-org/whisper.cpp), instead of the
headset's browser. Then the Quest doesn't beep, saying "Claude" is on from the start, and your voice stays on your network.

1. Make a folder with the whisper.cpp release unpacked in `program/` and one model, such as `ggml-small-q5_1.bin`, in `models/`.
2. Write the folder's path in `.private/bridge/whisper.txt`, or set `DESK_WHISPER`, and restart the bridge.

While you are in AR with "Claude" turned on, each sentence the microphone picks up goes to the PC to check for the word.
Recordings are never saved, and only what follows "Claude" is sent to Claude.

#### Your models on your PC

The bridge also keeps the models you build on the PC, so they survive clearing the browser and show up on every device that
connects to it. They go in `.private/builds`, or in the folder named in `.private/bridge/builds.txt` or `DESK_BUILDS`.
The browser keeps its own copy too. Both sides are matched when you connect or press **Reload**, and the newest version wins.
Deleted models move to the `deleted` folder there, which is never emptied. STL files go in the `stl` folder there, and none is ever replaced. Claude itself can't reach these files.

## Run locally

```
node scan-models.js
python -m http.server 8123
```

Open http://localhost:8123. WebXR needs HTTPS or localhost, so use the GitHub Pages URL on the headset.
The repo's `manifest.json` is only rebuilt when you run the script; the published one is always fresh.
