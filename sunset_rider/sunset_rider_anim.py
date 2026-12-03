"""
Sunset rider, animated: the horse walks across the sun.

Builds the same shot as sunset_rider.py, then:
  * rigs the procedural horse (body, neck, head, tail, 3 bones per leg) and
    skins it with distance-based weights
  * keys a 4-beat walk: hooves planted in stance and lifted in swing, solved with
    analytic 2-bone IK per leg, plus body bob/roll, head nod and tail sway
  * parents rider, caparison, arrows, banner, reins and tail to the rig
  * adds wind: banner ripple, grass sway and tail/mane flutter (geometry nodes),
    plus drifting dust
  * dollies the camera along with the rider

Renders with EEVEE (default) or Cycles.

  blender -b -P sunset_rider_anim.py -- --video renders/sunset_rider_walk.mp4
  blender -b -P sunset_rider_anim.py -- --save sunset_rider_anim.blend
  blender -b -P sunset_rider_anim.py -- --frames 1 3 --res 640x331   # quick test
"""
import argparse
import math
import os
import subprocess
import sys

import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import sunset_rider as B  # noqa: E402

# gait
STRIDE_T = 1.3          # seconds per full stride (slow, weary walk)
SPEED = 0.72            # m/s
DUTY = 0.63             # fraction of the stride each hoof is on the ground
PHASE = {"LH": 0.0, "LF": 0.25, "RH": 0.5, "RF": 0.75}   # lateral-sequence walk
LIFT = {"F": 0.13, "H": 0.10}
CAM_FOLLOW = 0.82       # camera dolly speed as a fraction of the horse's


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--engine", default="eevee", choices=["eevee", "cycles"])
    p.add_argument("--seconds", type=float, default=6.0)
    p.add_argument("--fps", type=int, default=24)
    p.add_argument("--res", default="1920x992")
    p.add_argument("--samples", type=int, default=32)
    p.add_argument("--grass", type=float, default=600)
    p.add_argument("--no-grass-wind", action="store_true")
    p.add_argument("--clump", type=int, default=24, help="blades per grass instance")
    p.add_argument("--frames", type=int, nargs=2, default=None, help="render only this range")
    p.add_argument("--frames-dir", default=os.path.join(HERE, "cache", "frames"))
    p.add_argument("--video", default=None, help="encode the frames to this .mp4")
    p.add_argument("--vol-samples", type=int, default=64, help="EEVEE volume slices")
    p.add_argument("--fast-shadows", action="store_true",
                   help="only the key sun casts shadows, at half resolution (~2x faster)")
    p.add_argument("--save", default=None)
    p.add_argument("--fbx", default=B.FBX)
    p.add_argument("--debug-close", action="store_true", help="lit side view of the walk, Cycles")
    return p.parse_args(argv)


# --------------------------------------------------------------------------
# rig
# --------------------------------------------------------------------------
LEG_BONES = ("upper", "cannon", "pastern")


def rig_layout():
    """bone -> (head, tail, parent, weight polyline, envelope radius)"""
    L = {
        "Body": ((-0.35, 0, 1.18), (0.35, 0, 1.18), None,
                 [(-0.86, 0, 1.22), (-0.5, 0, 1.2), (0.0, 0, 1.15), (0.45, 0, 1.2), (0.62, 0, 1.15)], 0.27),
        "Neck": ((0.50, 0, 1.30), (1.15, 0, 1.38), "Body",
                 [(0.55, 0, 1.30), (0.82, 0, 1.33), (1.05, 0, 1.33), (1.18, 0, 1.30)], 0.12),
        "Head": ((1.27, 0, 1.36), (1.40, 0, 0.84), "Neck",
                 [(1.27, 0, 1.33), (1.40, 0, 0.84)], 0.07),
        "Tail": ((-0.84, 0, 1.36), (-0.98, 0, 1.12), "Body",
                 [(-0.84, 0, 1.36), (-0.92, 0, 1.26)], 0.04),
    }
    for k, p in B.LEGS_STAND.items():
        L[k + "_upper"] = (p[0], p[2], "Body", [p[0], p[1], p[2]], 0.055)
        L[k + "_cannon"] = (p[2], p[3], k + "_upper", [p[2], p[3]], 0.035)
        L[k + "_pastern"] = (p[3], p[5], k + "_cannon", [p[3], p[4], p[5]], 0.035)
    return L


def seg_dist(P, a, b):
    a, b = np.asarray(a, float), np.asarray(b, float)
    ab = b - a
    t = np.clip(((P - a) @ ab) / max(ab @ ab, 1e-12), 0, 1)
    return np.linalg.norm(P - (a + t[:, None] * ab), axis=1)


def build_horse_rig(horse):
    layout = rig_layout()
    ad = bpy.data.armatures.new("HorseRig")
    rig = B.link(bpy.data.objects.new("HorseRig", ad))
    rig.matrix_world = horse.matrix_world.copy()
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    for name, (h, t, par, _, _) in layout.items():
        eb = ad.edit_bones.new(name)
        eb.head, eb.tail = h, t
        eb.use_connect = False
        if par:
            eb.parent = ad.edit_bones[par]
    bpy.ops.object.mode_set(mode="OBJECT")
    for pb in rig.pose.bones:
        pb.rotation_mode = "QUATERNION"

    # skin: inverse-distance weights to each bone's polyline, minus its radius
    me = horse.data
    P = np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get("co", P)
    P = P.reshape(-1, 3).astype(float)
    names = list(layout)
    W = np.zeros((len(P), len(names)))
    for j, n in enumerate(names):
        poly, rad = layout[n][3], layout[n][4]
        d = np.min([seg_dist(P, poly[i], poly[i + 1]) for i in range(len(poly) - 1)], axis=0)
        W[:, j] = 1.0 / (np.maximum(d - rad, 0) + 0.015) ** 4
    # keep the 3 strongest influences
    idx = np.argsort(-W, axis=1)[:, 3:]
    np.put_along_axis(W, idx, 0.0, axis=1)
    W /= W.sum(axis=1, keepdims=True)
    for j, n in enumerate(names):
        vg = horse.vertex_groups.new(name=n)
        q = np.round(W[:, j] * 50) / 50
        for val in np.unique(q):
            if val <= 0:
                continue
            vg.add(np.nonzero(q == val)[0].tolist(), float(val), "REPLACE")

    # re-parent everything that hung off the horse object to the right bone
    bone_for = {"Caparison": "Body", "Tail": "Tail", "Mane": "Neck", "Bridle": "Head",
                "Arrow.15": "Neck"}
    for ob in list(horse.children):
        mw = ob.matrix_world.copy()
        ob.parent = rig
        ob.parent_type = "BONE"
        ob.parent_bone = bone_for.get(ob.name, "Body")
        bpy.context.view_layer.update()
        ob.matrix_world = mw
    horse.parent = rig
    horse.matrix_parent_inverse = Matrix.Identity(4)
    horse.location = (0, 0, 0)
    horse.rotation_euler = (0, 0, 0)
    mod = horse.modifiers.new("Armature", "ARMATURE")
    mod.object = rig
    return rig


# --------------------------------------------------------------------------
# walk cycle
# --------------------------------------------------------------------------
def rot_about(p, axis, ang):
    p = Vector(p)
    return Matrix.Translation(p) @ Matrix.Rotation(ang, 4, axis) @ Matrix.Translation(-p)


def aim_matrix(rest, head, tail):
    rd = rest.to_3x3().col[1].normalized()
    q = rd.rotation_difference((Vector(tail) - Vector(head)).normalized())
    return Matrix.Translation(head) @ q.to_matrix().to_4x4() @ rest.to_3x3().to_4x4()


def rot_y(v, a):
    return Vector((v.x * math.cos(a) + v.z * math.sin(a), v.y, -v.x * math.sin(a) + v.z * math.cos(a)))


def leg_pose(k, t, body):
    """Return (root, knee, fetlock, toe) in armature space for leg k at time t."""
    p = [Vector(v) for v in B.LEGS_STAND[k]]
    fore = k.endswith("F")
    root = body @ p[0]
    L1 = (p[2] - p[0]).length
    L2 = (p[3] - p[2]).length
    L3 = (p[5] - p[3]).length
    r0 = p[2] - p[0]
    f0 = p[3] - p[0]
    bend = math.copysign(1.0, f0.z * r0.x - f0.x * r0.z)

    s = SPEED * STRIDE_T * DUTY
    u = (t / STRIDE_T + PHASE[k]) % 1.0
    xc = p[5].x + (0.05 if fore else 0.03)
    beta0 = math.radians(64)
    if u < DUTY:
        tx = xc + s / 2 - s * (u / DUTY)
        tz = 0.0
        beta = beta0
    else:
        w = (u - DUTY) / (1 - DUTY)
        sm = w * w * (3 - 2 * w)
        tx = xc - s / 2 + s * sm
        tz = LIFT["F" if fore else "H"] * math.sin(math.pi * w) ** 1.2
        beta = beta0 + math.radians(80 if fore else 60) * math.sin(math.pi * w)
    toe = Vector((tx, p[5].y, tz))
    F = toe + L3 * Vector((-math.cos(beta), 0, math.sin(beta)))
    dvec = F - root
    d = dvec.length
    d_cl = min(max(d, abs(L1 - L2) + 1e-3), L1 + L2 - 1e-4)
    if d_cl != d:
        F = root + dvec.normalized() * d_cl
        toe = F - L3 * Vector((-math.cos(beta), 0, math.sin(beta)))
        dvec = F - root
        d = d_cl
    ca = (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)
    A = math.acos(max(-1.0, min(1.0, ca)))
    K = root + rot_y(dvec.normalized(), bend * A) * L1
    return root, K, F, toe


def animate_horse(rig, f0, f1, fps, x_start):
    arm = rig.data
    rest = {b.name: b.matrix_local.copy() for b in arm.bones}
    order = [b.name for b in arm.bones]          # parents come first
    prev = {}
    body_c = Vector((0, 0, 1.18))
    for f in range(f0, f1 + 1):
        t = (f - f0) / fps
        ph2 = 2 * math.pi * 2 * t / STRIDE_T      # walk: two bob cycles per stride
        ph1 = 2 * math.pi * t / STRIDE_T
        body = (Matrix.Translation((0, 0, -0.016 * math.cos(ph2)))
                @ rot_about(body_c, "Y", math.radians(0.7) * math.sin(ph2 + 0.8))
                @ rot_about(body_c, "X", math.radians(1.1) * math.sin(ph1)))
        D = {"Body": body @ rest["Body"]}
        nod = math.radians(3.0) * math.sin(ph2 + 0.5)
        D["Neck"] = body @ rot_about(rest["Neck"].translation, "Y", nod) @ rest["Neck"]
        neck_d = D["Neck"] @ rest["Neck"].inverted()
        D["Head"] = neck_d @ rot_about(rest["Head"].translation, "Y",
                                       -0.5 * nod + math.radians(1.5) * math.sin(ph1 * 0.5)) @ rest["Head"]
        th = rest["Tail"].translation
        D["Tail"] = (body @ rot_about(th, "Z", math.radians(7) * math.sin(ph1 + 1.0)
                                      + math.radians(2.5) * math.sin(ph1 * 2.3))
                     @ rot_about(th, "Y", math.radians(-2.5) * math.sin(ph2)) @ rest["Tail"])
        for k in B.LEGS_STAND:
            root, K, F, toe = leg_pose(k, t, body)
            D[k + "_upper"] = aim_matrix(rest[k + "_upper"], root, K)
            D[k + "_cannon"] = aim_matrix(rest[k + "_cannon"], K, F)
            D[k + "_pastern"] = aim_matrix(rest[k + "_pastern"], F, toe)

        for n in order:
            b = arm.bones[n]
            if b.parent:
                basis = (D[b.parent.name] @ rest[b.parent.name].inverted() @ rest[n]).inverted() @ D[n]
            else:
                basis = rest[n].inverted() @ D[n]
            loc, q, _ = basis.decompose()
            if n in prev and prev[n].dot(q) < 0:
                q.negate()
            prev[n] = q
            pb = rig.pose.bones[n]
            pb.location = loc
            pb.rotation_quaternion = q
            pb.keyframe_insert("location", frame=f)
            pb.keyframe_insert("rotation_quaternion", frame=f)

    # travel: the rig walks toward world -X
    dur = (f1 - f0) / fps
    for f, x in ((f0, x_start), (f1, x_start - SPEED * dur)):
        rig.location.x = x
        rig.keyframe_insert("location", index=0, frame=f)
    linear(rig)


def linear(idblock):
    ad = idblock.animation_data
    if ad and ad.action:
        for fc in fcurves_of(ad.action):
            for kp in fc.keyframe_points:
                kp.interpolation = "LINEAR"


def fcurves_of(action):
    if hasattr(action, "fcurves") and len(action.fcurves):
        return list(action.fcurves)
    out = []
    for layer in getattr(action, "layers", []):
        for strip in layer.strips:
            for bag in strip.channelbags:
                out += list(bag.fcurves)
    return out


def animate_rider(rider_arm, f0, f1, fps):
    """Small settle of the torso and head in time with the horse's steps."""
    P = "mixamorig:"
    for name, amp, ph in (("Spine1", 1.4, 0.0), ("Spine2", 1.2, 0.4), ("Head", 2.2, 1.1)):
        pb = rider_arm.pose.bones[P + name]
        pb.rotation_mode = "QUATERNION"
        base = pb.rotation_quaternion.copy()
        for f in range(f0, f1 + 1, 2):
            t = (f - f0) / fps
            a = math.radians(amp) * math.sin(2 * math.pi * 2 * t / STRIDE_T + ph + 1.3)
            pb.rotation_quaternion = base @ Quaternion((1, 0, 0), a)
            pb.keyframe_insert("rotation_quaternion", frame=f)


# --------------------------------------------------------------------------
# wind (geometry nodes)
# --------------------------------------------------------------------------
def gn_group(name):
    ng = bpy.data.node_groups.new(name, "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    return ng, ng.nodes, ng.links, ng.nodes.new("NodeGroupInput"), ng.nodes.new("NodeGroupOutput")


def math_node(N, L, op, a, b=None, val=None):
    n = N.new("ShaderNodeMath")
    n.operation = op
    for i, x in enumerate((a, b)):
        if x is None:
            continue
        if isinstance(x, (int, float)):
            n.inputs[i].default_value = x
        else:
            L.new(x, n.inputs[i])
    return n.outputs[0]


def wind_noise(N, L, scale, speed, pos_scale=1.0):
    """4D noise in [-0.5, 0.5]^3 drifting with scene time."""
    st = N.new("GeometryNodeInputSceneTime")
    pos = N.new("GeometryNodeInputPosition")
    nz = N.new("ShaderNodeTexNoise")
    nz.noise_dimensions = "4D"
    nz.inputs["Scale"].default_value = scale
    nz.inputs["Detail"].default_value = 2.0
    sc = N.new("ShaderNodeVectorMath")
    sc.operation = "SCALE"
    sc.inputs[3].default_value = pos_scale
    L.new(pos.outputs[0], sc.inputs[0])
    L.new(sc.outputs[0], nz.inputs["Vector"])
    L.new(math_node(N, L, "MULTIPLY", st.outputs["Seconds"], speed), nz.inputs["W"])
    sub = N.new("ShaderNodeVectorMath")
    sub.operation = "SUBTRACT"
    L.new(nz.outputs["Color"], sub.inputs[0])
    sub.inputs[1].default_value = (0.5, 0.5, 0.5)
    return sub.outputs[0]


def add_grass_wind():
    ng = bpy.data.node_groups["Grass"]
    N, L = ng.nodes, ng.links
    inst = next(n for n in N if n.bl_idname == "GeometryNodeInstanceOnPoints")
    rnd = inst.inputs["Rotation"].links[0].from_socket
    w = wind_noise(N, L, 0.25, 0.35)
    gain = N.new("ShaderNodeVectorMath")
    gain.operation = "MULTIPLY"
    gain.inputs[1].default_value = (0.55, 0.55, 0.0)
    L.new(w, gain.inputs[0])
    add = N.new("ShaderNodeVectorMath")
    add.operation = "ADD"
    L.new(rnd, add.inputs[0])
    L.new(gain.outputs[0], add.inputs[1])
    L.new(add.outputs[0], inst.inputs["Rotation"])


def add_strand_wind(ob, amp, scale, speed):
    ng, N, L, gi, go = gn_group(f"Wind_{ob.name}")
    sp = N.new("ShaderNodeVectorMath")
    sp.operation = "SCALE"
    par = N.new("GeometryNodeSplineParameter")
    f2 = math_node(N, L, "POWER", par.outputs["Factor"], 1.6)
    w = wind_noise(N, L, scale, speed)
    L.new(w, sp.inputs[0])
    L.new(math_node(N, L, "MULTIPLY", f2, amp), sp.inputs[3])
    setp = N.new("GeometryNodeSetPosition")
    L.new(gi.outputs[0], setp.inputs["Geometry"])
    L.new(sp.outputs[0], setp.inputs["Offset"])
    L.new(setp.outputs[0], go.inputs[0])
    mod = ob.modifiers.new("Wind", "NODES")
    mod.node_group = ng


def add_banner_wave(flag):
    ng, N, L, gi, go = gn_group("BannerWave")
    pos = N.new("GeometryNodeInputPosition")
    sep = N.new("ShaderNodeSeparateXYZ")
    L.new(pos.outputs[0], sep.inputs[0])
    stat = N.new("GeometryNodeAttributeStatistic")
    L.new(gi.outputs[0], stat.inputs["Geometry"])
    L.new(sep.outputs["X"], stat.inputs["Attribute"])
    # u: 0 at the pole, 1 at the trailing edge (flag streams toward local -X)
    u = math_node(N, L, "DIVIDE", math_node(N, L, "SUBTRACT", stat.outputs["Max"], sep.outputs["X"]), 0.85)
    st = N.new("GeometryNodeInputSceneTime")
    ph = math_node(N, L, "SUBTRACT", math_node(N, L, "MULTIPLY", u, 9.0),
                   math_node(N, L, "MULTIPLY", st.outputs["Seconds"], 7.5))
    y = math_node(N, L, "MULTIPLY", math_node(N, L, "SINE", ph), math_node(N, L, "MULTIPLY", u, 0.10))
    ph2 = math_node(N, L, "ADD", math_node(N, L, "MULTIPLY", ph, 0.7), 1.3)
    z = math_node(N, L, "MULTIPLY", math_node(N, L, "SINE", ph2), math_node(N, L, "MULTIPLY", u, 0.035))
    comb = N.new("ShaderNodeCombineXYZ")
    L.new(y, comb.inputs["Y"])
    L.new(z, comb.inputs["Z"])
    setp = N.new("GeometryNodeSetPosition")
    L.new(gi.outputs[0], setp.inputs["Geometry"])
    L.new(comb.outputs[0], setp.inputs["Offset"])
    L.new(setp.outputs[0], go.inputs[0])
    mod = flag.modifiers.new("Wave", "NODES")
    mod.node_group = ng
    while flag.modifiers[0] != mod:                 # before the solidify
        bpy.context.view_layer.objects.active = flag
        bpy.ops.object.modifier_move_up(modifier=mod.name)


def animate_dust(f0, f1, fps):
    m = bpy.data.materials.get("Dust")
    if not m:
        return
    for n in m.node_tree.nodes:
        if n.bl_idname == "ShaderNodeTexNoise":
            n.noise_dimensions = "4D"
            for f, w in ((f0, 0.0), (f1, 0.18 * (f1 - f0) / fps)):
                n.inputs["W"].default_value = w
                n.inputs["W"].keyframe_insert("default_value", frame=f)
            # drift with the breeze, away from the sun
    linear(m.node_tree)


# --------------------------------------------------------------------------
# engine
# --------------------------------------------------------------------------
def setup_eevee(sc, samples, vol_samples=64, fast_shadows=False):
    sc.render.engine = "BLENDER_EEVEE_NEXT"
    e = sc.eevee
    for attr, val in (("taa_render_samples", samples), ("use_shadows", True),
                      ("shadow_ray_count", 2), ("shadow_step_count", 6),
                      ("shadow_resolution_scale", 0.5 if fast_shadows else 1.0),
                      ("volumetric_start", 2.0), ("volumetric_end", 620.0),
                      ("volumetric_tile_size", "8"), ("volumetric_samples", vol_samples),
                      ("volumetric_sample_distribution", 0.9),
                      ("use_volumetric_shadows", True), ("use_raytracing", False),
                      ("use_bloom", False)):
        try:
            setattr(e, attr, val)
        except (AttributeError, TypeError):
            pass
    if fast_shadows:
        # software GL: shadow maps dominate the frame time. Only the key sun casts,
        # at a coarser page size; this looks nearly identical in this backlit shot
        for L in bpy.data.lights:
            if L.name == "Sun":
                L.shadow_maximum_resolution = 0.02
            else:
                L.use_shadow = False
    sc.render.hair_type = "STRIP"
    sc.render.hair_subdiv = 1
    # EEVEE has no Principled Hair: a backlit translucent strand shader instead
    m = bpy.data.materials["HorseHair"]
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    b.inputs["Base Color"].default_value = (0.80, 0.70, 0.55, 1)
    b.inputs["Roughness"].default_value = 0.45
    tr = nt.nodes.new("ShaderNodeBsdfTranslucent")
    tr.inputs[0].default_value = (1.0, 0.72, 0.42, 1)
    mx = nt.nodes.new("ShaderNodeMixShader")
    mx.inputs[0].default_value = 0.55
    nt.links.new(b.outputs[0], mx.inputs[1])
    nt.links.new(tr.outputs[0], mx.inputs[2])
    tp = nt.nodes.new("ShaderNodeBsdfTransparent")
    mx2 = nt.nodes.new("ShaderNodeMixShader")
    mx2.inputs[0].default_value = 0.45
    nt.links.new(tp.outputs[0], mx2.inputs[1])
    nt.links.new(mx.outputs[0], mx2.inputs[2])
    nt.links.new(mx2.outputs[0], out.inputs[0])
    # the light-linked horse fill reads hotter in EEVEE
    bpy.data.lights["HorseFill"].energy = 0.35


# --------------------------------------------------------------------------
def main():
    a = parse_args()
    w, h = (int(v) for v in a.res.lower().split("x"))
    cfg = dict(res=(w, h), samples=a.samples, grass=a.grass)
    sc = B.setup_scene(argparse.Namespace(threads=0), cfg)
    cache = os.path.join(HERE, "cache")
    os.makedirs(cache, exist_ok=True)

    n_frames = int(round(a.seconds * a.fps))
    f0, f1 = 1, n_frames
    sc.frame_start, sc.frame_end = f0, f1
    sc.render.fps = a.fps
    dur = (f1 - f0) / a.fps

    horse_x0 = SPEED * dur * 0.55
    cam_x0 = SPEED * CAM_FOLLOW * dur * 0.5
    cam_x1 = cam_x0 - SPEED * CAM_FOLLOW * dur

    cam = B.build_camera(sc)
    B.build_sky(cam, cache)
    B.build_lights(sc)
    B.build_terrain()
    B.build_grass(cfg["grass"], x_extra=(abs(cam_x1) + 1.5, cam_x0 + 1.5),
                  clump=a.clump, y_max=70.0)

    horse = B.build_horse(stand=True)
    horse.location = (horse_x0, B.HORSE_Y, float(B.ground_height(0.0, B.HORSE_Y)))
    horse.rotation_euler = (0, 0, math.pi)
    bpy.context.view_layer.update()
    B.build_caparison(horse)
    hair = B.hair_material("HorseHair", melanin=0.08, rough=0.3)
    tail, mane = B.build_tail_mane(horse, hair)
    rider_arm, _ = B.build_rider(a.fbx, horse)
    B.build_arrows(rider_arm, horse)
    _, flag = B.build_banner(rider_arm, horse)
    B.build_reins(rider_arm, horse)
    B.build_army(horse.data)
    B.horse_fill(horse)
    B.build_atmosphere()
    B.build_compositor(sc)

    rig = build_horse_rig(horse)
    animate_horse(rig, f0, f1, a.fps, horse_x0)
    animate_rider(rider_arm, f0, f1, a.fps)
    if not a.no_grass_wind:
        add_grass_wind()
    add_strand_wind(tail, 0.05, 2.5, 0.8)
    add_strand_wind(mane, 0.02, 4.0, 1.0)
    add_banner_wave(flag)
    animate_dust(f0, f1, a.fps)

    # camera dolly, focus rides with the horse
    for f, x in ((f0, cam_x0), (f1, cam_x1)):
        cam.location.x = x
        cam.keyframe_insert("location", index=0, frame=f)
    linear(cam)
    foc = bpy.data.objects["Focus"]
    foc.parent = rig
    foc.matrix_parent_inverse = rig.matrix_world.inverted()

    if a.debug_close:
        a.engine = "cycles"
        cam.animation_data_clear()
        cam.location = (0.0, B.HORSE_Y - 9.0, 1.2)
        cam.rotation_euler = (math.radians(89), 0, 0)
        cam.data.lens = 35
        cam.data.dof.use_dof = False
        bpy.data.objects.remove(bpy.data.objects["SkyCard"])
        bpy.data.worlds["World"].node_tree.nodes["Background"].inputs[1].default_value = 4
        for n in ("HazeLow", "HazeMid", "Dust"):
            bpy.data.objects.remove(bpy.data.objects[n])
    if a.engine == "eevee":
        setup_eevee(sc, a.samples, a.vol_samples, a.fast_shadows)
    sc.frame_set(f0)

    if a.save:
        bpy.ops.file.pack_all()
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(a.save), compress=True)
        print("saved", a.save)

    if a.frames or a.video:
        os.makedirs(a.frames_dir, exist_ok=True)
        if a.frames:
            sc.frame_start, sc.frame_end = a.frames
        sc.render.filepath = os.path.join(a.frames_dir, "f_")
        sc.render.image_settings.file_format = "PNG"
        sc.render.use_overwrite = False         # resumable
        sc.render.use_placeholder = True
        bpy.ops.render.render(animation=True)
        print("frames done")
    if a.video:
        cmd = ["ffmpeg", "-y", "-framerate", str(a.fps), "-start_number", str(f0),
               "-i", os.path.join(a.frames_dir, "f_%04d.png"),
               "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-preset", "slow",
               "-movflags", "+faststart", os.path.abspath(a.video)]
        subprocess.run(cmd, check=True)
        print("video", a.video)


if __name__ == "__main__":
    main()
