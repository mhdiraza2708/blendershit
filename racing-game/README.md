# Coast Run

A Three.js racing game on a 4.4 km coast road: pick one of four cars, then two laps against four rivals, or a free drive. Everything (car, road, scenery, textures, sound) is made in code; there are no model or image files.

## Run it

No build step. Serve this folder and open it in a browser:

```bash
cd racing-game && python3 -m http.server 8765
```

Then open <http://localhost:8765>. `studio.html?view=front` shows the car alone (`front`, `back`, `side`, `tail`, `front34`, `rear34`); add `&car=umbra`, `bruiser` or `switchback` for the others.

## Controls

| Key | Does |
| --- | --- |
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
| `js/world.js` | Terrain, sea, cliffs, trees, houses, the town, signs and lamps |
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
