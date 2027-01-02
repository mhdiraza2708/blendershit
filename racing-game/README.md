# Coast Run

A Three.js racing game on three roads: pick a road and one of four cars, then two laps against four rivals, or a free drive.

| Road | Length | What is there |
| --- | --- | --- |
| Coast Road | 4.4 km | Sea cliffs, harbour town, beach, sea gallery, viaduct |
| Alpine Pass | 4.0 km | Frozen lake, chalet village, hairpins, summit tunnel, cable car. Rain falls as snow |
| Red Canyon | 3.7 km | Long straights, motel strip, a canyon with a stone arch over the road |

Cars, roads, buildings and sound are made in code. Ground surfaces are photo scans and the trees are real branch-and-leaf models, and the crowd is twelve MakeHuman people; [CREDITS.md](CREDITS.md) lists where they come from.

## Run it

No build step. Serve this folder and open it in a browser:

```bash
cd racing-game && python3 -m http.server 8765
```

Then open <http://localhost:8765>. `studio.html?view=front` shows the car alone (`front`, `back`, `side`, `tail`, `front34`, `rear34`); add `&car=umbra`, `bruiser` or `switchback` for the others.

## Controls

| Key | Does |
| --- | --- |
| 1 2 3 in the menu | Choose a road (R1 on a controller) |
| ← → / C in the menu | Choose a car / change its paint |
| W A S D or arrows | Drive |
| Space | Handbrake |
| C | Camera: chase, close, cockpit, bonnet |
| R | Back to the road |
| Shift or E | Nitro (drift, overtake or follow a rival closely to fill it) |
| Mouse | Look around; click to lock the pointer |
| Q | Look back |
| N / V | Time of day (sunset, night, day) / rain |
| G / B | Colour grade / motion blur on and off |
| T | Picture settings: a slider for each grade value, bloom, blur, shafts, resolution |
| P | Photo mode (drag to orbit, scroll to zoom, H hides the hint) |
| F | Cost of each pass in ms |
| K | Music on and off |
| M / Esc | Mute / pause |

PS5 and other standard controllers work (the menu lists the buttons), and touch screens get on-screen buttons.

## Files

| File | Holds |
| --- | --- |
| `js/car.js` | The Coast GT, and the car object that can change model and paint |
| `js/cars.js` | Umbra, Bruiser and Switchback: shapes, openings, parts and handling, as data |
| `js/carkit.js` | Shared car building: curved shells, cut panel gaps and vents, baked relief, materials, wheels |
| `js/track.js` | The road's path, its surface and the wet reflections |
| `js/maps.js` | The three roads as data: path, zones, colours, names |
| `js/assets.js` | Loads the ground scans and tree models |
| `js/people.js` | The crowd: loads the twelve people, works out their poses, and places them at three levels of detail |
| `js/ground.js` | Land and mountains, and the material that blends the ground scans |
| `js/scatter.js` | Places trees, bushes, grass and rocks at three levels of detail |
| `js/alpine.js`, `js/desert.js` | Everything that only exists on those two roads |
| `js/world.js` | Builds a map: sea, houses, the coast town, signs and lamps |
| `js/scenery.js` | Festival stands, pier, viaduct, sea gallery, lighthouse, boats, boards, palms |
| `js/cockpit.js` | The cabin: wheel, dash screen and live mirror |
| `js/fx.js` | Nitro flames and trails, smoke, dust, sparks, skid marks, rain |
| `js/light.js` | Sunset, night, day and rain; soft shadows; the nearest signs and lamps as real lights |
| `js/post.js` | Every pass from the shadow map to the grade, and their timing |
| `js/warm.js` | Makes shaders and cars ready in the background, so rain, a new car or a race starts without a pause |
| `js/drive.js` | Car physics, rivals, collisions, cameras and mouse look |
| `js/music.js` | The soundtrack in code: menu theme, two driving tracks, victory theme |
| `js/main.js` | Start-up, race rules, frame loop |

## Cost of each pass

These figures were taken on Coast Road **before** the three-map update. That update raised a daytime frame from about 3.6 to 6.0 million triangles and from 707 to 885 draw calls, so expect higher figures now. No real graphics card has been measured.

Milliseconds at 1280×720 in the town at night in rain, the heaviest case. **These come from a software renderer with no graphics card**, so only the proportions mean anything. Press F for real figures on your machine.

| Pass | Before | After | What changed |
| --- | ---: | ---: | --- |
| Shadow map | 42 | 42 | |
| Car cube map | 229 | 39 | One face a frame instead of six |
| Road mirror | 628 | 245 | Half resolution |
| Scene | 1417 | 1401 | 8 sign and lamp lights instead of 10 |
| Velocity | 37 | 40 | |
| Ambient occlusion | 132 | 36 | Half resolution |
| Light shafts | 3649 | 845 | Half resolution |
| Combine | 21 | 20 | |
| Motion blur | 74 | 73 | |
| Bloom | 40 | 41 | |
| Grade | 37 | 35 | |
| **Total** | **6306** | **2816** | |
| Draw calls | 851 | 616 | |

If the frame rate stays under 50, resolution steps down by itself to 55% at the lowest. Picking a resolution in the settings (T) turns that off.

Three.js 0.169.0 is included in `vendor/three` under its MIT licence.
