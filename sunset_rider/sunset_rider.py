"""
Sunset rider: a lone horseman in front of a giant setting sun.

One script builds the whole shot in Blender (Cycles):
  * the rider: the rigged FBX in assets/rider, posed in the saddle from code
  * a procedural white horse (sculpted from primitives, voxel-remeshed) with a
    dark caparison, a hair-curve tail and mane, and reins
  * arrows stuck in rider and horse, a banner on a pole
  * a painted HDR sky card (clouds + sun disc generated with numpy)
  * a grass meadow (geometry nodes), a hill, a hazy army on the horizon,
    layered volumetric haze and ground dust
  * telephoto camera, AgX grade and bloom in the compositor

Usage:
  blender -b -P sunset_rider.py -- --render renders/sunset_rider.png
  blender -b -P sunset_rider.py -- --preset draft --render draft.png
  blender -b -P sunset_rider.py -- --save sunset_rider.blend
"""
import bpy
import bmesh
import math
import os
import random
import sys
import argparse

import numpy as np
from mathutils import Vector, Matrix, Euler, Quaternion

HERE = os.path.dirname(os.path.abspath(__file__))
FBX = os.path.join(HERE, "assets", "rider",
                   "tripo_convert_8f5b07bc-aafe-4e21-95eb-7b1d618d18c0.fbx")

# --------------------------------------------------------------------------
# shot layout (world: camera at origin looking +Y, horse walks toward -X)
# --------------------------------------------------------------------------
ASPECT = 1744 / 901           # the reference frame
LENS = 120.0                  # mm, 36 mm sensor width
CAM_H = 0.40                  # camera height above the grass (m)
PITCH = 1.15                  # camera tilt up (deg) -> horizon at ~63 % down
HORSE_Y = 35.0                # distance to the horse
SUN_FY = 0.11                 # sun centre, frame-height units above centre
SUN_R = 0.37                  # sun radius, frame-height units
SKY_DIST = 3000.0
MARGIN = 1.06                 # sky card overscan


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--preset", default="final", choices=["draft", "preview", "final"])
    p.add_argument("--res", default=None)
    p.add_argument("--samples", type=int, default=None)
    p.add_argument("--render", default=None)
    p.add_argument("--save", default=None)
    p.add_argument("--fbx", default=FBX)
    p.add_argument("--threads", type=int, default=0)
    p.add_argument("--grass", type=float, default=None, help="grass density per m2")
    p.add_argument("--no-haze", action="store_true")
    p.add_argument("--debug-close", action="store_true", help="close-up of horse and rider, no haze")
    return p.parse_args(argv)


PRESETS = {
    "draft":   dict(res=(960, 496),   samples=24,  grass=250),
    "preview": dict(res=(1440, 744),  samples=64,  grass=700),
    "final":   dict(res=(1920, 992),  samples=160, grass=1100),
}


# --------------------------------------------------------------------------
# helpers
# --------------------------------------------------------------------------
def link(obj, coll=None):
    (coll or bpy.context.scene.collection).objects.link(obj)
    return obj


def new_coll(name, hide=False):
    c = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(c)
    if hide:
        c.hide_render = True
        c.hide_viewport = True
    return c


def mesh_obj(name, verts, faces, coll=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    me.update()
    ob = bpy.data.objects.new(name, me)
    link(ob, coll)
    return ob


def mat_nodes(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    return m, nt, out


def principled(name, color, rough=0.6, sheen=0.0, sheen_tint=(1, 1, 1), spec=0.5):
    m, nt, out = mat_nodes(name)
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Specular IOR Level"].default_value = spec
    if sheen:
        b.inputs["Sheen Weight"].default_value = sheen
        b.inputs["Sheen Tint"].default_value = (*sheen_tint, 1)
        b.inputs["Sheen Roughness"].default_value = 0.35
    nt.links.new(b.outputs[0], out.inputs[0])
    return m


def assign(ob, mat):
    ob.data.materials.clear()
    ob.data.materials.append(mat)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


# --------------------------------------------------------------------------
# scene / render
# --------------------------------------------------------------------------
def setup_scene(args, cfg):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.name = "SunsetRider"
    r = sc.render
    r.engine = "CYCLES"
    r.resolution_x, r.resolution_y = cfg["res"]
    r.resolution_percentage = 100
    r.film_transparent = False
    if args.threads:
        r.threads_mode = "FIXED"
        r.threads = args.threads
    cy = sc.cycles
    cy.device = "CPU"
    cy.samples = cfg["samples"]
    cy.use_adaptive_sampling = True
    cy.adaptive_threshold = 0.02
    cy.use_denoising = True
    cy.denoiser = "OPENIMAGEDENOISE"
    cy.max_bounces = 4
    cy.diffuse_bounces = 2
    cy.glossy_bounces = 1
    cy.transmission_bounces = 4
    cy.volume_bounces = 0
    cy.transparent_max_bounces = 8
    cy.volume_step_rate = 2.0
    cy.volume_max_steps = 1024
    cy.caustics_reflective = False
    cy.caustics_refractive = False
    cy.blur_glossy = 1.0
    sc.view_settings.view_transform = "AgX"
    sc.view_settings.look = "AgX - Punchy"
    sc.view_settings.exposure = -0.35
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_depth = "8"
    return sc


# --------------------------------------------------------------------------
# camera + painted sky card
# --------------------------------------------------------------------------
def build_camera(sc):
    cd = bpy.data.cameras.new("Camera")
    cd.lens = LENS
    cd.sensor_fit = "HORIZONTAL"
    cd.sensor_width = 36.0
    cd.clip_start = 0.1
    cd.clip_end = SKY_DIST * 1.5
    cd.dof.use_dof = True
    cd.dof.aperture_fstop = 5.6
    cam = link(bpy.data.objects.new("Camera", cd))
    cam.location = (0.0, 0.0, CAM_H)
    cam.rotation_euler = (math.radians(90 + PITCH), 0.0, 0.0)
    sc.camera = cam
    # focus on the rider
    foc = link(bpy.data.objects.new("Focus", None))
    foc.location = (0.0, HORSE_Y, 1.5)
    cd.dof.focus_object = foc
    return cam


def value_noise(x, y, table):
    n = table.shape[0]
    xi = np.floor(x).astype(np.int64)
    yi = np.floor(y).astype(np.int64)
    xf = (x - xi).astype(np.float32)
    yf = (y - yi).astype(np.float32)
    u = xf * xf * (3 - 2 * xf)
    v = yf * yf * (3 - 2 * yf)
    x0, x1 = xi % n, (xi + 1) % n
    y0, y1 = yi % n, (yi + 1) % n
    a = table[y0, x0]
    b = table[y0, x1]
    c = table[y1, x0]
    d = table[y1, x1]
    return (a + (b - a) * u) + ((c + (d - c) * u) - (a + (b - a) * u)) * v


def fbm(x, y, table, octaves=6, lac=2.03, gain=0.5, seed=0):
    rng = np.random.default_rng(seed)
    s = np.zeros_like(x, dtype=np.float32)
    amp, f, norm = 0.5, 1.0, 0.0
    for _ in range(octaves):
        ox, oy = rng.uniform(0, 200, 2)
        s += amp * value_noise(x * f + ox, y * f + oy, table)
        norm += amp
        f *= lac
        amp *= gain
    return s / norm


def make_sky_image(path, w=3400):
    """Paint the sunset sky as a linear HDR EXR. Rows run bottom -> top."""
    h = int(round(w / ASPECT))
    rng = np.random.default_rng(11)
    table = rng.random((256, 256)).astype(np.float32)

    fx = ((np.arange(w, dtype=np.float32) + 0.5) / w - 0.5) * MARGIN
    fy = ((np.arange(h, dtype=np.float32) + 0.5) / h - 0.5) * MARGIN
    X, Y = np.meshgrid(fx * ASPECT, fy)          # frame-height units
    horizon = -0.13
    sx, sy = 0.0, SUN_FY
    rs = np.sqrt((X - sx) ** 2 + (Y - sy) ** 2)

    def density(X, Y, octaves=7):
        e = np.maximum(Y - horizon, -0.05)
        dist = 1.0 / (e + 0.30)
        cx = X * dist * 3.2
        cy = dist * 6.5
        wx = fbm(cx * 0.8, cy * 0.8, table, 3, seed=3)
        wy = fbm(cx * 0.8 + 7.1, cy * 0.8 + 3.3, table, 3, seed=4)
        base = fbm(cx + 0.45 * wx, cy + 0.35 * wy, table, octaves, gain=0.55, seed=5)
        # big-scale modulation so the deck breaks into banks with gaps
        bank = fbm(cx * 0.35 + 3.0, cy * 0.35, table, 3, seed=6)
        return base * 0.75 + bank * 0.25

    d = density(X, Y)
    # sample a little toward the sun for edge lighting
    vx, vy = sx - X, sy - Y
    vl = np.sqrt(vx * vx + vy * vy) + 1e-4
    step = 0.012
    d1 = density(X, Y, 4)
    d2 = density(X + vx / vl * step, Y + vy / vl * step, 4)

    # coverage: dense high up, broken near the sun, clear on the lower disc
    thr = np.full_like(X, 0.485)
    thr -= 0.05 * smoothstep(0.05, 0.6, Y)
    lower_sun = smoothstep(SUN_R * 1.15, SUN_R * 0.75, rs) * smoothstep(sy + 0.10, sy - 0.10, Y)
    thr += 0.12 * lower_sun
    alpha = smoothstep(thr, thr + 0.07, d)
    alpha *= smoothstep(horizon + 0.02, horizon + 0.20, Y)

    lit = np.clip((d1 - d2) * 18.0 + 0.1 + (d - d1) * 4.0, 0.0, 1.0)
    lit = np.maximum(lit, 0.9 * (1 - alpha) ** 2)     # thin edges glow
    prox = np.exp(-np.maximum(rs - SUN_R, 0) / 0.30)
    low = smoothstep(0.55, -0.10, Y)

    def ramp(t, stops):
        t = np.clip(t, stops[0][0], stops[-1][0])
        out = np.zeros(t.shape + (3,), np.float32)
        for (t0, c0), (t1, c1) in zip(stops[:-1], stops[1:]):
            m = (t >= t0) & (t <= t1)
            k = ((t[m] - t0) / (t1 - t0))[:, None]
            out[m] = np.array(c0) * (1 - k) + np.array(c1) * k
        return out

    bg = ramp(Y, [(-0.6, (2.4, 0.95, 0.20)), (-0.13, (2.2, 0.80, 0.16)),
                  (0.02, (1.30, 0.30, 0.05)), (0.20, (0.48, 0.07, 0.05)),
                  (0.40, (0.13, 0.020, 0.035)), (0.6, (0.05, 0.009, 0.022))])
    glow = np.exp(-np.maximum(rs - SUN_R, 0) / 0.13)[..., None] * np.array((2.0, 0.55, 0.10))
    glow += np.exp(-np.maximum(rs - SUN_R, 0) / 0.02)[..., None] * np.array((3.0, 0.75, 0.12))
    bg = bg + glow

    # sun disc
    inside = smoothstep(SUN_R + 0.0015, SUN_R - 0.0015, rs)
    mu = np.sqrt(np.clip(1 - (rs / SUN_R) ** 2, 0, 1))
    limb = (0.55 + 0.45 * mu)[..., None]
    edge = ((rs / SUN_R) ** 5)[..., None]
    sun_col = np.array((22.0, 15.0, 5.0)) * (1 - edge) + np.array((14.0, 4.2, 0.7)) * edge
    bg = bg * (1 - inside[..., None]) + (sun_col * limb) * inside[..., None]

    # cloud colour: dark plum cores, hot orange rims, brighter toward the sun and horizon
    dark = np.array((0.050, 0.009, 0.011))
    lite = np.array((1.8, 0.24, 0.02))
    brt = (0.45 + 2.2 * prox + 0.7 * low)[..., None]
    L = lit[..., None]
    cc = dark * (1 + 3.0 * prox[..., None]) * (1 - L) + lite * brt * L
    # over the disc: back-lit silhouettes with glowing rims
    on_sun = inside[..., None]
    sun_cloud = np.array((1.1, 0.24, 0.03)) * (0.5 + 3.5 * L) + np.array((5.0, 1.8, 0.35)) * (1 - alpha[..., None]) ** 2
    cc = cc * (1 - on_sun) + on_sun * sun_cloud
    sky = bg * (1 - alpha[..., None]) + cc * alpha[..., None]

    # The palette above was tuned in a perceptual (sRGB-encoded) space; encode
    # it so the card emits those values.  Extends past 1.0 for the HDR sun.
    sky = np.maximum(sky, 0.0)
    sky = np.where(sky <= 0.0031308, sky * 12.92, 1.055 * np.power(sky, 1 / 2.4) - 0.055)
    rgba = np.ones((h, w, 4), np.float32)
    rgba[..., :3] = sky
    img = bpy.data.images.new("SkyPaint", w, h, alpha=True, float_buffer=True)
    img.pixels.foreach_set(rgba.ravel())
    # half-float DWAA keeps the file small enough to pack into the .blend
    sc = bpy.context.scene
    st = sc.render.image_settings
    old = (st.file_format, st.color_depth)
    st.file_format = "OPEN_EXR"
    st.color_depth = "16"
    st.exr_codec = "DWAA"
    img.save_render(path, scene=sc)
    st.file_format, st.color_depth = old
    bpy.data.images.remove(img)
    return bpy.data.images.load(path)


def build_sky(cam, cache_dir):
    path = os.path.join(cache_dir, "sky_paint.exr")
    if os.path.exists(path):
        img = bpy.data.images.load(path)
    else:
        img = make_sky_image(path)
    img.colorspace_settings.name = "Linear Rec.709"

    half_w = SKY_DIST * 18.0 / LENS * MARGIN
    half_h = half_w / ASPECT
    verts = [(-half_w, -half_h, -SKY_DIST), (half_w, -half_h, -SKY_DIST),
             (half_w, half_h, -SKY_DIST), (-half_w, half_h, -SKY_DIST)]
    ob = mesh_obj("SkyCard", verts, [(0, 1, 2, 3)])
    uv = ob.data.uv_layers.new(name="UVMap")
    for i, c in enumerate([(0, 0), (1, 0), (1, 1), (0, 1)]):
        uv.data[i].uv = c
    ob.parent = cam
    ob.visible_diffuse = ob.visible_glossy = ob.visible_transmission = False
    ob.visible_volume_scatter = ob.visible_shadow = False

    m, nt, out = mat_nodes("SkyPaint")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    tex.interpolation = "Cubic"
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Strength"].default_value = 1.0
    nt.links.new(tex.outputs[0], em.inputs[0])
    nt.links.new(em.outputs[0], out.inputs[0])
    assign(ob, m)
    return ob


# --------------------------------------------------------------------------
# world + sun lamp
# --------------------------------------------------------------------------
def build_lights(sc):
    w = bpy.data.worlds.new("World")
    sc.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes["Background"]
    bg.inputs[0].default_value = (0.20, 0.085, 0.10, 1)
    bg.inputs[1].default_value = 0.55

    elev = PITCH + SUN_FY * 2 * math.degrees(math.atan(18.0 / LENS / ASPECT))
    ld = bpy.data.lights.new("Sun", "SUN")
    ld.energy = 7.0
    ld.color = (1.0, 0.50, 0.22)
    ld.angle = math.radians(3.0)
    sun = link(bpy.data.objects.new("Sun", ld))
    # a few degrees off-axis so the tail, mane and backs catch a rim
    sun.rotation_euler = (-math.radians(90 - elev), 0, math.radians(-9))
    # soft warm fill from behind the camera: sky bounce on the shadow side
    fd = bpy.data.lights.new("Fill", "SUN")
    fd.energy = 0.22
    fd.color = (1.0, 0.6, 0.5)
    fd.angle = math.radians(40)
    fill = link(bpy.data.objects.new("Fill", fd))
    fill.rotation_euler = (math.radians(80), 0, math.radians(5))
    fill.visible_volume_scatter = False
    return sun


# --------------------------------------------------------------------------
# terrain, hill, grass
# --------------------------------------------------------------------------
def ground_height(x, y):
    # gentle undulation, flat around the horse, a hill right of the sun
    h = 0.12 * np.sin(x * 0.05 + 1.3) * np.sin(y * 0.03)
    hill = 7.5 * np.exp(-(((x - 34) / 38.0) ** 2 + ((y - 430) / 70.0) ** 2))
    hill += 3.0 * np.exp(-(((x - 80) / 45.0) ** 2 + ((y - 470) / 80.0) ** 2))
    near = np.exp(-((y - HORSE_Y) / 25.0) ** 2) * np.exp(-(x / 20.0) ** 2)
    return h * (1 - near) + hill + 0.14 * near


def build_terrain():
    # radial-ish grid: fine near the camera, coarse far away
    ys = np.concatenate([np.linspace(-5, 60, 66), np.geomspace(61, 1500, 120)])
    xs_n = 161
    verts, faces = [], []
    for j, y in enumerate(ys):
        half = 30 + abs(y) * 0.45
        xs = np.linspace(-half, half, xs_n)
        for x in xs:
            verts.append((x, y, float(ground_height(x, y))))
    for j in range(len(ys) - 1):
        for i in range(xs_n - 1):
            a = j * xs_n + i
            faces.append((a, a + 1, a + 1 + xs_n, a + xs_n))
    ob = mesh_obj("Terrain", verts, faces)
    for p in ob.data.polygons:
        p.use_smooth = True

    m, nt, out = mat_nodes("Ground")
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    b.inputs["Roughness"].default_value = 0.95
    b.inputs["Sheen Weight"].default_value = 0.6
    b.inputs["Sheen Tint"].default_value = (1.0, 0.75, 0.4, 1)
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 0.4
    noise.inputs["Detail"].default_value = 8
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color = (0.05, 0.045, 0.018, 1)
    ramp.color_ramp.elements[1].color = (0.20, 0.16, 0.06, 1)
    nt.links.new(noise.outputs[0], ramp.inputs[0])
    nt.links.new(ramp.outputs[0], b.inputs["Base Color"])
    bump = nt.nodes.new("ShaderNodeBump")
    n2 = nt.nodes.new("ShaderNodeTexNoise")
    n2.inputs["Scale"].default_value = 60
    nt.links.new(n2.outputs[0], bump.inputs["Height"])
    bump.inputs["Strength"].default_value = 0.6
    nt.links.new(bump.outputs[0], b.inputs["Normal"])
    nt.links.new(b.outputs[0], out.inputs[0])
    assign(ob, m)
    return ob


def blade_mesh(name, h, w, bend, segs=5, seed=0, head=False):
    rnd = random.Random(seed)
    verts, faces = [], []
    lean = rnd.uniform(-0.3, 0.3)
    for i in range(segs + 1):
        t = i / segs
        z = h * t
        y = bend * h * t * t
        x = lean * h * t * t * 0.3
        ww = w * (1 - t) ** 0.8 if not head else w * 0.35
        verts += [(x - ww / 2, y, z), (x + ww / 2, y, z)]
    for i in range(segs):
        a = 2 * i
        faces.append((a, a + 1, a + 3, a + 2))
    if head:
        # elongated seed head on top of the stem
        top = Vector(verts[-1]) + Vector((w * 0.17, 0, 0))
        n0 = len(verts)
        hl, hw = h * 0.16, w * 1.6
        for i in range(5):
            t = i / 4
            ww = hw * math.sin(math.pi * (0.15 + 0.7 * t))
            verts += [(top.x - ww / 2, top.y + 0.02 * h * t, top.z + hl * t),
                      (top.x + ww / 2, top.y + 0.02 * h * t, top.z + hl * t)]
        for i in range(4):
            a = n0 + 2 * i
            faces.append((a, a + 1, a + 3, a + 2))
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    return me


def clump_mesh(name, blade, n, seed=0, radius=0.16):
    """n copies of a blade scattered in a disc: one instance instead of n (EEVEE)."""
    rnd = random.Random(seed * 101 + 7)
    bm = bmesh.new()
    for _ in range(n):
        r = radius * math.sqrt(rnd.random())
        a = rnd.uniform(0, 2 * math.pi)
        m = (Matrix.Translation((r * math.cos(a), r * math.sin(a), 0))
             @ Matrix.Rotation(rnd.uniform(0, 2 * math.pi), 4, "Z")
             @ Matrix.Rotation(rnd.uniform(-0.3, 0.3), 4, "X")
             @ Matrix.Diagonal((1, 1, rnd.uniform(0.6, 1.35), 1)))
        tmp = bmesh.new()
        tmp.from_mesh(blade)
        bmesh.ops.transform(tmp, matrix=m, verts=tmp.verts)
        me_t = bpy.data.meshes.new("tmp")
        tmp.to_mesh(me_t)
        tmp.free()
        bm.from_mesh(me_t)
        bpy.data.meshes.remove(me_t)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    bpy.data.meshes.remove(blade)
    return me


def build_grass(density, x_extra=(0.0, 0.0), clump=1, y_max=95.0):
    coll = new_coll("GrassBlades", hide=True)
    mat = bpy.data.materials.new("Grass")
    mat.use_nodes = True
    nt = mat.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    info = nt.nodes.new("ShaderNodeObjectInfo")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color = (0.012, 0.035, 0.006, 1)
    ramp.color_ramp.elements[1].color = (0.09, 0.13, 0.025, 1)
    nt.links.new(info.outputs["Random"], ramp.inputs[0])
    diff = nt.nodes.new("ShaderNodeBsdfDiffuse")
    trl = nt.nodes.new("ShaderNodeBsdfTranslucent")
    gl = nt.nodes.new("ShaderNodeBsdfGlossy")
    gl.inputs["Roughness"].default_value = 0.35
    nt.links.new(ramp.outputs[0], diff.inputs[0])
    tint = nt.nodes.new("ShaderNodeMix")
    tint.data_type = "RGBA"
    tint.inputs[0].default_value = 0.5
    tint.inputs[7].default_value = (0.45, 0.55, 0.06, 1)
    nt.links.new(ramp.outputs[0], tint.inputs[6])
    nt.links.new(tint.outputs[2], trl.inputs[0])
    m1 = nt.nodes.new("ShaderNodeMixShader")
    m1.inputs[0].default_value = 0.55
    nt.links.new(diff.outputs[0], m1.inputs[1])
    nt.links.new(trl.outputs[0], m1.inputs[2])
    m2 = nt.nodes.new("ShaderNodeMixShader")
    m2.inputs[0].default_value = 0.12
    nt.links.new(m1.outputs[0], m2.inputs[1])
    nt.links.new(gl.outputs[0], m2.inputs[2])
    nt.links.new(m2.outputs[0], out.inputs[0])

    blades = []
    for i in range(10):
        head = i >= 8
        me = blade_mesh(f"blade{i}", h=0.13 if not head else 0.19, w=0.005 if not head else 0.0025,
                        bend=random.Random(i).uniform(0.1, 0.45), seed=i, head=head)
        if clump > 1:
            me = clump_mesh(f"clump{i}", me, clump, seed=i)
        me.materials.append(mat)
        ob = bpy.data.objects.new(f"blade{i}", me)
        coll.objects.link(ob)
        blades.append(ob)

    # emitter: a wedge covering the view cone out to ~95 m, plus a band at the horse
    ys = np.linspace(2.5, y_max, 120)
    verts, faces = [], []
    nx = 40
    for y in ys:
        half = 0.9 + y * 0.175
        for x in np.linspace(-half - x_extra[0], half + x_extra[1], nx):
            verts.append((x, y, float(ground_height(x, y))))
    for j in range(len(ys) - 1):
        for i in range(nx - 1):
            a = j * nx + i
            faces.append((a, a + 1, a + 1 + nx, a + nx))
    em = mesh_obj("GrassField", verts, faces)

    ng = bpy.data.node_groups.new("Grass", "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    N = ng.nodes
    L = ng.links
    gi = N.new("NodeGroupInput")
    go = N.new("NodeGroupOutput")
    dist = N.new("GeometryNodeDistributePointsOnFaces")
    dist.distribute_method = "RANDOM"
    dist.inputs["Density"].default_value = density / clump
    dist.inputs["Seed"].default_value = 4
    L.new(gi.outputs[0], dist.inputs["Mesh"])
    ci = N.new("GeometryNodeCollectionInfo")
    ci.inputs["Collection"].default_value = coll
    ci.inputs["Separate Children"].default_value = True
    ci.inputs["Reset Children"].default_value = True
    inst = N.new("GeometryNodeInstanceOnPoints")
    inst.inputs["Pick Instance"].default_value = True
    L.new(dist.outputs["Points"], inst.inputs["Points"])
    L.new(ci.outputs[0], inst.inputs["Instance"])
    ri = N.new("FunctionNodeRandomValue")
    ri.data_type = "INT"
    ri.inputs["Min"].default_value = 0
    ri.inputs["Max"].default_value = 9
    ri.inputs["Seed"].default_value = 1
    L.new(ri.outputs[2], inst.inputs["Instance Index"])
    rr = N.new("FunctionNodeRandomValue")
    rr.data_type = "FLOAT_VECTOR"
    rr.inputs["Min"].default_value = (-0.35, -0.35, 0)
    rr.inputs["Max"].default_value = (0.35, 0.35, 6.283)
    rr.inputs["Seed"].default_value = 2
    L.new(rr.outputs[0], inst.inputs["Rotation"])
    rs = N.new("FunctionNodeRandomValue")
    rs.data_type = "FLOAT"
    rs.inputs[2].default_value = 0.55
    rs.inputs[3].default_value = 1.35
    rs.inputs["Seed"].default_value = 3
    L.new(rs.outputs[1], inst.inputs["Scale"])
    L.new(inst.outputs[0], go.inputs[0])
    mod = em.modifiers.new("Grass", "NODES")
    mod.node_group = ng
    return em


# --------------------------------------------------------------------------
# horse (local frame: +X forward, +Y = horse's left = camera side, Z up)
# --------------------------------------------------------------------------
class Sculpt:
    def __init__(self):
        self.bm = bmesh.new()

    def ellipsoid(self, c, s, rot=(0, 0, 0)):
        m = (Matrix.Translation(c) @ Euler(rot).to_matrix().to_4x4()
             @ Matrix.Diagonal((*s, 1)))
        bmesh.ops.create_uvsphere(self.bm, u_segments=24, v_segments=14, radius=1.0, matrix=m)

    def tube(self, a, b, ra, rb):
        a, b = Vector(a), Vector(b)
        d = b - a
        L = d.length
        q = Vector((0, 0, 1)).rotation_difference(d.normalized())
        m = Matrix.Translation((a + b) / 2) @ q.to_matrix().to_4x4()
        bmesh.ops.create_cone(self.bm, cap_ends=True, segments=16, radius1=ra, radius2=rb,
                              depth=L, matrix=m)

    def chain(self, pts, radii, joints=True):
        for i in range(len(pts) - 1):
            self.tube(pts[i], pts[i + 1], radii[i], radii[i + 1])
        if joints:
            for p, r in zip(pts, radii):
                self.ellipsoid(p, (r, r, r))

    def mirror_y(self, fn, *a):
        pass

    def to_object(self, name):
        me = bpy.data.meshes.new(name)
        self.bm.to_mesh(me)
        self.bm.free()
        ob = bpy.data.objects.new(name, me)
        link(ob)
        return ob


def lerpv(a, b, t):
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))


FORE_R = [0.12, 0.10, 0.062, 0.054, 0.052, 0.064]
HIND_R = [0.15, 0.12, 0.066, 0.054, 0.052, 0.064]
# neutral standing legs, used for the rigged / animated horse
# (shoulder|hip, elbow|stifle, knee|hock, fetlock, coronet, toe)
LEGS_STAND = {
    "LF": [(0.60, 0.15, 1.10), (0.52, 0.16, 0.90), (0.56, 0.15, 0.51), (0.56, 0.15, 0.20),
           (0.59, 0.15, 0.08), (0.63, 0.15, 0.015)],
    "RF": [(0.60, -0.15, 1.10), (0.52, -0.16, 0.90), (0.56, -0.15, 0.51), (0.56, -0.15, 0.20),
           (0.59, -0.15, 0.08), (0.63, -0.15, 0.015)],
    "LH": [(-0.55, 0.19, 1.00), (-0.45, 0.20, 0.92), (-0.70, 0.17, 0.56), (-0.66, 0.16, 0.21),
           (-0.63, 0.16, 0.08), (-0.59, 0.16, 0.015)],
    "RH": [(-0.55, -0.19, 1.00), (-0.45, -0.20, 0.92), (-0.70, -0.17, 0.56), (-0.66, -0.16, 0.21),
           (-0.63, -0.16, 0.08), (-0.59, -0.16, 0.015)],
}


def build_horse_mesh(name="HorseBody", stand=False):
    S = Sculpt()
    E = S.ellipsoid
    # trunk
    E((0.00, 0, 1.13), (0.62, 0.29, 0.33))
    E((0.05, 0, 0.98), (0.50, 0.25, 0.20))                       # belly
    E((0.50, 0, 1.13), (0.30, 0.25, 0.35), (0, math.radians(-15), 0))   # chest
    for sy in (1, -1):
        E((0.50, 0.12 * sy, 1.20), (0.14, 0.14, 0.30), (0, math.radians(28), 0))  # shoulder
        E((-0.62, 0.13 * sy, 1.07), (0.27, 0.15, 0.31), (0, math.radians(-10), 0))  # thigh
    E((0.36, 0, 1.38), (0.26, 0.12, 0.14), (0, math.radians(8), 0))     # withers
    E((0.00, 0, 1.34), (0.50, 0.20, 0.12))                       # back
    E((-0.55, 0, 1.22), (0.36, 0.28, 0.32))                      # hindquarters
    E((-0.55, 0, 1.38), (0.32, 0.21, 0.13), (0, math.radians(6), 0))     # croup
    E((-0.82, 0, 1.34), (0.08, 0.06, 0.08))                      # tail head
    # neck: crest / throat lines, head lowered
    crest = [(0.36, 1.50), (0.62, 1.55), (0.88, 1.53), (1.08, 1.47), (1.24, 1.39)]
    throat = [(0.78, 1.00), (0.92, 1.08), (1.04, 1.14), (1.13, 1.20), (1.19, 1.24)]
    width = [0.24, 0.21, 0.17, 0.14, 0.12]
    for i in range(len(crest) - 1):
        for t in (0.0, 0.5):
            cx = crest[i][0] + (crest[i + 1][0] - crest[i][0]) * t
            cz = crest[i][1] + (crest[i + 1][1] - crest[i][1]) * t
            tx = throat[i][0] + (throat[i + 1][0] - throat[i][0]) * t
            tz = throat[i][1] + (throat[i + 1][1] - throat[i][1]) * t
            wv = width[i] + (width[i + 1] - width[i]) * t
            c = ((cx + tx) / 2, 0, (cz + tz) / 2)
            dvec = Vector((cx - tx, 0, cz - tz))
            depth = dvec.length / 2
            ang = math.atan2(dvec.x, dvec.z)
            E(c, (0.13, wv / 2, depth * 1.02), (0, ang, 0))
    # head: poll -> muzzle, nearly vertical
    poll = Vector((1.27, 0, 1.36))
    muzzle = Vector((1.40, 0, 0.84))
    ax = muzzle - poll
    hd = ax.normalized()
    hang = math.atan2(hd.x, hd.z)
    E(lerpv(poll, muzzle, 0.22), (0.12, 0.115, 0.20), (0, hang, 0))      # forehead/skull
    E((1.18, 0, 1.16), (0.15, 0.12, 0.15))                               # jowl
    S.tube(lerpv(poll, muzzle, 0.30), lerpv(poll, muzzle, 0.88), 0.11, 0.075)
    E(lerpv(poll, muzzle, 0.55), (0.09, 0.10, 0.18), (0, hang, 0))
    E(lerpv(poll, muzzle, 0.92), (0.09, 0.085, 0.10), (0, hang, 0))    # muzzle
    for sy in (1, -1):
        S.tube((1.27, 0.05 * sy, 1.40), (1.36, 0.08 * sy, 1.53), 0.032, 0.006)   # ears
        E((1.31, 0.075 * sy, 1.18), (0.03, 0.02, 0.025))                 # eye bulge
        E((1.42, 0.045 * sy, 0.88), (0.02, 0.012, 0.02))                # nostril
    # legs  (shoulder, elbow, knee, fetlock, coronet, toe)
    legs = [
        # near fore: reaching forward
        ([(0.60, 0.15, 1.10), (0.52, 0.16, 0.90), (0.72, 0.15, 0.51), (0.88, 0.15, 0.20),
          (0.93, 0.15, 0.08), (0.98, 0.15, 0.015)], [0.12, 0.10, 0.062, 0.054, 0.052, 0.064]),
        # far fore: weight bearing
        ([(0.58, -0.15, 1.10), (0.50, -0.16, 0.90), (0.50, -0.15, 0.51), (0.48, -0.15, 0.20),
          (0.52, -0.15, 0.08), (0.56, -0.15, 0.015)], [0.12, 0.10, 0.062, 0.054, 0.052, 0.064]),
        # near hind: stepping under
        ([(-0.52, 0.19, 1.00), (-0.42, 0.20, 0.92), (-0.62, 0.17, 0.55), (-0.47, 0.16, 0.21),
          (-0.42, 0.16, 0.08), (-0.37, 0.16, 0.015)], [0.15, 0.12, 0.066, 0.054, 0.052, 0.064]),
        # far hind: pushing off
        ([(-0.58, -0.19, 1.00), (-0.50, -0.20, 0.92), (-0.84, -0.17, 0.57), (-0.95, -0.16, 0.23),
          (-0.99, -0.16, 0.10), (-1.02, -0.16, 0.02)], [0.15, 0.12, 0.066, 0.054, 0.052, 0.064]),
    ]
    if stand:
        legs = [(LEGS_STAND[k], FORE_R if k.endswith("F") else HIND_R) for k in LEGS_STAND]
    for pts, rad in legs:
        S.chain(pts, rad)
        # forearm / gaskin muscle
        S.tube(pts[1], lerpv(pts[1], pts[2], 0.7), rad[1] * 1.05, rad[2] * 1.1)
    ob = S.to_object(name)

    rm = ob.modifiers.new("Remesh", "REMESH")
    rm.mode = "VOXEL"
    rm.voxel_size = 0.011
    sm = ob.modifiers.new("Smooth", "CORRECTIVE_SMOOTH")
    sm.factor = 0.8
    sm.iterations = 14
    sm.use_only_smooth = True
    sm.smooth_type = "LENGTH_WEIGHTED"
    bpy.context.view_layer.objects.active = ob
    for m in list(ob.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)
    for p in ob.data.polygons:
        p.use_smooth = True
    return ob


def horse_material():
    m, nt, out = mat_nodes("HorseCoat")
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    b.inputs["Roughness"].default_value = 0.55
    b.inputs["Sheen Weight"].default_value = 1.0
    b.inputs["Sheen Roughness"].default_value = 0.3
    b.inputs["Sheen Tint"].default_value = (1.0, 0.85, 0.65, 1)
    b.inputs["Subsurface Weight"].default_value = 0.08
    b.inputs["Subsurface Radius"].default_value = (0.02, 0.012, 0.008)
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["Object"], sep.inputs[0])
    ramp = nt.nodes.new("ShaderNodeValToRGB")   # hoof -> grey socks -> white coat
    cr = ramp.color_ramp
    cr.elements[0].position = 0.07
    cr.elements[0].color = (0.03, 0.028, 0.025, 1)
    cr.elements[1].position = 0.10
    cr.elements[1].color = (0.38, 0.36, 0.33, 1)
    e = cr.elements.new(0.45)
    e.color = (0.74, 0.70, 0.63, 1)
    nt.links.new(sep.outputs["Z"], ramp.inputs[0])
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 6
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs[0].default_value = 0.15
    nt.links.new(ramp.outputs[0], mix.inputs[6])
    nt.links.new(noise.outputs[1], mix.inputs[7])
    nt.links.new(mix.outputs[2], b.inputs["Base Color"])
    nt.links.new(b.outputs[0], out.inputs[0])
    return m


def build_caparison(horse):
    """Dark cloth draped over the back, hanging down the flanks."""
    xs = np.linspace(-0.93, 0.42, 56)
    nseg_top, nseg_side = 18, 22
    verts, uvs = [], []
    for x in xs:
        t = (x + 0.93) / 1.35
        ztop = 1.47 + 0.05 * math.sin(t * math.pi) - 0.03 * (1 - t)
        if x < -0.80:
            ztop -= (x + 0.80) * -1.6
        hw = 0.335 + 0.02 * math.sin(t * math.pi)
        hem = 0.50 + 0.28 * t
        ring = []
        # side y+ (hang), top arc, side y-
        for k in range(nseg_side, 0, -1):
            s = k / nseg_side
            z = (ztop - 0.17) - s * (ztop - 0.17 - hem)
            fold = 0.018 * math.sin(x * 23 + 3 * s) * s + 0.06 * s * s
            ring.append((x, hw + fold, z))
        for k in range(nseg_top + 1):
            a = math.pi * k / nseg_top
            ring.append((x, hw * math.cos(a), (ztop - 0.17) + 0.17 * math.sin(a)))
        for k in range(1, nseg_side + 1):
            s = k / nseg_side
            z = (ztop - 0.17) - s * (ztop - 0.17 - hem)
            fold = 0.018 * math.sin(x * 23 + 1.7 + 3 * s) * s + 0.06 * s * s
            ring.append((x, -(hw + fold), z))
        verts += ring
    nr = len(verts) // len(xs)
    faces = []
    for j in range(len(xs) - 1):
        for i in range(nr - 1):
            a = j * nr + i
            faces.append((a, a + 1, a + 1 + nr, a + nr))
    ob = mesh_obj("Caparison", verts, faces)
    uv = ob.data.uv_layers.new(name="UVMap")
    for p in ob.data.polygons:
        p.use_smooth = True
        for li in p.loop_indices:
            vi = ob.data.loops[li].vertex_index
            j, i = divmod(vi, nr)
            uv.data[li].uv = (j / (len(xs) - 1), i / (nr - 1))
    so = ob.modifiers.new("Solidify", "SOLIDIFY")
    so.thickness = 0.012
    ob.modifiers.new("Sub", "SUBSURF").levels = 1

    m, nt, out = mat_nodes("Caparison")
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    b.inputs["Roughness"].default_value = 0.8
    b.inputs["Sheen Weight"].default_value = 0.8
    b.inputs["Sheen Tint"].default_value = (1, 0.7, 0.4, 1)
    uvn = nt.nodes.new("ShaderNodeUVMap")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(uvn.outputs[0], sep.inputs[0])
    # border band near both hems with a light checker motif
    band = nt.nodes.new("ShaderNodeMath")
    band.operation = "PINGPONG"
    band.inputs[1].default_value = 0.5
    nt.links.new(sep.outputs["Y"], band.inputs[0])
    lt = nt.nodes.new("ShaderNodeMath")
    lt.operation = "LESS_THAN"
    lt.inputs[1].default_value = 0.075
    nt.links.new(band.outputs[0], lt.inputs[0])
    gt = nt.nodes.new("ShaderNodeMath")
    gt.operation = "GREATER_THAN"
    gt.inputs[1].default_value = 0.045
    nt.links.new(band.outputs[0], gt.inputs[0])
    mband = nt.nodes.new("ShaderNodeMath")
    mband.operation = "MULTIPLY"
    nt.links.new(lt.outputs[0], mband.inputs[0])
    nt.links.new(gt.outputs[0], mband.inputs[1])
    chk = nt.nodes.new("ShaderNodeTexChecker")
    chk.inputs["Scale"].default_value = 26
    chk.inputs["Color1"].default_value = (0.55, 0.47, 0.30, 1)
    chk.inputs["Color2"].default_value = (0.03, 0.03, 0.025, 1)
    nt.links.new(uvn.outputs[0], chk.inputs["Vector"])
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.inputs[6].default_value = (0.028, 0.03, 0.022, 1)
    nt.links.new(mband.outputs[0], mix.inputs[0])
    nt.links.new(chk.outputs[0], mix.inputs[7])
    nt.links.new(mix.outputs[2], b.inputs["Base Color"])
    nt.links.new(b.outputs[0], out.inputs[0])
    assign(ob, m)
    ob.parent = horse
    return ob


def hair_object(name, strands, radius_root, radius_tip, mat):
    """strands: array (n_curves, n_points, 3) in the parent's local space."""
    n, k, _ = strands.shape
    cv = bpy.data.hair_curves.new(name)
    cv.add_curves([k] * n)
    cv.position_data.foreach_set("vector", strands.astype(np.float32).ravel())
    rad = cv.attributes.get("radius") or cv.attributes.new("radius", "FLOAT", "POINT")
    t = np.tile(np.linspace(0, 1, k, dtype=np.float32), n)
    rad.data.foreach_set("value", radius_root + (radius_tip - radius_root) * t)
    cv.materials.append(mat)
    ob = bpy.data.objects.new(name, cv)
    link(ob)
    return ob


def hair_material(name, melanin=0.12, rough=0.35):
    m, nt, out = mat_nodes(name)
    h = nt.nodes.new("ShaderNodeBsdfHairPrincipled")
    h.parametrization = "MELANIN"
    h.inputs["Melanin"].default_value = melanin
    h.inputs["Melanin Redness"].default_value = 0.6
    h.inputs["Roughness"].default_value = rough
    h.inputs["Radial Roughness"].default_value = 0.4
    nt.links.new(h.outputs[0], out.inputs[0])
    return m


def build_tail_mane(horse, mat):
    rng = np.random.default_rng(21)
    # tail
    n, k = 2600, 18
    root = np.array((-0.86, 0.0, 1.36))
    t = np.linspace(0, 1, k)[None, :, None]
    a0 = rng.uniform(-1, 1, (n, 1, 1))
    ang = np.radians(205 + 32 * t + 7 * a0)          # direction in XZ plane
    seglen = 0.88 * rng.uniform(0.75, 1.05, (n, 1, 1)) / (k - 1)
    d = np.concatenate([np.cos(ang), np.zeros_like(ang), np.sin(ang)], axis=2) * seglen
    d[:, 0, :] = 0
    p = np.cumsum(d, axis=1)
    spread = rng.normal(0, 1, (n, 1, 3)) * np.array((0.045, 0.04, 0.035))
    p += spread * (t ** 1.3) * 1.3
    p[..., 0] += -0.10 * t[..., 0] ** 2 * rng.uniform(0.4, 1.2, (n, 1))    # wind / motion
    wav = np.sin(t[..., 0] * 9 + rng.uniform(0, 6.28, (n, 1))) * 0.012 * t[..., 0]
    p[..., 1] += wav
    p += root + rng.normal(0, 1, (n, 1, 3)) * np.array((0.02, 0.03, 0.03))
    tail = hair_object("Tail", p, 0.0011, 0.0004, mat)
    tail.parent = horse

    # mane along the crest, falling to the near side
    n, k = 2600, 10
    crest = np.array([(0.36, 1.52), (0.62, 1.57), (0.88, 1.55), (1.08, 1.49), (1.22, 1.42)])
    s = rng.uniform(0, 1, n)
    cx = np.interp(s, np.linspace(0, 1, 5), crest[:, 0])
    cz = np.interp(s, np.linspace(0, 1, 5), crest[:, 1])
    L = rng.uniform(0.10, 0.22, n)[:, None]
    t = np.linspace(0, 1, k)[None, :]
    side = np.where(rng.random(n) < 0.8, 1.0, -1.0)[:, None]
    px = cx[:, None] + 0.03 * t * L * 4
    py = side * (0.02 + np.sin(t * 1.4) * L * 0.75)
    pz = cz[:, None] + 0.02 - L * t ** 1.4 * 0.8
    p = np.stack([px, py, pz], axis=2) + rng.normal(0, 0.006, (n, 1, 3))
    mane = hair_object("Mane", p, 0.0009, 0.0004, mat)
    mane.parent = horse
    return tail, mane


def build_horse(stand=False):
    horse = build_horse_mesh("Horse", stand=stand)
    assign(horse, horse_material())
    return horse


def horse_fill(horse):
    """Light-linked fill so the white horse reads pale against the sun, the way
    bright sky bounce lifts it in the reference, while the rider stays dark."""
    recv = bpy.data.collections.new("HorseFillReceivers")
    for ob in [horse] + [c for c in horse.children if c.name in ("Tail", "Mane")]:
        recv.objects.link(ob)
    ld = bpy.data.lights.new("HorseFill", "SUN")
    ld.energy = 0.7
    ld.color = (1.0, 0.70, 0.52)
    ld.angle = math.radians(30)
    ob = link(bpy.data.objects.new("HorseFill", ld))
    ob.rotation_euler = (math.radians(70), 0, math.radians(20))
    ob.visible_volume_scatter = False
    ob.light_linking.receiver_collection = recv
    return ob


# --------------------------------------------------------------------------
# rider
# --------------------------------------------------------------------------
def aim(arm, name, direction):
    pb = arm.pose.bones[name]
    bpy.context.view_layer.update()
    M = pb.matrix.copy()
    cur = (M.to_3x3() @ Vector((0, 1, 0))).normalized()
    q = cur.rotation_difference(Vector(direction).normalized())
    R = q.to_matrix() @ M.to_3x3()
    pb.matrix = Matrix.Translation(M.translation) @ R.to_4x4()
    bpy.context.view_layer.update()


def build_rider(fbx, horse):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.fbx(filepath=fbx)
    new = [o for o in bpy.data.objects if o not in before]
    arm = next(o for o in new if o.type == "ARMATURE")
    body = next(o for o in new if o.type == "MESH")
    arm.name, body.name = "RiderRig", "Rider"
    for p in body.data.polygons:
        p.use_smooth = True

    # armature space: rider faces -Y, left = +X, up = +Z
    P = "mixamorig:"
    for b, d in [("Spine", (0, -0.12, 1)), ("Spine1", (0, -0.35, 1)), ("Spine2", (0, -0.45, 1)),
                 ("Neck", (0, -0.85, 1)), ("Head", (0, -1.4, 1))]:
        aim(arm, P + b, d)
    for sx, side in ((1, "Left"), (-1, "Right")):
        aim(arm, P + side + "UpLeg", (0.66 * sx, -0.55, -0.50))
        aim(arm, P + side + "Leg", (0.16 * sx, 0.12, -0.98))
        aim(arm, P + side + "Foot", (0.15 * sx, -1.0, -0.25))
        aim(arm, P + side + "Arm", (0.20 * sx, -0.42, -0.88))
        aim(arm, P + side + "ForeArm", (-0.28 * sx, -0.92, -0.25))
        aim(arm, P + side + "Hand", (-0.15 * sx, -0.90, -0.40))

    s = 1.75 / 1.142
    arm.scale = (s, s, s)
    arm.rotation_euler = (0, 0, math.radians(-90 + 180))   # face world -X (horse is rotated too)
    arm.parent = horse
    bpy.context.view_layer.update()
    # sit: hips 0.13 m above the cloth on the back, slightly behind the withers
    hips = arm.pose.bones[P + "Hips"]
    hip_local = (arm.matrix_local @ hips.head)
    target = Vector((-0.02, 0.0, 1.66))
    arm.location += target - hip_local
    bpy.context.view_layer.update()
    return arm, body


def bone_point(arm, name, tail=False):
    pb = arm.pose.bones[name]
    return arm.matrix_world @ (pb.tail if tail else pb.head)


# --------------------------------------------------------------------------
# props: arrows, banner, reins
# --------------------------------------------------------------------------
def arrow_mesh():
    S = Sculpt()
    L = 0.78
    S.tube((0, 0, 0), (0, 0, L), 0.0045, 0.0045)
    bm = S.bm
    # three leaf-shaped vanes
    for k in range(3):
        a = k * 2 * math.pi / 3 + 0.3
        dirv = Vector((math.cos(a), math.sin(a), 0))
        vs = []
        for i in range(9):
            t = i / 8
            z = L - 0.02 - 0.15 * t
            wdt = 0.042 * math.sin(math.pi * min(1, t * 1.15)) ** 0.7
            vs.append(bm.verts.new(dirv * 0.004 + Vector((0, 0, z))))
            vs.append(bm.verts.new(dirv * (0.004 + wdt) + Vector((0, 0, z + 0.02 * t))))
        for i in range(8):
            bm.faces.new((vs[2 * i], vs[2 * i + 1], vs[2 * i + 3], vs[2 * i + 2]))
    me = bpy.data.meshes.new("Arrow")
    bm.to_mesh(me)
    bm.free()
    return me


def build_arrows(arm, horse):
    me = arrow_mesh()
    me.materials.append(principled("ArrowWood", (0.06, 0.04, 0.025), 0.7))
    P = "mixamorig:"
    back = bone_point(arm, P + "Spine2")
    upper = bone_point(arm, P + "Neck")
    hip = bone_point(arm, P + "Hips")
    hinv = horse.matrix_world.inverted()
    # (anchor in horse-local, direction in horse-local: -X = backward)
    anchors = []
    for a, d in [
        (hinv @ back + Vector((-0.10, 0.03, 0.05)), (-0.35, 0.10, 1.0)),
        (hinv @ back + Vector((-0.11, -0.04, 0.00)), (-0.75, -0.05, 1.0)),
        (hinv @ back + Vector((-0.12, 0.06, -0.10)), (-1.0, 0.25, 0.75)),
        (hinv @ upper + Vector((-0.08, 0.02, -0.02)), (-0.15, 0.08, 1.0)),
        (hinv @ upper + Vector((-0.09, -0.05, -0.08)), (-0.55, -0.2, 1.0)),
        (hinv @ hip + Vector((-0.14, 0.05, 0.12)), (-1.0, 0.1, 0.45)),
        (hinv @ hip + Vector((-0.14, -0.06, 0.05)), (-1.0, -0.2, 0.25)),
        (hinv @ back + Vector((0.08, 0.06, 0.05)), (0.85, 0.15, 1.0)),       # forward one
        (Vector((-0.45, 0.10, 1.46)), (-0.55, 0.25, 1.0)),                  # croup
        (Vector((-0.60, 0.05, 1.47)), (-0.85, 0.15, 1.0)),
        (Vector((-0.72, -0.08, 1.42)), (-1.0, -0.15, 0.7)),
        (Vector((-0.82, 0.18, 1.30)), (-1.0, 0.45, 0.35)),
        (Vector((-0.30, 0.34, 1.05)), (-0.6, 1.0, 0.35)),                   # flank
        (Vector((-0.62, 0.30, 0.95)), (-0.9, 0.8, 0.25)),
        (Vector((0.30, 0.30, 1.25)), (-0.2, 1.0, 0.8)),                     # shoulder
        (Vector((0.85, 0.08, 1.40)), (0.15, 0.6, 1.0)),                     # neck
    ]:
        anchors.append((Vector(a), Vector(d).normalized()))
    obs = []
    for i, (a, d) in enumerate(anchors):
        ob = bpy.data.objects.new(f"Arrow.{i:02d}", me)
        link(ob)
        ob.parent = horse
        q = Vector((0, 0, 1)).rotation_difference(d)
        ob.rotation_mode = "QUATERNION"
        ob.rotation_quaternion = q @ Quaternion((0, 0, 1), i * 1.3)
        ob.location = a - d * 0.16          # head buried
        obs.append(ob)
    return obs


def build_banner(arm, horse):
    hinv = horse.matrix_world.inverted()
    base = hinv @ bone_point(arm, "mixamorig:Spine1") + Vector((-0.16, -0.05, -0.15))
    top = Vector((base.x - 0.42, base.y - 0.02, 2.88))
    S = Sculpt()
    S.tube(base, top, 0.014, 0.012)
    # finial: a leaf blade on top
    d = (top - base).normalized()
    S.ellipsoid(top + d * 0.10, (0.025, 0.008, 0.10),
                Euler((0, math.atan2(d.x, d.z), 0)))
    S.ellipsoid(top, (0.03, 0.03, 0.03))
    pole = S.to_object("BannerPole")
    assign(pole, principled("Pole", (0.04, 0.035, 0.03), 0.5))
    pole.parent = horse
    for p in pole.data.polygons:
        p.use_smooth = True

    # flag: hangs from the top of the pole, streaming backward
    nu, nv = 40, 16
    Lf, Hf = 0.85, 0.46
    verts = []
    for j in range(nv + 1):
        v = j / nv
        for i in range(nu + 1):
            u = i / nu
            p0 = top - d * (0.06 + v * Hf)
            x = p0.x - u * Lf * 0.95
            y = p0.y + 0.09 * math.sin(u * 7.0 - 0.6 + v * 0.8) * u
            z = p0.z - u * u * 0.22 - 0.05 * math.sin(u * 4.5) * u
            # swallow-tail cut and droop at the trailing edge
            verts.append((x, y, z))
    faces = []
    for j in range(nv):
        for i in range(nu):
            u = (i + 0.5) / nu
            v = (j + 0.5) / nv
            if u > 0.82 and abs(v - 0.5) < (u - 0.82) * 1.7:
                continue
            a = j * (nu + 1) + i
            faces.append((a, a + 1, a + 2 + nu, a + 1 + nu))
    flag = mesh_obj("Banner", verts, faces)
    flag.parent = horse
    for p in flag.data.polygons:
        p.use_smooth = True
    flag.modifiers.new("Solidify", "SOLIDIFY").thickness = 0.004
    m, nt, out = mat_nodes("Banner")
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    b.inputs["Base Color"].default_value = (0.012, 0.02, 0.014, 1)
    b.inputs["Roughness"].default_value = 0.7
    b.inputs["Sheen Weight"].default_value = 0.5
    trl = nt.nodes.new("ShaderNodeBsdfTranslucent")
    trl.inputs[0].default_value = (0.35, 0.12, 0.03, 1)
    mx = nt.nodes.new("ShaderNodeMixShader")
    mx.inputs[0].default_value = 0.12
    nt.links.new(b.outputs[0], mx.inputs[1])
    nt.links.new(trl.outputs[0], mx.inputs[2])
    nt.links.new(mx.outputs[0], out.inputs[0])
    assign(flag, m)
    return pole, flag


def build_reins(arm, horse):
    hinv = horse.matrix_world.inverted()
    mat = principled("Leather", (0.03, 0.02, 0.012), 0.6)
    obs = []
    for side, sy in (("Left", 1), ("Right", -1)):
        hand = hinv @ bone_point(arm, f"mixamorig:{side}Hand", tail=True)
        bit = Vector((1.36, 0.055 * sy, 0.95))
        cd = bpy.data.curves.new(f"Rein{side}", "CURVE")
        cd.dimensions = "3D"
        cd.bevel_depth = 0.006
        sp = cd.splines.new("BEZIER")
        sp.bezier_points.add(1)
        mid_sag = Vector((0, 0, -0.18))
        for bp, co in zip(sp.bezier_points, (hand, bit)):
            bp.co = co
            bp.handle_left_type = bp.handle_right_type = "FREE"
        d = bit - hand
        sp.bezier_points[0].handle_right = hand + d * 0.35 + mid_sag
        sp.bezier_points[0].handle_left = hand - d * 0.1
        sp.bezier_points[1].handle_left = bit - d * 0.35 + mid_sag
        sp.bezier_points[1].handle_right = bit + d * 0.1
        ob = link(bpy.data.objects.new(f"Rein{side}", cd))
        ob.data.materials.append(mat)
        ob.parent = horse
        obs.append(ob)
    # simple bridle straps
    S = Sculpt()
    poll = Vector((1.27, 0, 1.36))
    muzzle = Vector((1.40, 0, 0.84))
    for t in (0.18, 0.78):
        c = Vector(lerpv(poll, muzzle, t))
        for sy in (1, -1):
            S.tube(c + Vector((-0.06, 0.085 * sy, 0.03)), c + Vector((0.07, 0.085 * sy, -0.02)),
                   0.008, 0.008)
    S.tube(poll + Vector((0.0, 0.09, 0.0)), Vector((1.37, 0.07, 0.92)), 0.008, 0.008)
    br = S.to_object("Bridle")
    assign(br, mat)
    br.parent = horse
    return obs


# --------------------------------------------------------------------------
# distant army
# --------------------------------------------------------------------------
def build_army(horse_mesh):
    coll = new_coll("Army")
    S = Sculpt()
    S.tube((0, 0, 0), (0, 0, 1.35), 0.26, 0.17)
    S.ellipsoid((0, 0, 1.58), (0.13, 0.13, 0.15))
    S.ellipsoid((0, 0, 1.38), (0.25, 0.16, 0.09))
    S.tube((0.2, 0, 1.3), (0.28, 0.12, 0.75), 0.05, 0.04)
    S.tube((-0.2, 0, 1.3), (-0.28, 0.12, 0.75), 0.05, 0.04)
    fig = S.to_object("SoldierProto")
    me = fig.data
    bpy.data.objects.remove(fig)
    S = Sculpt()
    S.tube((0, 0, 0), (0, 0, 3.2), 0.035, 0.03)
    S.ellipsoid((0, 0, 3.3), (0.04, 0.04, 0.12))
    spear = S.to_object("SpearProto")
    spme = spear.data
    bpy.data.objects.remove(spear)
    mat = principled("Silhouette", (0.02, 0.016, 0.012), 0.9)
    me.materials.append(mat)
    spme.materials.append(mat)

    rng = random.Random(5)

    def place(x, y, z_extra=0.0):
        ob = bpy.data.objects.new("Soldier", me)
        coll.objects.link(ob)
        s = rng.uniform(0.9, 1.1)
        ob.scale = (s, s, s)
        ob.rotation_euler = (0, 0, rng.uniform(0, 6.28))
        ob.location = (x, y, float(ground_height(x, y)) + z_extra)
        if rng.random() < 0.22:
            sp = bpy.data.objects.new("Spear", spme)
            coll.objects.link(sp)
            sp.location = (x + 0.25, y, float(ground_height(x, y)) + 0.3)
            sp.rotation_euler = (rng.uniform(-0.12, 0.12), rng.uniform(-0.18, 0.18), 0)
            sp.scale = (1, 1, rng.uniform(0.85, 1.25))

    for _ in range(330):
        y = rng.uniform(150, 330)
        half = y * math.tan(math.radians(8.6))
        x = rng.uniform(-half * 1.05, -half * 0.30)
        place(x, y)
    for _ in range(45):
        y = rng.uniform(140, 300)
        half = y * math.tan(math.radians(8.6))
        x = rng.uniform(-half * 0.30, -half * 0.05)
        place(x, y)
    # a few tall standards
    for x, y in ((-13.5, 120.0), (-40.0, 230.0), (-28.0, 260.0)):
        sp = bpy.data.objects.new("Standard", spme)
        coll.objects.link(sp)
        sp.location = (x, y, float(ground_height(x, y)))
        sp.scale = (1.6, 1.6, 1.7)
    # mounted figures
    for x, y, rz in ((-12.5, 150.0, 0.3), (-32.0, 210.0, 2.6), (-22.0, 190.0, 0.0)):
        h = bpy.data.objects.new("ArmyHorse", horse_mesh)
        coll.objects.link(h)
        h.location = (x, y, float(ground_height(x, y)))
        h.rotation_euler = (0, 0, rz)
        r = bpy.data.objects.new("ArmyRider", me)
        coll.objects.link(r)
        r.location = (x, y, float(ground_height(x, y)) + 1.25)
        r.scale = (0.8, 0.8, 0.75)
        sp = bpy.data.objects.new("Spear", spme)
        coll.objects.link(sp)
        sp.location = (x, y, float(ground_height(x, y)) + 1.4)
        sp.rotation_euler = (0.25, 0.4, 0)
    return coll


# --------------------------------------------------------------------------
# atmosphere
# --------------------------------------------------------------------------
def volume_box(name, lo, hi, density, color=(1.0, 0.9, 0.8), anis=0.7, noise=None,
               zfall=None):
    lo, hi = Vector(lo), Vector(hi)
    c = (lo + hi) / 2
    s = (hi - lo) / 2
    verts = [(c.x + sx * s.x, c.y + sy * s.y, c.z + sz * s.z)
             for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)]
    faces = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    ob = mesh_obj(name, verts, faces)
    m, nt, out = mat_nodes(name)
    vs = nt.nodes.new("ShaderNodeVolumeScatter")
    vs.inputs["Color"].default_value = (*color, 1)
    vs.inputs["Anisotropy"].default_value = anis
    va = nt.nodes.new("ShaderNodeVolumeAbsorption")
    va.inputs["Color"].default_value = (0.75, 0.55, 0.4, 1)
    add = nt.nodes.new("ShaderNodeAddShader")
    nt.links.new(vs.outputs[0], add.inputs[0])
    nt.links.new(va.outputs[0], add.inputs[1])
    nt.links.new(add.outputs[0], out.inputs["Volume"])
    dens_socket = [vs.inputs["Density"], va.inputs["Density"]]
    if noise is None and zfall is None:
        vs.inputs["Density"].default_value = density
        va.inputs["Density"].default_value = density * 0.25
    else:
        tc = nt.nodes.new("ShaderNodeTexCoord")
        val = nt.nodes.new("ShaderNodeValue")
        val.outputs[0].default_value = density
        cur = val.outputs[0]
        if noise:
            nz = nt.nodes.new("ShaderNodeTexNoise")
            nz.inputs["Scale"].default_value = noise
            nz.inputs["Detail"].default_value = 4
            nz.inputs["Roughness"].default_value = 0.6
            nt.links.new(tc.outputs["Object"], nz.inputs["Vector"])
            cr = nt.nodes.new("ShaderNodeMapRange")
            cr.inputs["From Min"].default_value = 0.35
            cr.inputs["From Max"].default_value = 0.75
            nt.links.new(nz.outputs[0], cr.inputs[0])
            mul = nt.nodes.new("ShaderNodeMath")
            mul.operation = "MULTIPLY"
            nt.links.new(cur, mul.inputs[0])
            nt.links.new(cr.outputs[0], mul.inputs[1])
            cur = mul.outputs[0]
        if zfall:
            sep = nt.nodes.new("ShaderNodeSeparateXYZ")
            nt.links.new(tc.outputs["Object"], sep.inputs[0])
            ex = nt.nodes.new("ShaderNodeMapRange")
            ex.inputs["From Min"].default_value = zfall[0]
            ex.inputs["From Max"].default_value = zfall[1]
            ex.inputs["To Min"].default_value = 1.0
            ex.inputs["To Max"].default_value = 0.0
            nt.links.new(sep.outputs["Z"], ex.inputs[0])
            mul = nt.nodes.new("ShaderNodeMath")
            mul.operation = "MULTIPLY"
            nt.links.new(cur, mul.inputs[0])
            nt.links.new(ex.outputs[0], mul.inputs[1])
            cur = mul.outputs[0]
        nt.links.new(cur, vs.inputs["Density"])
        m4 = nt.nodes.new("ShaderNodeMath")
        m4.operation = "MULTIPLY"
        m4.inputs[1].default_value = 0.25
        nt.links.new(cur, m4.inputs[0])
        nt.links.new(m4.outputs[0], va.inputs["Density"])
    assign(ob, m)
    return ob


def build_atmosphere():
    # Volumes must not overlap: a heterogeneous volume sharing a ray segment
    # with the homogeneous haze makes Cycles 4.x march both, which leaves hard
    # horizontal bands in the sky.  Dust sits in front, haze starts behind it.
    y0 = HORSE_Y + 12.5
    volume_box("HazeLow", (-160, y0, -2), (160, 520, 2.5), 0.0030)
    volume_box("HazeMid", (-160, 150, 2.5), (160, 520, 10), 0.0006)
    # dust kicked up around the horse and drifting to the right
    volume_box("Dust", (-12, HORSE_Y - 8, -0.5), (18, HORSE_Y + 12, 2.6), 0.07,
               color=(1.0, 0.85, 0.65), anis=0.6, noise=0.35, zfall=(-0.5, 2.6))


# --------------------------------------------------------------------------
# compositor
# --------------------------------------------------------------------------
def build_compositor(sc):
    sc.use_nodes = True
    nt = sc.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    rl = nt.nodes.new("CompositorNodeRLayers")
    glare = nt.nodes.new("CompositorNodeGlare")
    glare.glare_type = "FOG_GLOW"
    glare.quality = "HIGH"
    glare.size = 9
    try:
        glare.inputs["Threshold"].default_value = 2.5
        glare.inputs["Strength"].default_value = 0.6
    except (KeyError, TypeError):
        glare.threshold = 2.5
        glare.mix = -0.4
    nt.links.new(rl.outputs["Image"], glare.inputs["Image"])
    cb = nt.nodes.new("CompositorNodeColorBalance")
    cb.correction_method = "LIFT_GAMMA_GAIN"
    cb.lift = (1.0, 0.97, 1.02)
    cb.gamma = (1.03, 0.98, 0.97)
    cb.gain = (1.06, 0.98, 0.92)
    hs = nt.nodes.new("CompositorNodeHueSat")
    try:
        hs.inputs["Saturation"].default_value = 1.3
    except KeyError:
        hs.color_saturation = 1.3
    nt.links.new(glare.outputs["Image"], hs.inputs["Image"])
    nt.links.new(hs.outputs["Image"], cb.inputs["Image"])
    lens = nt.nodes.new("CompositorNodeLensdist")
    try:
        lens.inputs["Dispersion"].default_value = 0.012
    except KeyError:
        pass
    nt.links.new(cb.outputs["Image"], lens.inputs["Image"])
    # vignette
    ell = nt.nodes.new("CompositorNodeEllipseMask")
    ell.mask_width = 1.05
    ell.mask_height = 1.25
    blur = nt.nodes.new("CompositorNodeBlur")
    blur.size_x = blur.size_y = 300
    blur.filter_type = "GAUSS"
    nt.links.new(ell.outputs["Mask"], blur.inputs["Image"])
    mr = nt.nodes.new("CompositorNodeMapRange")
    mr.inputs["To Min"].default_value = 0.6
    mr.inputs["To Max"].default_value = 1.0
    nt.links.new(blur.outputs["Image"], mr.inputs["Value"])
    mul = nt.nodes.new("CompositorNodeMixRGB")
    mul.blend_type = "MULTIPLY"
    nt.links.new(lens.outputs["Image"], mul.inputs[1])
    nt.links.new(mr.outputs[0], mul.inputs[2])
    comp = nt.nodes.new("CompositorNodeComposite")
    nt.links.new(mul.outputs[0], comp.inputs["Image"])
    view = nt.nodes.new("CompositorNodeViewer")
    nt.links.new(mul.outputs[0], view.inputs["Image"])


# --------------------------------------------------------------------------
def main():
    args = parse_args()
    cfg = dict(PRESETS[args.preset])
    if args.res:
        w, h = args.res.lower().split("x")
        cfg["res"] = (int(w), int(h))
    if args.samples:
        cfg["samples"] = args.samples
    if args.grass is not None:
        cfg["grass"] = args.grass

    sc = setup_scene(args, cfg)
    cache = os.path.join(HERE, "cache")
    os.makedirs(cache, exist_ok=True)

    cam = build_camera(sc)
    build_sky(cam, cache)
    build_lights(sc)
    build_terrain()
    build_grass(cfg["grass"])

    horse = build_horse()
    horse.location = (0.0, HORSE_Y, float(ground_height(0.0, HORSE_Y)))
    horse.rotation_euler = (0, 0, math.pi)
    bpy.context.view_layer.update()
    build_caparison(horse)
    hair = hair_material("HorseHair", melanin=0.08, rough=0.3)
    build_tail_mane(horse, hair)
    arm, body = build_rider(args.fbx, horse)
    build_arrows(arm, horse)
    build_banner(arm, horse)
    build_reins(arm, horse)
    build_army(horse.data)
    horse_fill(horse)
    if args.debug_close:
        cam.location = (0.6, HORSE_Y - 5.0, 1.9)
        cam.rotation_euler = (math.radians(86), 0, math.radians(4))
        cam.data.lens = 50
        cam.data.dof.use_dof = False
        bpy.data.lights["Sun"].energy = 3
        bpy.data.worlds["World"].node_tree.nodes["Background"].inputs[1].default_value = 3
        for o in list(bpy.data.objects):
            if o.name in ("SkyCard",):
                bpy.data.objects.remove(o)
    elif not args.no_haze:
        build_atmosphere()
    build_compositor(sc)
    bpy.context.view_layer.update()

    if args.save:
        bpy.ops.file.pack_all()          # sky EXR + rider textures travel inside the .blend
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args.save), compress=True)
        print("saved", args.save)
    if args.render:
        sc.render.filepath = os.path.abspath(args.render)
        bpy.ops.render.render(write_still=True)
        print("rendered", args.render)


if __name__ == "__main__":
    main()
