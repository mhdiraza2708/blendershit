"""
Crystal Vandal: the concept sheet in ref/concept.png, built in Blender, rigged and animated.

The model is made 1:1 from the concept, not re-imagined:
  * the silhouette, the cut between body / magazine / floating shards, and the facet
    layout come from the side view (traced by trace_concept.py into ref/trace.json)
  * the thickness at every point along the gun comes from the top view
  * the left flank is painted with the side view's own pixels, the right flank with the
    opposite view (mirrored and registered); the glowing areas of the painting emit light

Rig bones: root > gun > mag, flash, fx_ring > fx1..fx3. Five actions for game export:
    Vandal_Equip, Vandal_Idle, Vandal_Shoot, Vandal_Reload, Vandal_Inspect
plus a first-person showcase that plays them back to back (NLA) with procedural sound.

    blender -b -P vandal_skin.py -- --save vandal_skin.blend
    blender -b -P vandal_skin.py -- --render-anim renders/vandal_showcase.mp4
    blender -b -P vandal_skin.py -- --sheet renders/sheet
    blender -b -P vandal_skin.py -- --export-glb vandal_skin.glb

Blender 4.2+ (tested with 4.5 LTS). In the GUI: Scripting > open this file > Run Script.
"""

import argparse
import json
import math
import os
import random
import shutil
import subprocess
import sys
import wave

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

HERE = os.path.dirname(os.path.abspath(bpy.path.abspath(__file__))) if "__file__" in globals() else os.getcwd()
REF = os.path.join(HERE, "ref")
FPS = 30
SR = 48000


def log(*a):
    print("[vandal]", *a, flush=True)


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser(prog="vandal_skin.py")
    p.add_argument("--engine", choices=["eevee", "cycles"], default="eevee")
    p.add_argument("--samples", type=int, default=None)
    p.add_argument("--res", default="1920x1080")
    p.add_argument("--save", help="save the generated .blend here")
    p.add_argument("--render-anim", help="render the showcase; .mp4 path (frames go next to it)")
    p.add_argument("--frames", help="only render this frame range, e.g. 1-120")
    p.add_argument("--encode-only", action="store_true", help="skip rendering, just encode existing frames")
    p.add_argument("--still", nargs=2, metavar=("FRAME", "PATH"), help="render one showcase frame")
    p.add_argument("--sheet", help="render the turnaround views into this folder")
    p.add_argument("--export-glb", help="export mesh + rig + the five actions as glTF binary")
    p.add_argument("--threads", type=int, default=0)
    return p.parse_known_args(argv)[0]


# ----------------------------------------------------------------------------
#  Trace data -> world space.  X = forward (muzzle), Y = left, Z = up, metres.
# ----------------------------------------------------------------------------

TRACE = None


def load_trace():
    global TRACE
    with open(os.path.join(REF, "trace.json")) as f:
        TRACE = json.load(f)
    return TRACE


def px2w(px, py, y=0.0):
    s = TRACE["m_per_px"]
    ox, oy = TRACE["landmarks"]["origin"]
    return Vector(((ox - px) * s, y, (oy - py) * s))


def part(name):
    return next(p for p in TRACE["parts"] if p["name"] == name)


def pivots():
    L = TRACE["landmarks"]
    piv = {
        "root": Vector((0, 0, 0)),
        "gun": px2w(*L["grip"]),
        "mag": px2w(*L["mag_top"]),
        "flash": px2w(*L["muzzle"]) + Vector((0.004, 0, 0)),
        "fx_ring": px2w(450, 70),
    }
    for p in TRACE["parts"]:
        if p["bone"].startswith("fx"):
            piv[p["bone"]] = px2w(*p["centroid"])
    return piv


PARENTS = {"gun": "root", "mag": "gun", "flash": "gun", "fx_ring": "gun"}


# ----------------------------------------------------------------------------
#  Geometry
# ----------------------------------------------------------------------------

def build_traced_mesh(name, mats, coll):
    """Both flanks of every traced part plus the rim that joins them."""
    W, H = TRACE["size"]
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    dl = bm.verts.layers.deform.verify()
    uvl = bm.loops.layers.uv.verify()
    groups = []
    mat_order = ["side", "opp"]
    for p in TRACE["parts"]:
        bone = p["bone"]
        if bone not in groups:
            groups.append(bone)
        gi = groups.index(bone)
        V, T = p["verts"], p["tris"]
        DL = p.get("depth_l", p.get("depth"))
        DR = p.get("depth_r", DL)             # right flank: raised plates follow the opposite view
        L = [bm.verts.new(px2w(x, y, d)) for (x, y), d in zip(V, DL)]
        R = [bm.verts.new(px2w(x, y, -d)) for (x, y), d in zip(V, DR)]
        for v in L + R:
            v[dl][gi] = 1.0
        uv = [((x + 0.5) / W, 1.0 - (y + 0.5) / H) for x, y in V]

        def face(idx, side, mat):
            try:
                f = bm.faces.new([side[i] for i in idx])
            except ValueError:
                return None
            f.material_index = mat_order.index(mat)
            f.smooth = False
            for loop, i in zip(f.loops, idx):
                loop[uvl].uv = uv[i]
            return f

        edge_count = {}
        for a, b, c in T:
            face((a, b, c), L, "side")
            face((a, c, b), R, "opp")
            for e in ((a, b), (b, c), (c, a)):
                k = (min(e), max(e))
                edge_count[k] = edge_count.get(k, 0) + 1
        for (a, b), n in edge_count.items():
            if n == 1:
                try:
                    f = bm.faces.new([L[a], L[b], R[b], R[a]])
                except ValueError:
                    continue
                f.material_index = 0
                f.smooth = False
                for loop, i in zip(f.loops, (a, b, b, a)):
                    loop[uvl].uv = uv[i]
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    for g in groups:
        ob.vertex_groups.new(name=g)
    for m in mat_order:
        me.materials.append(mats[m])
    return ob


def loft(V, F, sections):
    idx = []
    for s in sections:
        idx.append(list(range(len(V), len(V) + len(s))))
        V.extend(s)
    for a, b in zip(idx, idx[1:]):
        if len(a) == 1:
            F += [(a[0], b[j], b[(j + 1) % len(b)]) for j in range(len(b))]
        elif len(b) == 1:
            F += [(a[j], a[(j + 1) % len(a)], b[0]) for j in range(len(a))]


def crystal(V, F, base, direction, length, radius, sides=4, mid=0.3, rng=random):
    d = Vector(direction).normalized()
    u = d.cross(Vector((0, 0, 1)))
    if u.length < 0.2:
        u = d.cross(Vector((1, 0, 0)))
    u.normalize()
    v = d.cross(u).normalized()
    base = Vector(base)
    c = base + d * length * mid
    ring = [c + (u * math.cos(2 * math.pi * i / sides) + v * math.sin(2 * math.pi * i / sides))
            * radius * rng.uniform(0.8, 1.2) for i in range(sides)]
    loft(V, F, [[base], ring, [base + d * length]])


def build_flash(name, mat, coll, piv):
    """Crystalline muzzle-flash burst (purple, like the concept's VFX column)."""
    rng = random.Random(5)
    V, F = [], []
    fp = piv["flash"]
    crystal(V, F, fp - Vector((0.01, 0, 0)), (1, 0, 0), 0.13, 0.020, sides=6, mid=0.25, rng=rng)
    for i in range(6):
        a = 2 * math.pi * i / 6 + 0.3
        crystal(V, F, fp, (0.65, math.cos(a), math.sin(a)), 0.065, 0.007, rng=rng)
        crystal(V, F, fp, (0.12, math.cos(a + 0.5), math.sin(a + 0.5)), 0.040, 0.005, rng=rng)
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in V], [], F)
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    vg = ob.vertex_groups.new(name="flash")
    vg.add(list(range(len(V))), 1.0, "REPLACE")
    ob.visible_shadow = False
    return ob


# ----------------------------------------------------------------------------
#  Materials: the concept's own pixels
# ----------------------------------------------------------------------------

def glow_value_node(nt, rig):
    v = nt.nodes.new("ShaderNodeValue")
    v.outputs[0].default_value = 1.0
    fc = v.outputs[0].driver_add("default_value")
    drv = fc.driver
    drv.type = "SCRIPTED"
    var = drv.variables.new()
    var.name = "g"
    var.type = "SINGLE_PROP"
    var.targets[0].id_type = "OBJECT"
    var.targets[0].id = rig
    var.targets[0].data_path = '["glow"]'
    drv.expression = "g"
    return v


def load_image(fname, colorspace):
    path = os.path.join(REF, fname)
    img = bpy.data.images.load(path, check_existing=True)
    img.colorspace_settings.name = colorspace
    return img


def painted_material(name, albedo, emit, rig, self_lit=0.55, glow_boost=6.0):
    """Base colour = the painting. Emission (exported) = the painting's glowing parts x glow.
    A faint extra self-light (Blender only, glTF ignores it) keeps the painted values readable."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    N, L = nt.nodes, nt.links
    p = N["Principled BSDF"]
    p.inputs["Metallic"].default_value = 0.25
    tc = N.new("ShaderNodeTexCoord")
    ia = N.new("ShaderNodeTexImage")
    ia.image = load_image(albedo, "sRGB")
    ie = N.new("ShaderNodeTexImage")
    ie.image = load_image(emit, "sRGB")
    for n in (ia, ie):
        n.extension = "EXTEND"
        L.new(tc.outputs["UV"], n.inputs["Vector"])
    L.new(ia.outputs["Color"], p.inputs["Base Color"])
    # roughness: bright silver panels a bit glossier than the dark obsidian
    rmap = N.new("ShaderNodeMapRange")
    rmap.inputs["To Min"].default_value = 0.45
    rmap.inputs["To Max"].default_value = 0.24
    L.new(ia.outputs["Color"], rmap.inputs["Value"])
    L.new(rmap.outputs["Result"], p.inputs["Roughness"])
    gv = glow_value_node(nt, rig)
    mul = N.new("ShaderNodeMath")
    mul.operation = "MULTIPLY"
    L.new(gv.outputs[0], mul.inputs[0])
    mul.inputs[1].default_value = glow_boost
    L.new(ie.outputs["Color"], p.inputs["Emission Color"])
    L.new(mul.outputs[0], p.inputs["Emission Strength"])
    em = N.new("ShaderNodeEmission")
    L.new(ia.outputs["Color"], em.inputs["Color"])
    em.inputs["Strength"].default_value = self_lit
    add = N.new("ShaderNodeAddShader")
    L.new(p.outputs[0], add.inputs[0])
    L.new(em.outputs[0], add.inputs[1])
    L.new(add.outputs[0], N["Material Output"].inputs["Surface"])
    m.diffuse_color = (0.08, 0.07, 0.12, 1)
    return m


def make_flash(name, strength):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    N, L = m.node_tree.nodes, m.node_tree.links
    N.remove(N["Principled BSDF"])
    em = N.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (0.62, 0.48, 1.0, 1)
    em.inputs["Strength"].default_value = strength
    L.new(em.outputs[0], N["Material Output"].inputs["Surface"])
    return m


def build_materials(rig):
    return {
        "side": painted_material("Vandal_LeftFlank", "side_albedo.png", "side_emit.png", rig),
        "opp": painted_material("Vandal_RightFlank", "opp_albedo.png", "opp_emit.png", rig),
        "flash": make_flash("Vandal_Flash", 30.0),
    }


# ----------------------------------------------------------------------------
#  Rig
# ----------------------------------------------------------------------------

def build_rig(coll, piv):
    arm = bpy.data.armatures.new("Vandal_Rig")
    rig = bpy.data.objects.new("Vandal_Rig", arm)
    coll.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    eb = {}
    for name, h in piv.items():
        b = arm.edit_bones.new(name)
        b.head = h
        b.tail = h + Vector((0, 0.03 if name != "root" else 0.08, 0))   # along +Y, roll 0 -> world axes
        b.roll = 0.0
        eb[name] = b
    for name in piv:
        par = PARENTS.get(name, "fx_ring" if name.startswith("fx") and name != "fx_ring" else None)
        if par:
            eb[name].parent = eb[par]
    bpy.ops.object.mode_set(mode="OBJECT")
    arm.display_type = "STICK"
    for pb in rig.pose.bones:
        pb.rotation_mode = "XYZ"
    rig["glow"] = 1.0
    try:
        rig.id_properties_ui("glow").update(min=0.0, max=6.0, description="Crystal emission multiplier")
    except AttributeError:
        pass
    rig.show_in_front = True
    return rig


def skin(ob, rig):
    ob.parent = rig
    ob.modifiers.new("Armature", "ARMATURE").object = rig


def add_bob_drivers(rig):
    """Floating crystals drift and turn slowly (Blender-only; not exported)."""
    for i, pb in enumerate(b for b in rig.pose.bones if b.name.startswith("fx") and b.name != "fx_ring"):
        for axis, amp, spd in ((2, 0.0035, 0.11), (1, 0.0015, 0.07)):
            fc = pb.driver_add("location", axis)
            fc.driver.type = "SCRIPTED"
            fc.driver.expression = f"{amp}*sin(frame*{spd}+{1.7 * i + axis:.2f})"
        fc = pb.driver_add("rotation_euler", 0)
        fc.driver.type = "SCRIPTED"
        fc.driver.expression = f"0.25*sin(frame*0.05+{i})"


# ----------------------------------------------------------------------------
#  Animation
# ----------------------------------------------------------------------------

def _fcurves(rig):
    ad = rig.animation_data
    act = ad.action
    if hasattr(act, "layers") and getattr(ad, "action_slot", None) is not None:
        try:
            from bpy_extras import anim_utils
            cb = anim_utils.action_get_channelbag_for_slot(act, ad.action_slot)
            if cb is not None:
                return cb.fcurves
        except (ImportError, AttributeError):
            pass
    return act.fcurves


REST = {"location": (0, 0, 0), "rotation_euler": (0, 0, 0), "scale": (1, 1, 1)}
CHANNELS = {"gun": ("location", "rotation_euler"), "mag": ("location", "rotation_euler"),
            "flash": ("scale", "rotation_euler"), "fx_ring": ("rotation_euler", "scale")}


class Clip:
    def __init__(self, rig, name, length):
        self.rig, self.name, self.length = rig, name, length
        self.act = bpy.data.actions.new(name)
        self.act.use_fake_user = True
        rig.animation_data_create()
        rig.animation_data.action = self.act
        self.sfx = []
        self.rest(1)
        self.rest(length)

    def _interp(self, path, frame, interp, easing):
        for fc in _fcurves(self.rig):
            if fc.data_path == path:
                for kp in fc.keyframe_points:
                    if abs(kp.co.x - frame) < 1e-3:
                        kp.interpolation = interp
                        if easing:
                            kp.easing = easing

    def key(self, bone, frame, loc=None, rot=None, scale=None, interp="BEZIER", easing=None):
        pb = self.rig.pose.bones[bone]
        for prop, val in (("location", loc), ("rotation_euler", rot), ("scale", scale)):
            if val is None:
                continue
            if isinstance(val, (int, float)):
                val = (val, val, val)
            if prop == "rotation_euler":
                val = tuple(math.radians(a) for a in val)
            setattr(pb, prop, val)
            pb.keyframe_insert(prop, frame=frame, group=bone)
            self._interp(f'pose.bones["{bone}"].{prop}', frame, interp, easing)

    def glow(self, frame, v, interp="BEZIER"):
        self.rig["glow"] = v
        self.rig.keyframe_insert('["glow"]', frame=frame)
        self._interp('["glow"]', frame, interp, None)

    def rest(self, frame):
        for bone, props in CHANNELS.items():
            for prop in props:
                val = (0, 0, 0) if (bone == "flash" and prop == "scale") else REST[prop]
                pb = self.rig.pose.bones[bone]
                setattr(pb, prop, val)
                pb.keyframe_insert(prop, frame=frame, group=bone)
        self.glow(frame, 1.0)
        self.key("flash", frame, scale=0.0, interp="CONSTANT")

    def event(self, frame, kind):
        self.sfx.append((frame, kind))


def cam_frame():
    cam = Vector(VIEW_CAM["loc"])
    fwd = (Vector(VIEW_CAM["look"]) - cam).normalized()
    right = fwd.cross(Vector((0, 0, 1))).normalized()
    return cam, fwd, right, right.cross(fwd)


def cam_vec(dx, dy, dz):
    _, fwd, right, up = cam_frame()
    return tuple(right * dx + fwd * dy + up * dz)


def make_equip(rig):
    """Draw: the rifle swings up from below-right, the crystals ignite and the shards fly out."""
    c = Clip(rig, "Vandal_Equip", 40)
    c.key("gun", 1, loc=cam_vec(0.10, -0.08, -0.32), rot=(-35, 25, -20), interp="CUBIC", easing="EASE_OUT")
    c.key("gun", 14, loc=cam_vec(0.01, 0.0, 0.015), rot=(8, -6, 3))
    c.key("gun", 20, loc=cam_vec(0.0, 0.0, -0.004), rot=(-3, 2, -1))
    c.key("gun", 27, loc=(0, 0, 0), rot=(0, 0, 0))
    c.key("fx_ring", 1, rot=(0, 0, 0), scale=0.05)
    c.key("fx_ring", 13, rot=(0, 0, 0), scale=0.05, interp="CUBIC", easing="EASE_OUT")
    c.key("fx_ring", 22, rot=(200, 0, 0), scale=1.25)
    c.key("fx_ring", 34, rot=(360, 0, 0), scale=1.0)
    c.key("fx_ring", 40, rot=(360, 0, 0), scale=1.0)
    for f, v in ((1, 0.0), (12, 0.15), (16, 3.2), (30, 1.0)):
        c.glow(f, v)
    for f, k in ((1, "whoosh"), (14, "settle"), (16, "shimmer")):
        c.event(f, k)
    return c


def make_idle(rig):
    c = Clip(rig, "Vandal_Idle", 31)
    c.key("gun", 16, loc=(0, 0, -0.0025), rot=(0.4, 0.5, 0.15))
    return c


def make_shoot(rig):
    """12-round burst at ~10 rounds/s: kick, muzzle climb, crystal flash, glow pulse."""
    rng = random.Random(4)
    c = Clip(rig, "Vandal_Shoot", 56)
    shots = [5 + 3 * k for k in range(12)]
    for k, f in enumerate(shots):
        climb = min(1.0 + 0.55 * k, 5.6)
        yaw = rng.uniform(-0.7, 0.7) + (0.35 * math.sin(k * 0.9) if k > 4 else 0)
        c.key("gun", f, loc=(-0.017, 0.0, 0.0045), rot=(rng.uniform(-1.4, 1.4), -climb - 2.3, yaw))
        c.key("gun", f + 2, loc=(-0.0045, 0.0, 0.0012), rot=(0, -climb - 0.6, yaw * 0.6))
        s = rng.uniform(0.8, 1.2)
        c.key("flash", f, scale=(s * rng.uniform(0.9, 1.25), s, s), rot=(rng.uniform(0, 60), 0, 0),
              interp="CONSTANT")
        c.key("flash", f + 1, scale=(s * 0.5, s * 0.6, s * 0.6), interp="CONSTANT")
        c.key("flash", f + 2, scale=0.0, interp="CONSTANT")
        c.glow(f, 2.2)
        c.glow(f + 2, 1.35)
        c.event(f, "shot")
    last = shots[-1]
    c.event(last + 4, "trigger_reset")
    c.key("gun", last + 7, loc=(0.002, 0, -0.001), rot=(0, 0.8, 0))
    c.key("gun", 56, loc=(0, 0, 0), rot=(0, 0, 0))
    c.glow(last + 10, 1.0)
    return c


def make_reload(rig):
    """Cant the rifle, drop the mag, seat a fresh one, then a crystal 'charge' jolt."""
    c = Clip(rig, "Vandal_Reload", 92)
    # offsets in camera terms: (screen right, towards the scene, screen up)
    g = [(12, (-0.050, 0.040, -0.010), (24, 3, 8)),
         (17, (-0.050, 0.040, -0.008), (26, 3, 8)),
         (31, (-0.052, 0.045, -0.005), (27, 2, 9)),
         (44, (-0.050, 0.045, -0.008), (26, 3, 8)),
         (47, (-0.050, 0.045, -0.020), (22, 5, 8)),     # mag seated: the gun dips
         (51, (-0.050, 0.045, -0.010), (25, 3, 8)),
         (58, (-0.020, 0.020, -0.010), (12, 0, 4)),
         (62, (-0.020, 0.000, -0.016), (10, 1, 3)),     # wind-up
         (64, (-0.010, 0.030, 0.006), (6, -6, 2)),      # crystal charge jolt
         (71, (0.000, 0.010, 0.000), (3, -2, 1)),
         (86, (0, 0, 0), (0, 0, 0))]
    for f, off, rot in g:
        c.key("gun", f, loc=cam_vec(*off), rot=rot)
    roll = math.radians(26)
    down = Vector((0.0, -math.sin(roll), -math.cos(roll)))      # world-down seen from the canted gun
    c.key("mag", 15, loc=(0, 0, 0), rot=(0, 0, 0), interp="LINEAR")
    c.key("mag", 17, loc=(0, 0, -0.012), rot=(0, 0, 0), interp="QUAD", easing="EASE_IN")
    c.key("mag", 31, loc=tuple(down * 0.40 + Vector((-0.04, 0, 0))), rot=(-12, 38, 0), interp="CONSTANT")
    c.key("mag", 32, loc=(-0.02, -0.08, -0.27), rot=(6, -18, -10), interp="CUBIC", easing="EASE_OUT")
    c.key("mag", 44, loc=(0, 0, -0.010), rot=(0, 0, 0), interp="LINEAR")
    c.key("mag", 47, loc=(0, 0, 0.002), rot=(0, 0, 0))
    c.key("mag", 50, loc=(0, 0, 0), rot=(0, 0, 0))
    c.key("fx_ring", 62, rot=(0, 0, 0), scale=1.0)
    c.key("fx_ring", 68, rot=(45, 0, 0), scale=1.35)
    c.key("fx_ring", 86, rot=(0, 0, 0), scale=1.0)
    for f, v in ((16, 0.55), (44, 0.6), (47, 1.5), (55, 1.0), (62, 0.7), (64, 3.0), (78, 1.0)):
        c.glow(f, v)
    for f, k in ((4, "whoosh_s"), (15, "mag_release"), (18, "whoosh_s"), (34, "whoosh_s"),
                 (46, "mag_insert"), (58, "bolt_pull"), (64, "bolt_release"), (64, "shimmer"),
                 (74, "whoosh_s")):
        c.event(f, k)
    return c


def make_inspect(rig):
    """Present the left flank, barrel-roll to the right flank, crystals flare, roll home."""
    c = Clip(rig, "Vandal_Inspect", 150)
    # Each pose is given as a rotation plus where the gun's centre should sit: a point on
    # the view axis `dist` metres in front of the camera (with a small screen offset).
    cam, fwd, right, up = cam_frame()
    pivot = rig.pose.bones["gun"].bone.head_local
    centre = Vector(px2w(500, 95))

    def present(rot, dist, dx=0.0, dz=0.0):
        target = cam + fwd * dist + right * dx + up * dz
        R = Euler(tuple(math.radians(a) for a in rot), "XYZ").to_matrix()
        return tuple(target - (pivot + R @ (centre - pivot)))

    # positive roll tilts the left flank up towards the (higher) camera; +180 shows the right flank
    g = [(24, (18, -4, 40), 1.00, 0.0, -0.02),
         (52, (22, -2, 36), 0.98, 0.0, -0.01),
         (64, (26, -3, 36), 0.98, 0.0, -0.01),
         (86, (200, -2, 38), 1.00, 0.0, -0.01),
         (110, (194, -4, 34), 1.00, 0.0, -0.02)]
    for f, rot, dist, dx, dz in g:
        c.key("gun", f, loc=present(rot, dist, dx, dz), rot=rot)
    c.key("gun", 134, loc=(0, 0, 0), rot=(360, 0, 0))
    c.key("gun", 150, loc=(0, 0, 0), rot=(360, 0, 0))
    c.key("fx_ring", 62, rot=(0, 0, 0), scale=1.0)
    c.key("fx_ring", 86, rot=(120, 0, 0), scale=1.9)
    c.key("fx_ring", 110, rot=(250, 0, 0), scale=1.9)
    c.key("fx_ring", 132, rot=(360, 0, 0), scale=1.0)
    c.key("fx_ring", 150, rot=(360, 0, 0), scale=1.0)
    for f, v in ((64, 1.2), (86, 3.2), (110, 2.2), (134, 1.0)):
        c.glow(f, v)
    for f, k in ((4, "whoosh"), (62, "whoosh"), (80, "shimmer"), (112, "whoosh"), (133, "settle")):
        c.event(f, k)
    return c


def build_animation(rig):
    clips = {"equip": make_equip(rig), "idle": make_idle(rig), "shoot": make_shoot(rig),
             "reload": make_reload(rig), "inspect": make_inspect(rig)}
    ad = rig.animation_data
    ad.action = None
    for pb in rig.pose.bones:
        pb.location, pb.rotation_euler, pb.scale = (0, 0, 0), (0, 0, 0), (1, 1, 1)
    order = ["equip", "idle", "shoot", "idle", "reload", "idle", "inspect", "idle"]
    track = ad.nla_tracks.new()
    track.name = "Showcase"
    start, timeline, sfx = 1, [], []
    for i, key in enumerate(order):
        c = clips[key]
        strip = track.strips.new(f"{c.name}.{i}", start, c.act)
        if hasattr(strip, "action_slot") and strip.action_slot is None and len(c.act.slots):
            strip.action_slot = c.act.slots[0]
        strip.extrapolation = "HOLD" if i == 0 else "HOLD_FORWARD"
        timeline.append((key, start, start + c.length - 1))
        sfx += [(start + f - 1, k) for f, k in c.sfx]
        start += c.length
    end = start - 1
    for key, a, _ in timeline:
        if key != "idle":
            bpy.context.scene.timeline_markers.new(key.upper(), frame=a)
    return clips, timeline, sfx, end


# ----------------------------------------------------------------------------
#  Scene
# ----------------------------------------------------------------------------

def area(name, coll, loc, target, size, energy, color=(1, 1, 1), size_y=None):
    ld = bpy.data.lights.new(name, "AREA")
    ld.energy = energy
    ld.color = color
    if size_y:
        ld.shape = "RECTANGLE"
        ld.size, ld.size_y = size, size_y
    else:
        ld.size = size
    ob = bpy.data.objects.new(name, ld)
    coll.objects.link(ob)
    ob.location = loc
    ob.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    return ob


def build_world(scene):
    """Camera sees the concept sheet's charcoal; lighting sees a soft grey dome."""
    w = bpy.data.worlds.new("Vandal_World")
    scene.world = w
    w.use_nodes = True
    N, L = w.node_tree.nodes, w.node_tree.links
    bg = N["Background"]
    tc = N.new("ShaderNodeTexCoord")
    sep = N.new("ShaderNodeSeparateXYZ")
    L.new(tc.outputs["Generated"], sep.inputs[0])
    ramp = N.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.40
    ramp.color_ramp.elements[0].color = (0.02, 0.02, 0.025, 1)
    ramp.color_ramp.elements[1].position = 0.80
    ramp.color_ramp.elements[1].color = (0.035, 0.035, 0.045, 1)
    L.new(sep.outputs["Z"], ramp.inputs[0])
    backdrop = (0.0116, 0.0123, 0.0160, 1)      # sRGB (27, 28, 33): the sheet's backdrop
    lp = N.new("ShaderNodeLightPath")
    mix = N.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    L.new(lp.outputs["Is Camera Ray"], mix.inputs[0])
    L.new(ramp.outputs[0], mix.inputs[6])
    mix.inputs[7].default_value = backdrop
    L.new(mix.outputs[2], bg.inputs["Color"])


def build_lights(coll, rig, piv):
    tgt = (0.15, 0, -0.03)
    area("Key", coll, (0.15, 0.8, 0.8), tgt, 0.8, 2.5, (1.0, 0.97, 1.0))
    area("KeyR", coll, (0.15, -0.8, 0.75), tgt, 0.8, 1.5, (1.0, 0.97, 1.0))
    area("TopStrip", coll, (0.15, 0.0, 0.6), tgt, 1.4, 1.5, (0.92, 0.92, 1.0), size_y=0.2)
    area("Rim", coll, (1.0, -0.4, 0.25), tgt, 0.5, 4, (0.55, 0.38, 1.0))
    ld = bpy.data.lights.new("MuzzleLight", "POINT")
    ld.color = (0.62, 0.48, 1.0)
    ld.shadow_soft_size = 0.03
    ob = bpy.data.objects.new("MuzzleLight", ld)
    coll.objects.link(ob)
    ob.location = piv["flash"] + Vector((0.03, 0, 0))
    ob.parent = rig
    ob.parent_type = "BONE"
    ob.parent_bone = "gun"
    bpy.context.view_layer.update()
    pb = rig.pose.bones["gun"]
    ob.matrix_parent_inverse = (rig.matrix_world @ pb.matrix @ Matrix.Translation((0, pb.bone.length, 0))).inverted()
    drv = ld.driver_add("energy").driver
    drv.type = "SCRIPTED"
    v = drv.variables.new()
    v.name = "s"
    v.type = "TRANSFORMS"
    v.targets[0].id = rig
    v.targets[0].bone_target = "flash"
    v.targets[0].transform_type = "SCALE_Y"
    v.targets[0].transform_space = "LOCAL_SPACE"
    drv.expression = "s*45"


VIEW_CAM = dict(loc=(-0.12, 0.30, 0.12), look=(1.0, -0.22, -0.12), lens=28)


def build_camera(coll, scene):
    cd = bpy.data.cameras.new("ViewModelCam")
    cd.lens = VIEW_CAM["lens"]
    cd.clip_start = 0.01
    cam = bpy.data.objects.new("ViewModelCam", cd)
    coll.objects.link(cam)
    cam.location = VIEW_CAM["loc"]
    cam.rotation_euler = (Vector(VIEW_CAM["look"]) - Vector(VIEW_CAM["loc"])).to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam
    return cam


def set_engine(scene, args):
    w, h = (int(v) for v in args.res.lower().split("x"))
    r = scene.render
    r.resolution_x, r.resolution_y, r.resolution_percentage = w, h, 100
    r.fps = FPS
    # "Standard" keeps the painting's colours as painted (AgX would desaturate the purple)
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    if args.threads:
        r.threads_mode = "FIXED"
        r.threads = args.threads
    if args.engine == "cycles":
        r.engine = "CYCLES"
        scene.cycles.device = "CPU"
        scene.cycles.samples = args.samples or 48
        scene.cycles.use_denoising = True
    else:
        for eng in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
            try:
                r.engine = eng
                break
            except TypeError:
                continue
        ee = scene.eevee
        ee.taa_render_samples = args.samples or 32
        for attr, val in (("use_raytracing", True), ("use_shadows", True), ("use_gtao", True)):
            if hasattr(ee, attr):
                setattr(ee, attr, val)
        if hasattr(ee, "use_bloom"):
            ee.use_bloom = False


def build_compositor(scene):
    def try_in(node, name, value):
        try:
            node.inputs[name].default_value = value
            return True
        except (KeyError, TypeError, ValueError):
            return False

    if hasattr(scene, "compositing_node_group"):
        ng = bpy.data.node_groups.new("VandalFinish", "CompositorNodeTree")
        ng.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
        scene.compositing_node_group = ng
        N, Lk = ng.nodes, ng.links
        out = N.new("NodeGroupOutput").inputs[0]
    else:
        scene.use_nodes = True
        N, Lk = scene.node_tree.nodes, scene.node_tree.links
        N.clear()
        out = N.new("CompositorNodeComposite").inputs["Image"]
    rl = N.new("CompositorNodeRLayers")
    rl.scene = scene
    glare = N.new("CompositorNodeGlare")
    if not try_in(glare, "Type", "Bloom"):
        try:
            glare.glare_type = "BLOOM"
        except TypeError:
            glare.glare_type = "FOG_GLOW"
    if not try_in(glare, "Quality", "High"):
        glare.quality = "HIGH"
    if not try_in(glare, "Highlights Threshold", 0.9):
        glare.threshold = 0.9
    if not try_in(glare, "Strength", 0.5):
        glare.mix = -0.5
    if not try_in(glare, "Size", 0.7):
        glare.size = 8
    Lk.new(rl.outputs["Image"], glare.inputs["Image"])
    Lk.new(glare.outputs["Image"] if "Image" in glare.outputs else glare.outputs[0], out)


# ----------------------------------------------------------------------------
#  Sound (numpy)
# ----------------------------------------------------------------------------

def synth_audio(events, n_frames, path):
    import numpy as np
    rng = np.random.default_rng(3)
    n = int((n_frames / FPS + 1.5) * SR)
    L = np.zeros(n)
    R = np.zeros(n)

    def t_(dur):
        return np.arange(int(dur * SR)) / SR

    def lp(x, a):
        y = np.empty_like(x)
        acc = 0.0
        for i in range(len(x)):
            acc += a * (x[i] - acc)
            y[i] = acc
        return y

    def hp(x, a):
        return x - lp(x, a)

    def place(sig, start_s, pan=0.0, gain=1.0):
        i = int(start_s * SR)
        if i >= n:
            return
        j = min(n, i + len(sig))
        s = sig[: j - i] * gain
        L[i:j] += s * math.cos((pan + 1) * math.pi / 4)
        R[i:j] += s * math.sin((pan + 1) * math.pi / 4)

    noise = lambda dur: rng.standard_normal(int(dur * SR))

    def shot():
        t = t_(0.45)
        crack = hp(noise(0.45), 0.25) * np.exp(-t / 0.018)
        body = lp(noise(0.45), 0.08) * np.exp(-t / 0.07) * 2.2
        f = 55 + 70 * np.exp(-t / 0.03)
        thump = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.09) * 1.1
        ping = sum(np.sin(2 * np.pi * fr * t) * a for fr, a in ((2637, 0.10), (3951, 0.07), (5274, 0.04)))
        return crack * 0.9 + body + thump + ping * np.exp(-t / 0.12)

    def click(dur=0.02, bright=0.5, g=1.0):
        return hp(noise(dur), bright) * np.exp(-t_(dur) / (dur / 4)) * g

    def whoosh(dur=0.35, g=0.25):
        t = t_(dur)
        return lp(noise(dur), 0.06) * np.sin(np.pi * np.clip(t / dur, 0, 1)) ** 2 * g * 3

    def shimmer(dur=1.4, g=0.18):
        t = t_(dur)
        out = np.zeros_like(t)
        for fr in rng.uniform(1800, 6200, 9):
            out += np.sin(2 * np.pi * fr * t + rng.uniform(0, 6)) * np.exp(-t / rng.uniform(0.2, 0.7))
        return out * (1 - np.exp(-t / 0.01)) * g / 3

    shot_s = shot()
    for frame, kind in events:
        s = (frame - 1) / FPS
        if kind == "shot":
            place(shot_s * rng.uniform(0.9, 1.05), s, pan=0.15, gain=0.28)
        elif kind == "trigger_reset":
            place(click(0.015, 0.6, 0.25), s, 0.2)
        elif kind == "mag_release":
            place(click(0.02, 0.5, 0.6), s, 0.25)
            place(click(0.03, 0.3, 0.35), s + 0.03, 0.25)
        elif kind == "mag_insert":
            place(click(0.025, 0.35, 0.9), s, 0.2)
            place(click(0.02, 0.55, 0.7), s + 0.05, 0.2)
        elif kind == "bolt_pull":
            for i in range(5):
                place(click(0.012, 0.6, 0.3), s + i * 0.022, 0.3)
            place(whoosh(0.15, 0.12), s, 0.3)
        elif kind == "bolt_release":
            place(click(0.03, 0.3, 1.0), s, 0.3)
            place(click(0.02, 0.6, 0.6), s + 0.012, 0.3)
        elif kind == "shimmer":
            place(shimmer(), s, 0.0)
        elif kind == "whoosh":
            place(whoosh(0.5, 0.22), s, -0.1)
        elif kind == "whoosh_s":
            place(whoosh(0.3, 0.14), s, 0.1)
        elif kind == "settle":
            place(click(0.03, 0.35, 0.5), s, 0.2)
            place(shimmer(0.8, 0.08), s, 0.0)
    t = np.arange(n) / SR
    hum = (np.sin(2 * np.pi * 55 * t) * 0.02 + np.sin(2 * np.pi * 110.3 * t) * 0.012
           + np.sin(2 * np.pi * 164.7 * t) * 0.006) * (0.8 + 0.2 * np.sin(2 * np.pi * 0.3 * t))
    L += hum
    R += hum
    for d, g in ((0.011, 0.25), (0.017, 0.2), (0.029, 0.14), (0.043, 0.1)):
        k = int(d * SR)
        L[k:] += R[:-k] * g * 0.5
        R[k:] += L[:-k] * g * 0.5
    mx = max(np.abs(L).max(), np.abs(R).max(), 1e-9)
    L, R = np.tanh(L / mx * 1.4) * 0.85, np.tanh(R / mx * 1.4) * 0.85
    fade = int(0.5 * SR)
    L[-fade:] *= np.linspace(1, 0, fade)
    R[-fade:] *= np.linspace(1, 0, fade)
    data = (np.stack([L, R], axis=1) * 32767).astype("<i2")
    with wave.open(path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(data.tobytes())
    log("wrote", path)


# ----------------------------------------------------------------------------
#  Outputs
# ----------------------------------------------------------------------------

def render_anim(scene, args, timeline, sfx, end):
    out = os.path.abspath(args.render_anim)
    base = os.path.splitext(out)[0]
    fdir = base + "_frames"
    os.makedirs(fdir, exist_ok=True)
    a, b = 1, end
    if args.frames:
        a, b = (int(v) for v in args.frames.split("-"))
    if not args.encode_only:
        scene.render.image_settings.file_format = "PNG"
        scene.render.image_settings.color_mode = "RGB"
        scene.render.use_overwrite = False
        scene.render.use_placeholder = True
        scene.render.filepath = os.path.join(fdir, "")
        scene.frame_start, scene.frame_end = a, b
        log(f"rendering frames {a}-{b} -> {fdir}")
        bpy.ops.render.render(animation=True)
        if args.frames:
            return
    missing = [f for f in range(1, end + 1) if not os.path.exists(os.path.join(fdir, f"{f:04d}.png"))
               or os.path.getsize(os.path.join(fdir, f"{f:04d}.png")) == 0]
    if missing:
        log(f"{len(missing)} frames missing (first {missing[0]}), not encoding")
        return
    wav = base + ".wav"
    synth_audio(sfx, end, wav)
    ff = shutil.which("ffmpeg")
    if not ff:
        log("ffmpeg not found; frames and audio are ready to encode by hand")
        return
    enc = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-preset", "slow", "-c:a", "aac", "-b:a", "192k"]
    subprocess.run([ff, "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", os.path.join(fdir, "%04d.png"),
                    "-i", wav, *enc, "-shortest", out], check=True)
    log("wrote", out)
    for key, s, e in timeline:
        if key == "idle":
            continue
        s0, e0 = max(1, s - 8), min(end, e + 8)
        clip = f"{base}_{key}.mp4"
        subprocess.run([ff, "-y", "-loglevel", "error", "-framerate", str(FPS), "-start_number", str(s0),
                        "-i", os.path.join(fdir, "%04d.png"), "-ss", f"{(s0 - 1) / FPS:.4f}", "-i", wav,
                        "-frames:v", str(e0 - s0 + 1), *enc, "-shortest", clip], check=True)
        log("wrote", clip)


def look_matrix(loc, target, up):
    f = (Vector(target) - Vector(loc)).normalized()
    r = f.cross(Vector(up)).normalized()
    u = r.cross(f)
    m = Matrix((r, u, -f)).transposed().to_4x4()
    m.translation = loc
    return m


def render_sheet(scene, args, rig, coll, body):
    """Orthographic views in the concept sheet's framing, plus a 3/4 perspective."""
    out = os.path.abspath(args.sheet)
    os.makedirs(out, exist_ok=True)
    for t in rig.animation_data.nla_tracks:
        t.mute = True
    rig.animation_data.action = None
    for pb in rig.pose.bones:
        pb.location, pb.rotation_euler, pb.scale = (0, 0, 0), (0, 0, 0), (1, 1, 1)
    rig.pose.bones["flash"].scale = (0, 0, 0)
    scene.frame_set(1)
    bb = [body.matrix_world @ Vector(c) for c in body.bound_box]
    lo = Vector((min(v.x for v in bb), min(v.y for v in bb), min(v.z for v in bb)))
    hi = Vector((max(v.x for v in bb), max(v.y for v in bb), max(v.z for v in bb)))
    c = (lo + hi) / 2
    length = (hi.x - lo.x) * 1.04
    cd = bpy.data.cameras.new("SheetCam")
    cam = bpy.data.objects.new("SheetCam", cd)
    coll.objects.link(cam)
    scene.camera = cam
    W = scene.render.resolution_x
    views = {
        "side": ((c.x, 2, c.z), (0, 0, 1), length, (W, int(W * (hi.z - lo.z) * 1.1 / length))),
        "opposite": ((c.x, -2, c.z), (0, 0, 1), length, (W, int(W * (hi.z - lo.z) * 1.1 / length))),
        "top": ((c.x, c.y, 2), (1, 0, 0), length, (int(W * 0.25), W)),
        "front": ((2, c.y, c.z), (0, 0, 1), length * 0.35, (int(W * 0.35), int(W * 0.35))),
        "perspective": (None, None, None, (W, int(W * 0.56))),
    }
    for name, (loc, up, scale, res) in views.items():
        scene.render.resolution_x, scene.render.resolution_y = res
        if loc is None:
            cd.type = "PERSP"
            cd.lens = 50
            cam.matrix_world = look_matrix(c + Vector((-0.75, 0.95, 0.42)), c, (0, 0, 1))
        else:
            cd.type = "ORTHO"
            cd.ortho_scale = scale
            cam.matrix_world = look_matrix(Vector(loc), Vector((c.x, c.y, c.z)) if name != "top" else
                                           Vector((c.x, c.y, 0)), up)
        scene.render.filepath = os.path.join(out, f"{name}.png")
        bpy.ops.render.render(write_still=True)
        log("wrote", scene.render.filepath)


# ----------------------------------------------------------------------------
#  Main
# ----------------------------------------------------------------------------

def build(args):
    load_trace()
    piv = pivots()
    scene = bpy.context.scene
    scene.name = "Vandal"
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    for c in list(bpy.data.collections):
        bpy.data.collections.remove(c)
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.length_unit = "CENTIMETERS"
    coll = bpy.data.collections.new("Vandal")
    scene.collection.children.link(coll)
    lights = bpy.data.collections.new("Lights")
    scene.collection.children.link(lights)
    rig = build_rig(coll, piv)
    mats = build_materials(rig)
    body = build_traced_mesh("Vandal", mats, coll)
    flash = build_flash("Vandal_MuzzleFlash", mats["flash"], coll, piv)
    for ob in (body, flash):
        skin(ob, rig)
    add_bob_drivers(rig)
    clips, timeline, sfx, end = build_animation(rig)
    build_world(scene)
    build_lights(lights, rig, piv)
    build_camera(coll, scene)
    set_engine(scene, args)
    build_compositor(scene)
    scene.frame_start, scene.frame_end = 1, end
    scene.frame_set(1)
    log(f"built: {len(body.data.polygons)} faces, {end} frames ({end / FPS:.1f} s)")
    for key, a, b in timeline:
        log(f"  {key:8s} {a:4d}-{b:4d}")
    return scene, rig, coll, body, timeline, sfx, end


def setup_user_render(scene, sfx, end, out_dir):
    """Make the saved .blend render the finished video with F12-animation (Ctrl+F12):
    1080p EEVEE, H.264 + AAC into //renders/, soundtrack packed into the sequencer."""
    os.makedirs(os.path.join(out_dir, "renders"), exist_ok=True)
    wav = os.path.join(out_dir, "renders", "vandal_showcase_audio.wav")
    synth_audio(sfx, end, wav)
    se = scene.sequence_editor_create()
    strips = se.strips if hasattr(se, "strips") else se.sequences
    snd = strips.new_sound("Soundtrack", wav, 1, 1)
    snd.sound.pack()
    r = scene.render
    r.resolution_x, r.resolution_y, r.resolution_percentage = 1920, 1080, 100
    if r.engine.startswith("BLENDER_EEVEE"):
        scene.eevee.taa_render_samples = 64
    else:
        scene.cycles.samples = 128
    im = r.image_settings
    if hasattr(im, "media_type"):
        im.media_type = "VIDEO"
    im.file_format = "FFMPEG"
    ff = r.ffmpeg
    ff.format, ff.codec = "MPEG4", "H264"
    ff.constant_rate_factor = "HIGH"
    ff.ffmpeg_preset = "GOOD"
    ff.audio_codec, ff.audio_bitrate, ff.audio_channels, ff.audio_mixrate = "AAC", 192, "STEREO", SR
    r.filepath = "//renders/vandal_showcase.mp4"
    r.use_file_extension = False
    scene.frame_start, scene.frame_end = 1, end


def main():
    args = parse_args()
    scene, rig, coll, body, timeline, sfx, end = build(args)
    if args.save:
        p = os.path.abspath(args.save)
        setup_user_render(scene, sfx, end, os.path.dirname(p))
        bpy.ops.file.pack_all()          # textures and the soundtrack travel inside the .blend
        bpy.ops.wm.save_as_mainfile(filepath=p, compress=True)
        log("saved", p)
    if args.still:
        scene.frame_set(int(args.still[0]))
        scene.render.filepath = os.path.abspath(args.still[1])
        bpy.ops.render.render(write_still=True)
        log("wrote", scene.render.filepath)
    if args.sheet:
        render_sheet(scene, args, rig, coll, body)
    if args.render_anim:
        render_anim(scene, args, timeline, sfx, end)
    if args.export_glb:
        export_glb(coll, os.path.abspath(args.export_glb))


def export_glb(coll, path):
    """glTF gets Principled only: base colour + the glow-only emission texture. The Blender-only
    self-light (an Emission node added on top) would otherwise be exported as the emissive."""
    for m in bpy.data.materials:
        if not m.use_nodes:
            continue
        N, L = m.node_tree.nodes, m.node_tree.links
        p = N.get("Principled BSDF")
        if p is not None and any(n.type == "ADD_SHADER" for n in N):
            L.new(p.outputs[0], N["Material Output"].inputs["Surface"])
    bpy.ops.object.select_all(action="DESELECT")
    for ob in coll.objects:
        if ob.type in {"MESH", "ARMATURE"}:
            ob.select_set(True)
    bpy.ops.export_scene.gltf(filepath=path, use_selection=True, export_animations=True,
                              export_animation_mode="ACTIONS", export_force_sampling=True)
    log("wrote", path)


if __name__ == "__main__":
    main()
