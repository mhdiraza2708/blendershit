# Crystal Vandal: the concept sheet, built in Blender and animated

![Concept (top) vs. Blender render (bottom), side and opposite views](renders/compare.jpg)

*Top of each pair: the concept sheet. Below it: the Blender model, orthographic, same framing.*

## Render the video on your machine

![First-person preview, mid-burst](renders/pov_preview.png)

*One preview frame (720p, low samples), mid-burst. The full video is yours to render.*

`vandal_skin.blend` is set up to render the finished showcase with sound. It's self-contained:
textures and the soundtrack are packed inside.

1. Open `vandal_skin.blend` in Blender 4.2+ (made with 4.5 LTS).
2. Press **Ctrl+F12** (Render → Render Animation).
3. You get `renders/vandal_showcase.mp4` next to the .blend: 1920 × 1080, **60 fps**, 916 frames
   (15.3 s), EEVEE at 64 samples with volumetric haze and depth of field, H.264 + AAC.

It's heavier than a plain turntable because of the haze, depth of field and particles. To speed it
up, lower *Output Properties → Resolution %* or *Render Properties → Samples*. To render one
animation, set the frame range to its markers on the timeline:

| animation | showcase frames | what happens |
|---|---|---|
| equip | 1–79 | the rifle swings up from below-right, the left hand comes in to the handguard, the crystals ignite with a burst of shards |
| shoot | 141–251 | 12-round burst at ~10 rounds/s: smooth muzzle climb, per-shot kick and camera recoil, crystal muzzle flash, sparks, tracers, crystal casings ejected right and tinkling on the floor |
| reload | 313–495 | cant the rifle; the left hand pulls the mag and drops it (it thuds off-screen), brings a fresh one and slaps it home (dust burst); wind-up, then a crystal "charge" jolt with a shard burst |
| inspect | 557–855 | the left hand lets go; the right hand presents the left flank, barrel-rolls to the right flank while the floating crystals orbit out, flare and leave sparkle trails, then rolls home |

Idle (breathing sway) fills the gaps between them.

### What's in the showcase scene

- **POV**: 20 mm lens (wide, like a game's viewmodel FOV). The camera and the whole rig hang off one
  eye empty (`CamRig`), so per-shot recoil and the slow handheld sway (noise modifiers) move the
  world, the way a first-person view does.
- **Hands (reference)**: low-poly gloves and sleeves in the gun's faceted style, on their own bones
  (`hand_r` on the grip, `hand_l` on the handguard). The left hand does the reload and lets go
  for the inspect.
- **Environment**: an original stylised firing-range hall. Reflective floor with a glowing grid,
  pillars with purple trim, ceiling light strips, crystal-marked targets, a glowing crystal sign at
  the end, and volumetric haze.
- **Lights**: area lights in the ceiling strips, a purple back glow, a muzzle-flash light driven by
  the flash bone, and three crystal lights on the gun that pulse with `Vandal_Rig["glow"]`.
- **VFX (particles)**: muzzle sparks, tracers, crystal casings, dust when the mag seats, shard
  bursts on ignite / charge / inspect flare, sparkle trails, and floating motes.
- **Sound** (generated, packed): layered gunshot (transient, crack, body, sub-bass, crystal ring,
  mechanism), casing tinkles, reload foley, crystal charge and ignite sweeps, cloth, room tone,
  and a generated room reverb.

![Perspective render, camera matched to the concept's perspective panel](renders/perspective_matched.png)

## How it is made "1:1"

The goal was to match the concept sheet, not to re-imagine it. So instead of eyeballing shapes,
[`trace_concept.py`](trace_concept.py) reads the sheet itself ([`ref/concept.png`](ref/concept.png)):

- **Silhouette**: segmented from the *side view* (colour distance from the backdrop), outline
  smoothed, holes such as the trigger guard kept.
- **Parts**: the magazine and the three floating crystals are cut out with hand-placed polygons
  so they can move. The painting fuses them to the body. A soft drop shadow beside the magazine
  is cut away.
- **Solids (the hand-modelled part)**: each part of the gun has a thickness set by hand in
  `REGIONS`: muzzle spike 2 cm, handguard 3 cm, receiver 4.4 cm, stock 4.2 cm, grip 3 cm,
  magazine 2.7 cm. The sizes are checked against the top view. Each part is a flat-sided solid:
  straight side walls all round the outline (55 % of its thickness), then one steep, narrow
  chamfer up to a flat side face. Thin features such as the crystal spikes, fins and sights never
  reach their cap, so the chamfers meet and they become sharp ridges.
- **Raised plates**: the silver armour plates painted on each flank stand 2 mm proud, with crisp
  step edges along the painted plate outlines. The right flank's plates follow the opposite view.
- **Topology**: vertices sit only on the outline, the chamfer line, the plate edges (inside and
  outside, for a sharp step) and a sparse 12 px grid. Big faces stay flat. Flat shading makes
  every triangle a facet.
- **Surface**: the left flank is textured with the side view's own pixels. The right flank uses
  the *opposite view*, mirrored and registered onto the side view (affine ECC fit, silhouette
  IoU 0.91). The glowing purple areas of the painting are extracted as an emission map that the
  rig's `glow` property drives.

Scale: 0.95 m muzzle to butt, which works out to 0.97 mm per concept pixel.

### What can't be 1:1 (and why)

- **The front and back views.** They are drawn ~2.5× taller than the gun is in the side view
  (515 px tall vs. ~205 px). No single 3D shape satisfies both, so they are not used.
- **The two flanks disagree slightly.** The opposite view isn't an exact mirror of the side view
  (IoU 0.91). The right flank uses the side view's silhouette with the opposite view's paint, so a
  few panel edges are slightly off on that side.
- **Detail is capped by the sheet.** The side view is ~1000 px wide, so the texture holds about
  1 px per mm. Close-ups go soft, and rendering above 720p adds little.
- **Unseen surfaces are inferred.** The top, bottom and ends of the gun come from the bevel, not
  from paint.

## Rig and animations

`Vandal_Rig` bones: `root › gun › mag, flash, hand_r, hand_l, fx_ring › fx1..fx3`. The custom property
`Vandal_Rig["glow"]` drives all crystal emission (1 = rest).

| action | frames (authored @30, played @60) | notes |
|---|---|---|
| `Vandal_Equip` | 40 → 79 @60 | draw: swing up, left hand arrives, crystals ignite (`glow` 0 → 3.2 → 1), shards fly out |
| `Vandal_Idle` | 31 | loopable breathing sway |
| `Vandal_Shoot` | 56 | 12 shots, 3 frames apart; flash uses constant interpolation so it pops |
| `Vandal_Reload` | 92 | mag falls straight down *in world space* even though the gun is canted |
| `Vandal_Inspect` | 150 | poses are solved so the gun's centre lands on the view axis 1 m out |

All five are stored with fake users. The scene plays them back to back on an NLA track called
`Showcase`, with timeline markers EQUIP / SHOOT / RELOAD / INSPECT. The floating crystals' slow drift is a
driver, so it is Blender-only.

## Files

| file | what |
|---|---|
| `vandal_skin.py` | builds everything from `ref/`: mesh, materials, rig, actions, scene, sound, renders |
| `trace_concept.py` | turns `ref/concept.png` into `ref/trace.json` + the textures (needs OpenCV + SciPy) |
| `vandal_skin.blend` | prebuilt scene, textures packed in |
| `vandal_skin.glb` | mesh + skeleton + the five actions, for Unity / Unreal / Godot / three.js |
| `ref/` | the concept sheet, the traced data, the textures (`*_albedo`, `*_emit`, `*_glow`), and `trace_debug.png` showing the triangulation over the painting |

The `.glb` material is base colour = painting, emissive = painting × glow mask. In an engine,
drive the emissive strength yourself to reproduce the shot and inspect pulses.

## Usage

Blender 4.2 or newer (tested with 4.5 LTS).

```bash
blender -b -P vandal_skin.py -- --save vandal_skin.blend
```

```bash
blender -b -P vandal_skin.py -- --res 1280x720 --render-anim renders/vandal_showcase.mp4
```

```bash
blender -b -P vandal_skin.py -- --sheet renders/sheet
```

```bash
blender -b -P vandal_skin.py -- --export-glb vandal_skin.glb
```

| option | meaning |
|---|---|
| `--engine eevee\|cycles` | EEVEE (default) or Cycles on the CPU |
| `--res WxH`, `--samples N` | resolution and samples |
| `--render-anim PATH.mp4` | render the showcase to `PATH_frames/`, then encode it plus one mp4 per clip, with sound (needs `ffmpeg` on PATH) |
| `--frames A-B` | render only these frames. Already-rendered frames are skipped, so you can resume or split the job |
| `--encode-only` | just encode existing frames |
| `--still FRAME PATH` | one frame of the showcase |
| `--sheet DIR` | side / opposite / top / front / perspective renders of the rest pose |
| `--save PATH`, `--export-glb PATH` | save the .blend / export glTF |

To re-trace after editing the cut polygons in `trace_concept.py`:

```bash
pip install opencv-python-headless scipy numpy
```

```bash
python trace_concept.py
```

## Note

This is fan art of a skin concept for Riot's Vandal. Valorant has no custom-skin support, and
modifying the game client violates its terms and gets accounts banned. Use the model in Blender,
your own projects, or a portfolio.
