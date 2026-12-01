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
FPS = 60
TS = FPS / 30.0          # clips are authored in 30 fps frames and scaled to FPS


def F(f):
    return 1 + int(round((f - 1) * TS))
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
    Mr, Ml = hand_frames()
    piv["hand_r"] = Mr.translation.copy()
    piv["hand_l"] = Ml.translation.copy()
    piv["trigger"] = TRIGGER["pivot"].copy()
    return piv


PARENTS = {"gun": "root", "mag": "gun", "flash": "gun", "fx_ring": "gun", "hand_r": "gun", "hand_l": "gun",
           "trigger": "gun"}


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
#  Hands: smooth gloved hands, 15 finger bones each, fingers solved onto the gun
# ----------------------------------------------------------------------------

GRIP_TOP_PX, GRIP_BOT_PX = (752, 112), (778, 195)
HANDGUARD_PX = (300, 108)
FINGERS = ("index", "middle", "ring", "pinky")
DIGITS = ("thumb",) + FINGERS
# hand-local: +X towards the fingers, +Y the thumb side (right hand), +Z the back of the hand
FINGER_SPEC = {   # knuckle (x, y), segment lengths, base radius, tip radius
    "index": ((0.046, 0.0275), (0.041, 0.025, 0.021), 0.0098, 0.0081),
    "middle": ((0.049, 0.0090), (0.046, 0.029, 0.022), 0.0101, 0.0084),
    "ring": ((0.046, -0.0095), (0.043, 0.027, 0.021), 0.0096, 0.0080),
    "pinky": ((0.040, -0.0270), (0.034, 0.021, 0.019), 0.0088, 0.0072),
}
THUMB_SPEC = ((-0.030, 0.028, -0.006), (0.040, 0.031, 0.026), 0.0125, 0.0094)
# natural grip curl per digit (MCP, PIP, DIP degrees) and splay; scaled 0.4..1.4 by the solver
GRIP_TEMPLATES = {
    "r": {"thumb": ((0, 30, 28), 0), "index": ((30, 45, 30), 0), "middle": ((45, 62, 42), 0),
          "ring": ((48, 64, 44), -3), "pinky": ((52, 64, 44), -6)},
    "l": {"thumb": ((0, 14, 12), 0), "index": ((42, 58, 38), 3), "middle": ((46, 62, 42), 0),
          "ring": ((50, 64, 44), -3), "pinky": ((54, 64, 44), -6)},
}


def hand_frames():
    """Placement of both hands (hand-local -> world, rest pose)."""
    top, bot = px2w(*GRIP_TOP_PX), px2w(*GRIP_BOT_PX)
    up = (top - bot).normalized()
    xr = (Vector((1, 0, 0)) - up * up.x).normalized()
    zr = xr.cross(up)                                  # back of the right hand -> gun's right side
    g = top.lerp(bot, 0.40)
    pr = g + Vector((0, -0.032, 0)) - xr * 0.014
    Mr = Matrix((xr, up, zr)).transposed().to_4x4()
    Mr.translation = pr
    # left hand: classic support grip. Palm up under the handguard, fingers wrap the far side,
    # thumb lies along the near side pointing forward, wrist trails back-left out of frame
    xl = Vector((0.45, -0.85, 0.28)).normalized()
    n = Vector((0.0, 0.35, -0.94))
    zl = (n - xl * xl.dot(n)).normalized()
    yl = zl.cross(xl)
    pl = px2w(300, 108) + Vector((0.0, 0.010, -0.017))
    Ml = Matrix((xl, yl, zl)).transposed().to_4x4()
    Ml.translation = pl
    return Mr, Ml


class Hand:
    """One hand: placement, solved finger angles, joint chains in world space."""

    def __init__(self, side, M):
        self.side = side                       # "r" or "l"
        self.M = M
        self.S = Matrix.Diagonal((1, -1 if side == "l" else 1, 1, 1))
        self.angles = {}                       # digit -> (a1, a2, a3) degrees of flexion
        self.splay = {d: 0.0 for d in DIGITS}  # rotation about the back normal, degrees

    def w(self, p):
        return self.M @ (self.S @ Vector(p).to_4d()).to_3d() if len(p) == 3 else None

    def to_world(self, p):
        v = self.S @ Vector((p[0], p[1], p[2], 1.0))
        return (self.M @ v).to_3d()

    def dir_world(self, d):
        v = self.S.to_3x3() @ Vector(d)
        return (self.M.to_3x3() @ v).normalized()

    @property
    def back(self):
        return self.dir_world((0, 0, 1))

    def chain_local(self, digit, ang, splay=None):
        """Joint points (hand-local) for a digit given its three flexion angles."""
        splay = self.splay[digit] if splay is None else splay
        if digit == "thumb":
            base, lens, _, _ = THUMB_SPEC
            d = Vector(getattr(self, "thumb_dir", (0.55, 0.62, -0.56))).normalized()
            d = Matrix.Rotation(math.radians(splay), 3, "Z") @ d
            axis = Vector((0, 0, 1)).cross(d).normalized()
        else:
            (kx, ky), lens, _, _ = FINGER_SPEC[digit]
            base = (kx, ky, 0.002)
            d = Matrix.Rotation(math.radians(splay), 3, "Z") @ Vector((1, 0, 0))
            axis = Vector((0, 1, 0))
        pts = [Vector(base)]
        acc = 0.0
        for L, a in zip(lens, ang):
            acc += math.radians(a)
            pts.append(pts[-1] + (Matrix.Rotation(acc, 3, axis) @ d) * L)
        return pts

    def chain(self, digit, ang=None, splay=None):
        return [self.to_world(p) for p in self.chain_local(digit, ang or self.angles[digit], splay)]

    def radii(self, digit):
        if digit == "thumb":
            return THUMB_SPEC[2], THUMB_SPEC[3]
        return FINGER_SPEC[digit][2], FINGER_SPEC[digit][3]


def _signed(bvh, p):
    hit = bvh.find_nearest(p)
    if hit[0] is None:
        return 1.0
    loc, nrm = hit[0], hit[1]
    return (p - loc).dot(nrm) if (p - loc).length > 1e-9 else 0.0


def _chain_samples(pts, r0, r1, n=4):
    out = []
    total = len(pts) - 1
    for s_ in range(total):
        for k in range(1, n + 1):
            t = k / n
            f = (s_ + t) / total
            out.append((pts[s_].lerp(pts[s_ + 1], t), r0 + (r1 - r0) * f, s_))
    return out


def solve_hand(hand, bvh, trigger_pt=None):
    """Seat the palm on the gun, then curl every digit until it wraps the surface without
    passing through it. With trigger_pt, the index finger is solved to rest its pad there."""
    # 1) palm contact: slide the hand along its back normal until the palm just touches
    palm = [hand.to_world((x, y, -0.013)) for x in (-0.04, -0.02, 0.0, 0.02, 0.035)
            for y in (-0.025, -0.01, 0.005, 0.02, 0.032)]
    ds = sorted(_signed(bvh, p) for p in palm)
    dmin = ds[len(ds) // 4]          # seat against the bulk of the surface, not one stray fin
    if dmin < 0.05:
        shift = 0.0015 - dmin
        hand.M = Matrix.Translation(hand.back * shift) @ hand.M
    # 2) digits: each digit closes along a natural grip template; the solver only picks how
    #    far it closes (all joints together) before it would pass into the gun
    templates = GRIP_TEMPLATES[hand.side]
    for digit in DIGITS:
        r0, r1 = hand.radii(digit)
        if digit == "index" and trigger_pt is not None:
            best = None
            for sp in range(-24, 25, 4):
                for a1 in range(-10, 75, 5):
                    for a2 in range(0, 85, 5):
                        for a3 in range(0, 55, 5):
                            ang = (a1, a2, a3)
                            pts = hand.chain(digit, ang, sp)
                            pen = sum(max(r + 0.0006 - _signed(bvh, p), 0.0) ** 2
                                      for p, r, _ in _chain_samples(pts, r0, r1, 3))
                            pad = pts[2].lerp(pts[3], 0.55)
                            score = 1e5 * pen + 60 * (pad - trigger_pt).length_squared
                            if best is None or score < best[0]:
                                best = (score, sp, ang)
            hand.splay[digit], hand.angles[digit] = best[1], best[2]
            continue
        tmpl, sp = templates[digit]
        if hand.side == "l":
            # left hand: natural grip, closed fully over the handguard (its crystal fins make a
            # contact solve unreliable there)
            hand.splay[digit], hand.angles[digit] = sp, tuple(tmpl)
            continue
        # right hand: search flexion for a wrap that hugs the grip without passing through it
        best = None
        grid = ([(a1, a2) for a1 in range(0, 55, 5) for a2 in range(0, 65, 5)] if digit == "thumb"
                else [(a1, a2) for a1 in range(0, 100, 4) for a2 in range(0, 112, 4)])
        for a1, a2 in grid:
            ang = (0.0, a1, a2) if digit == "thumb" else (a1, a2, a2 * 0.68)
            spl = 0 if digit != "thumb" else sp
            pts = hand.chain(digit, ang, spl)
            pen, att = 0.0, 0.0
            for p, r, seg in _chain_samples(pts, r0, r1):
                d = _signed(bvh, p)
                if d < r + 0.0006:
                    pen += (r + 0.0006 - d) ** 2
                if seg >= 1:
                    att += min(max(d - r - 0.0015, 0.0), 0.03) ** 2
            score = 1e5 * pen + att - 1e-7 * sum(ang)
            if best is None or score < best[0]:
                best = (score, spl, ang)
        hand.splay[digit], hand.angles[digit] = best[1], best[2]
    log(f"hand {hand.side}: " + ", ".join(f"{d} {tuple(round(a) for a in hand.angles[d])}" for d in DIGITS))


def _smooth_tube(V, F, W, pts, radii, lateral, back, n, weights):
    """Rings through pts (perpendicular to the path, flattened a little palm-to-back),
    a rounded cap at the end. weights[i] = {bone: w} for ring i (cap uses the last)."""
    idx = []
    for i, p in enumerate(pts):
        d = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        a = (lateral - d * lateral.dot(d)).normalized()
        b = d.cross(a).normalized()
        if b.dot(back) < 0:
            b = -b
        r = radii[i]
        ring = []
        for k in range(n):
            t = 2 * math.pi * k / n
            ring.append(p + a * math.cos(t) * r + b * math.sin(t) * r * 0.86)
        idx.append(list(range(len(V), len(V) + n)))
        V.extend(ring)
        W.extend([weights[i]] * n)
    # rounded tip: two shrinking rings and an apex
    d = (pts[-1] - pts[-2]).normalized()
    for k, (f, sc) in enumerate(((0.45, 0.78), (0.8, 0.45))):
        c = pts[-1] + d * radii[-1] * f
        ring = [c + (V[idx[-1][j]] - pts[-1]) * sc for j in range(n)]
        idx.append(list(range(len(V), len(V) + n)))
        V.extend(ring)
        W.extend([weights[-1]] * n)
    apex = len(V)
    V.append(pts[-1] + d * radii[-1] * 1.0)
    W.append(weights[-1])
    for a_, b_ in zip(idx, idx[1:]):
        F += [(a_[j], a_[(j + 1) % n], b_[(j + 1) % n], b_[j]) for j in range(n)]
    F += [(idx[-1][j], idx[-1][(j + 1) % n], apex) for j in range(n)]
    F.append(tuple(reversed(idx[0])))


def hand_geometry(hand, bones):
    """Glove (palm + 5 digits), cuff and sleeve, with per-vertex bone weights."""
    V, Fg, W = [], [], []
    hb = bones["hand"]
    # palm: rounded block, 12-sided sections from the wrist to the knuckles
    secs = []
    prof = [(-0.060, 0.027, 0.0125), (-0.044, 0.033, 0.0140), (-0.020, 0.038, 0.0150),
            (0.010, 0.041, 0.0145), (0.034, 0.042, 0.0125), (0.050, 0.039, 0.0100)]
    nseg = 12
    for x, hw, ht in prof:
        ring = []
        for k in range(nseg):
            t = 2 * math.pi * k / nseg
            c, s_ = math.cos(t), math.sin(t)
            # superellipse: flatter palm/back, rounded edges
            y = hw * math.copysign(abs(c) ** 0.72, c)
            z = ht * math.copysign(abs(s_) ** 0.85, s_)
            if z < 0:
                z *= 1.1                                   # a fuller palm side
            ring.append(hand.to_world((x, y, z)))
        secs.append(list(range(len(V), len(V) + nseg)))
        V.extend(ring)
        W.extend([{hb: 1.0}] * nseg)
    for a_, b_ in zip(secs, secs[1:]):
        Fg += [(a_[j], a_[(j + 1) % nseg], b_[(j + 1) % nseg], b_[j]) for j in range(nseg)]
    Fg.append(tuple(reversed(secs[0])))
    Fg.append(tuple(secs[-1]))
    # digits
    lateral = hand.dir_world((0, 1, 0))
    back = hand.back
    for digit in DIGITS:
        pts = hand.chain(digit)
        r0, r1 = hand.radii(digit)
        b1, b2, b3 = bones[digit]
        d0 = (pts[1] - pts[0]).normalized()
        start = pts[0] - d0 * (0.016 if digit != "thumb" else 0.010)
        ring_pts = [start, pts[0], pts[0].lerp(pts[1], 0.5), pts[1], pts[1].lerp(pts[2], 0.5), pts[2],
                    pts[2].lerp(pts[3], 0.5), pts[3]]
        # knuckles slightly fuller than the shafts; a gentle taper to the tip
        rr = [r0 * 1.10, r0 * 1.06, r0 * 0.93, r0 * 0.97, r0 * 0.86, r1 * 0.98, r1 * 0.90, r1 * 0.88]
        if digit == "thumb":
            rr = [r * 1.08 for r in rr]
        ww = [{hb: 1.0}, {hb: 0.5, b1: 0.5}, {b1: 1.0}, {b1: 0.5, b2: 0.5}, {b2: 1.0}, {b2: 0.5, b3: 0.5},
              {b3: 1.0}, {b3: 1.0}]
        lat = lateral if digit != "thumb" else (back.cross(d0)).normalized()
        _smooth_tube(V, Fg, W, ring_pts, rr, lat, back, 10, ww)
    nglove = len(Fg)
    # cuff + sleeve
    wrist = hand.to_world((-0.056, 0.0, 0.0))
    fd = hand.forearm_dir.normalized()
    Fc, Fs = [], []
    up = back
    fa = bones["forearm"]
    _smooth_tube(V, Fc, W, [wrist + fd * 0.0, wrist + fd * 0.035], [0.034, 0.036], up.cross(fd).normalized(),
                 up, 14, [{hb: 0.5, fa: 0.5}, {fa: 1.0}])
    _smooth_tube(V, Fs, W, [wrist + fd * 0.03, wrist + fd * 0.12, wrist + fd * 0.30, wrist + fd * 0.55],
                 [0.039, 0.042, 0.045, 0.048], up.cross(fd).normalized(), up, 16,
                 [{fa: 1.0}] * 4)
    faces = Fg + Fc + Fs
    mats = [0] * len(Fg) + [2] * len(Fc) + [1] * len(Fs)
    return V, faces, mats, W


def build_hand_bones(rig, hands):
    """Add hand/finger bones to the rig in edit mode. Returns name maps per hand."""
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    eb = rig.data.edit_bones
    maps = {}
    for h in hands:
        hb = f"hand_{h.side}"
        m = {"hand": hb}
        for digit in DIGITS:
            pts = h.chain(digit)
            names = []
            parent = eb[hb]
            for i in range(3):
                nm = f"{h.side}_{digit}_{i + 1}"
                b = eb.new(nm)
                b.head, b.tail = pts[i], pts[i + 1]
                b.align_roll(h.back)
                b.parent = parent
                b.use_deform = True
                parent = b
                names.append(nm)
            m[digit] = names
        fb = eb.new(f"forearm_{h.side}")
        wrist = h.to_world((-0.056, 0.0, 0.0))
        fb.head, fb.tail = wrist, wrist + h.forearm_dir.normalized() * 0.12
        fb.align_roll(h.back)
        fb.parent = eb[hb]
        m["forearm"] = fb.name
        maps[h.side] = m
    bpy.ops.object.mode_set(mode="OBJECT")
    for pb in rig.pose.bones:
        pb.rotation_mode = "XYZ"
    return maps


def build_hands(coll, rig, mats, body):
    """Solve both hands onto the gun, add finger bones, build smooth skinned gloves."""
    from mathutils.bvhtree import BVHTree
    dg = bpy.context.evaluated_depsgraph_get()
    bvh = BVHTree.FromObject(body.evaluated_get(dg), dg)
    Mr, Ml = hand_frames()
    hr, hl = Hand("r", Mr), Hand("l", Ml)
    hr.forearm_dir = Vector((-0.72, -0.45, -0.55))
    hl.forearm_dir = Vector((-0.45, 0.55, -0.70))
    hl.thumb_dir = (0.50, 0.85, -0.15)          # thumb lies along the handguard's near side
    solve_hand(hr, bvh, trigger_pt=TRIGGER["pad"])
    solve_hand(hl, bvh)
    # hand bones sit at the (solved) palm centres
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    for h in (hr, hl):
        b = rig.data.edit_bones[f"hand_{h.side}"]
        c = h.M.translation.copy()
        b.head, b.tail = c, c + Vector((0, 0.03, 0))
        b.roll = 0
    bpy.ops.object.mode_set(mode="OBJECT")
    maps = build_hand_bones(rig, (hr, hl))
    obs = []
    for h in (hr, hl):
        V, Fc, mi, W = hand_geometry(h, maps[h.side])
        me = bpy.data.meshes.new(f"Hand_{h.side.upper()}")
        me.from_pydata([tuple(v) for v in V], [], Fc)
        for m in ("glove", "sleeve", "cuff"):
            me.materials.append(mats[m])
        for poly, k in zip(me.polygons, mi):
            poly.material_index = k
            poly.use_smooth = True
        me.validate()
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(me)
        bm.free()
        ob = bpy.data.objects.new(me.name, me)
        coll.objects.link(ob)
        groups = {}
        for i, wd in enumerate(W):
            for bn, wv in wd.items():
                if bn not in groups:
                    groups[bn] = ob.vertex_groups.new(name=bn)
                groups[bn].add([i], wv, "ADD")
        skin(ob, rig)
        sub = ob.modifiers.new("Subdivision", "SUBSURF")
        sub.levels, sub.render_levels = 1, 2
        obs.append(ob)
    return obs, {"r": hr, "l": hl}, maps


def hand_materials():
    def leather(name, color, rough, bump_scale, seam=None):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        N, L = m.node_tree.nodes, m.node_tree.links
        p = N["Principled BSDF"]
        p.inputs["Base Color"].default_value = (*color, 1)
        p.inputs["Roughness"].default_value = rough
        if "Sheen Weight" in p.inputs:
            p.inputs["Sheen Weight"].default_value = 0.25
        if "Coat Weight" in p.inputs:
            p.inputs["Coat Weight"].default_value = 0.0
        tc = N.new("ShaderNodeTexCoord")
        nz = N.new("ShaderNodeTexNoise")
        nz.inputs["Scale"].default_value = bump_scale
        nz.inputs["Detail"].default_value = 8.0
        L.new(tc.outputs["Object"], nz.inputs["Vector"])
        bump = N.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.18
        bump.inputs["Distance"].default_value = 0.0005
        L.new(nz.outputs["Fac"], bump.inputs["Height"])
        L.new(bump.outputs["Normal"], p.inputs["Normal"])
        rr = N.new("ShaderNodeMapRange")
        rr.inputs["To Min"].default_value = rough - 0.12
        rr.inputs["To Max"].default_value = rough + 0.12
        L.new(nz.outputs["Fac"], rr.inputs["Value"])
        L.new(rr.outputs["Result"], p.inputs["Roughness"])
        return m

    glove = leather("Hand_Glove", (0.070, 0.066, 0.082), 0.62, 900.0)
    sleeve = leather("Hand_Sleeve", (0.040, 0.036, 0.065), 0.78, 260.0)
    cuff = bpy.data.materials.new("Hand_Cuff")
    cuff.use_nodes = True
    p = cuff.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (0.30, 0.22, 0.60, 1)
    p.inputs["Metallic"].default_value = 0.6
    p.inputs["Roughness"].default_value = 0.3
    p.inputs["Emission Color"].default_value = (0.35, 0.18, 1.0, 1)
    p.inputs["Emission Strength"].default_value = 0.35
    return {"glove": glove, "sleeve": sleeve, "cuff": cuff}


# ----------------------------------------------------------------------------
#  Trigger: a crystal blade inside the guard, on its own bone
# ----------------------------------------------------------------------------

HANDS, FINGER_BONES = {}, {}
TRIGGER_PX = [(663, 103), (661, 112), (662, 121), (666, 129), (669, 130), (668, 124), (666, 116),
              (667, 108), (671, 103)]
TRIGGER = {}


def trigger_setup():
    TRIGGER["pivot"] = px2w(667, 102)
    TRIGGER["pad"] = px2w(668.6, 121) + Vector((0, 0.0, 0))


def build_trigger(coll, rig, mats):
    poly = [(x, y) for x, y in TRIGGER_PX]
    V, Fc = [], []
    layers = [(-0.0028, 0.0), (-0.0020, 0.6), (0.0020, 0.6), (0.0028, 0.0)]
    cx = sum(p[0] for p in poly) / len(poly)
    cy = sum(p[1] for p in poly) / len(poly)
    idx = []
    for y, grow in layers:
        ring = []
        for x, yy in poly:
            sx = cx + (x - cx) * (1 - 0.18 * (1 - grow))
            sy = cy + (yy - cy) * (1 - 0.10 * (1 - grow))
            ring.append(px2w(sx, sy, y))
        idx.append(list(range(len(V), len(V) + len(ring))))
        V.extend(ring)
    n = len(poly)
    for a_, b_ in zip(idx, idx[1:]):
        Fc += [(a_[j], a_[(j + 1) % n], b_[(j + 1) % n], b_[j]) for j in range(n)]
    Fc.append(tuple(reversed(idx[0])))
    Fc.append(tuple(idx[-1]))
    me = bpy.data.meshes.new("Vandal_Trigger")
    me.from_pydata([tuple(v) for v in V], [], Fc)
    me.materials.append(mats["trigger"])
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new("Vandal_Trigger", me)
    coll.objects.link(ob)
    vg = ob.vertex_groups.new(name="trigger")
    vg.add(list(range(len(V))), 1.0, "REPLACE")
    skin(ob, rig)
    return ob


def trigger_material():
    m = bpy.data.materials.new("Vandal_TriggerMat")
    m.use_nodes = True
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (0.50, 0.44, 0.80, 1)
    p.inputs["Metallic"].default_value = 0.85
    p.inputs["Roughness"].default_value = 0.25
    p.inputs["Emission Color"].default_value = (0.40, 0.22, 1.0, 1)
    p.inputs["Emission Strength"].default_value = 0.6
    return m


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
            "flash": ("scale", "rotation_euler"), "fx_ring": ("rotation_euler", "scale"),
            "hand_l": ("location", "rotation_euler"), "hand_r": ("location", "rotation_euler"),
            "trigger": ("rotation_euler",)}


class Clip:
    """Keys are given in 30 fps frames; they land on F(frame) at the scene's FPS."""
    def __init__(self, rig, name, length):
        self.rig, self.name, self.length30 = rig, name, length
        self.length = F(length)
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
        frame = F(frame)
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
        frame = F(frame)
        self.rig["glow"] = v
        self.rig.keyframe_insert('["glow"]', frame=frame)
        self._interp('["glow"]', frame, interp, None)

    def rest(self, frame30):
        frame = F(frame30)
        for bone, props in CHANNELS.items():
            for prop in props:
                val = (0, 0, 0) if (bone == "flash" and prop == "scale") else REST[prop]
                pb = self.rig.pose.bones[bone]
                setattr(pb, prop, val)
                pb.keyframe_insert(prop, frame=frame, group=bone)
        self.glow(frame30, 1.0)
        self.key("flash", frame30, scale=0.0, interp="CONSTANT")

    def event(self, frame, kind):
        self.sfx.append((F(frame), kind))


def cam_frame():
    cam = Vector(VIEW_CAM["loc"])
    fwd = (Vector(VIEW_CAM["look"]) - cam).normalized()
    right = fwd.cross(Vector((0, 0, 1))).normalized()
    return cam, fwd, right, right.cross(fwd)


def cam_vec(dx, dy, dz):
    _, fwd, right, up = cam_frame()
    return tuple(right * dx + fwd * dy + up * dz)


# ---- finger poses ------------------------------------------------------------
# Finger bones rotate about their local X: positive = extend (towards the back of the hand),
# negative = curl. Poses are offsets from the solved grip (the rest pose).

def finger_pose(side, name, amount=1.0):
    h = HANDS[side]
    out = {}
    for d in DIGITS:
        rest = h.angles[d]
        if name == "open":                      # flat, relaxed open hand
            v = tuple(a * 0.92 for a in rest)
        elif name == "half":                    # loosely cupped
            v = tuple(a * 0.5 for a in rest)
        elif name == "tight":
            v = (-4, -6, -4) if d != "thumb" else (0, -4, -3)
        elif name == "pull" and d == "index":   # trigger squeeze
            v = (-6, -14, -9)
        elif name == "off" and d == "index":    # straight along the frame, off the trigger
            v = (rest[0] + 8, rest[1] * 0.95, rest[2] * 0.9)
        elif name == "point":                   # index extended, the rest curled
            v = tuple(a * 0.95 for a in rest) if d == "index" else (-4, -6, -4)
        elif name == "tap" and d == "index":
            v = (rest[0] + 30, rest[1] * 0.95, rest[2] * 0.9)
        else:
            v = (0, 0, 0)
        out[d] = tuple(x * amount for x in v)
    return out


def _mix_pose(base, over):
    out = dict(base)
    out.update({k: v for k, v in over.items() if any(abs(x) > 1e-6 for x in v)})
    return out


class Clip2:
    """Helpers on top of Clip: finger poses, the trigger, and world-locked hands."""

    @staticmethod
    def fingers(c, side, frame, pose, interp="BEZIER", digits=DIGITS):
        names = FINGER_BONES[side]
        for d in digits:
            for i, nm in enumerate(names[d]):
                c.key(nm, frame, rot=(pose[d][i], 0, 0), interp=interp)

    @staticmethod
    def gun_at(c, frame30):
        """Evaluate the gun bone's pose in this clip at a (30 fps) frame."""
        f = F(frame30) if isinstance(frame30, int) else 1 + (frame30 - 1) * TS
        loc, rot = [0.0] * 3, [0.0] * 3
        for fc in _fcurves(c.rig):
            if fc.data_path == 'pose.bones["gun"].location':
                loc[fc.array_index] = fc.evaluate(f)
            elif fc.data_path == 'pose.bones["gun"].rotation_euler':
                rot[fc.array_index] = fc.evaluate(f)
        return Vector(loc), Euler(rot, "XYZ").to_matrix()

    @staticmethod
    def lock(c, bone, frames, world_fn, interp="LINEAR", aim_arm=False):
        """Key `bone` (a child of gun) so its world placement follows world_fn(frame) ->
        (A_w, b_w) (rest-world -> world) while the gun moves underneath it."""
        Pg = c.rig.pose.bones["gun"].bone.head_local
        H0 = c.rig.pose.bones[bone].bone.head_local
        prev, prev_arm = None, None
        for f in frames:
            L, R = Clip2.gun_at(c, f)
            Aw, bw = world_fn(f)
            RT = R.transposed()
            A = RT @ Aw
            b = Pg + RT @ (bw - L - Pg)
            loc, rot = _pose_from_affine(A, b, H0, prev)
            prev = rot
            c.key(bone, f, loc=loc, rot=rot, interp=interp)
            if aim_arm:
                prev_arm = forearm_aim(c, bone[-1], f, rot, compat=prev_arm)


def _pose_from_affine(A, b, H0, compat=None):
    """Pose-bone loc/rot (bone with world-aligned rest axes, head H0) for p -> A p + b.
    `compat` (degrees) keeps the Euler angles continuous with the previous key."""
    loc = b - H0 + A @ H0
    e = A.to_euler("XYZ", Euler(tuple(math.radians(a) for a in compat), "XYZ")) if compat else A.to_euler("XYZ")
    return tuple(loc), tuple(math.degrees(a) for a in e)


def _xf(loc, rot_deg):
    return Vector(loc), Euler(tuple(math.radians(a) for a in rot_deg), "XYZ").to_matrix()


def _gun_affine(loc, rot_deg, Pg):
    L, R = _xf(loc, rot_deg)
    return R, Pg + L - R @ Pg


def _frame_rot(a_from, b_from, a_to, b_to):
    """Rotation taking the orthonormal frame (a_from, b_from) onto (a_to, b_to)."""
    def basis(a, b):
        a = Vector(a).normalized()
        c_ = a.cross(Vector(b)).normalized()
        b = c_.cross(a)
        return Matrix((a, b, c_)).transposed()
    return basis(a_to, b_to) @ basis(a_from, b_from).transposed()


def arm_dir(side):
    """Camera-relative direction a forearm should leave the frame by (down, out, back)."""
    cam, fwd, right, up = cam_frame()
    sgn = -1 if side == "l" else 1
    return (-up * 0.80 + right * 0.30 * sgn - fwd * 0.35).normalized()


def forearm_aim(c, side, frame, hand_eul_deg, target=None, compat=None):
    """Key the forearm so the sleeve leaves the wrist along `target` (world), whatever the gun
    and hand rotations are at that frame."""
    target = target or arm_dir(side)
    _, Rg = Clip2.gun_at(c, frame)
    Rh = Euler(tuple(math.radians(a) for a in hand_eul_deg), "XYZ").to_matrix()
    b = c.rig.data.bones[f"forearm_{side}"]
    B = b.matrix_local.to_3x3()
    v0 = B.col[1].normalized()
    want = ((Rg @ Rh).transposed() @ target).normalized()
    Fp = v0.rotation_difference(want).to_matrix()
    Rl = B.transposed() @ Fp @ B
    e = Rl.to_euler("XYZ", Euler(tuple(math.radians(a) for a in compat), "XYZ")) if compat else Rl.to_euler("XYZ")
    rot = tuple(math.degrees(a) for a in e)
    c.key(f"forearm_{side}", frame, rot=rot)
    return rot


def forearm_counter(rig, side, hand_eul_deg):
    """Forearm pose (its own local axes) that undoes the hand's rotation, so the sleeve keeps
    its rest direction while the wrist turns."""
    b = rig.data.bones[f"forearm_{side}"]
    B = b.matrix_local.to_3x3()
    Rh = Euler(tuple(math.radians(a) for a in hand_eul_deg), "XYZ").to_matrix()
    Rl = B.transposed() @ Rh.transposed() @ B
    return tuple(math.degrees(a) for a in Rl.to_euler("XYZ"))


def _away_world(rig, bone, target):
    H0 = rig.pose.bones[bone].bone.head_local
    return lambda f: (Matrix.Identity(3), Vector(target) - H0)


# ---- the five animations ------------------------------------------------------

def make_equip(rig):
    """Tumble-catch: the rifle spins up from below on its barrel axis into the open right
    hand, which closes on the grip; the crystals ignite; the left hand slaps onto the
    handguard; the index finger settles on the trigger."""
    c = Clip(rig, "Vandal_Equip", 48)
    cam, fwd, right, up = cam_frame()
    Pg = rig.pose.bones["gun"].bone.head_local
    catch_loc, catch_rot = cam_vec(0.0, 0.0, -0.02), (-14, 4, -3)
    c.key("gun", 1, loc=cam_vec(0.10, 0.10, -0.42), rot=(-430, 12, -10), interp="CUBIC", easing="EASE_OUT")
    c.key("gun", 14, loc=catch_loc, rot=catch_rot)
    c.key("gun", 18, loc=cam_vec(0.0, 0.0, 0.006), rot=(3, -2, 1))
    c.key("gun", 26, loc=(0, 0, 0), rot=(0, 0, 0))
    # right hand waits in the air, rising to meet the grip, then rides the gun from frame 14
    Ac, bc = _gun_affine(catch_loc, catch_rot, Pg)

    def right_world(f):
        t = min(max((f - 1) / 13.0, 0.0), 1.0)
        rise = up * (-0.035 * (1 - t) ** 2) - fwd * (0.02 * (1 - t))
        return Ac, bc + rise

    Clip2.lock(c, "hand_r", list(range(1, 15)), right_world)
    c.key("hand_r", 14, loc=(0, 0, 0), rot=(0, 0, 0))
    Clip2.fingers(c, "r", 1, finger_pose("r", "open"))
    Clip2.fingers(c, "r", 12, finger_pose("r", "open"))
    Clip2.fingers(c, "r", 15, _mix_pose(finger_pose("r", "tight"), finger_pose("r", "off")))
    Clip2.fingers(c, "r", 20, finger_pose("r", "off"))
    Clip2.fingers(c, "r", 34, finger_pose("r", "off"))
    Clip2.fingers(c, "r", 40, finger_pose("r", "rest", 0))
    # left hand: out of frame (world-locked) until 20, then slaps on and grips
    away = cam + fwd * 0.30 - up * 0.55 - right * 0.12
    Clip2.lock(c, "hand_l", list(range(1, 21)), _away_world(rig, "hand_l", away), aim_arm=True)
    c.key("forearm_l", 27, rot=(0, 0, 0))
    c.key("hand_l", 27, loc=(0, 0, 0.004), rot=(0, 0, 0))
    c.key("hand_l", 30, loc=(0, 0, 0), rot=(0, 0, 0))
    Clip2.fingers(c, "l", 1, finger_pose("l", "open"))
    Clip2.fingers(c, "l", 24, finger_pose("l", "open"))
    Clip2.fingers(c, "l", 29, finger_pose("l", "tight"))
    Clip2.fingers(c, "l", 34, finger_pose("l", "rest", 0))
    c.key("fx_ring", 1, rot=(0, 0, 0), scale=0.05)
    c.key("fx_ring", 14, rot=(0, 0, 0), scale=0.05, interp="CUBIC", easing="EASE_OUT")
    c.key("fx_ring", 22, rot=(280, 0, 0), scale=1.4)
    c.key("fx_ring", 34, rot=(360, 0, 0), scale=1.0)
    c.key("fx_ring", 48, rot=(360, 0, 0), scale=1.0)
    for f, v in ((1, 0.0), (13, 0.15), (16, 3.4), (32, 1.0)):
        c.glow(f, v)
    for f, k in ((1, "whoosh"), (6, "whoosh_s"), (14, "catch"), (16, "ignite"), (26, "grab"),
                 (38, "trigger_touch")):
        c.event(f, k)
    c.marks = {"ignite": 16}
    return c


def make_idle(rig):
    """Breathing sway with small finger fidgets (a re-grip, a tap on the handguard)."""
    c = Clip(rig, "Vandal_Idle", 31)
    c.key("gun", 16, loc=(0, 0, -0.0025), rot=(0.4, 0.5, 0.15))
    Clip2.fingers(c, "r", 9, finger_pose("r", "rest", 0), digits=("middle", "ring", "pinky"))
    Clip2.fingers(c, "r", 13, finger_pose("r", "tight"), digits=("middle", "ring", "pinky"))
    Clip2.fingers(c, "r", 18, finger_pose("r", "rest", 0), digits=("middle", "ring", "pinky"))
    tap = {"index": (14, 6, 3)}
    Clip2.fingers(c, "l", 12, finger_pose("l", "rest", 0), digits=("index",))
    Clip2.fingers(c, "l", 15, _mix_pose(finger_pose("l", "rest", 0), tap), digits=("index",))
    Clip2.fingers(c, "l", 18, finger_pose("l", "rest", 0), digits=("index",))
    return c


def make_shoot(rig):
    """12-round burst. The index finger squeezes and holds the trigger; the floating crystals
    turn like a drum one notch per round; recoil climbs smoothly; after the last round the
    rifle VENTS: the crystals spin a final quarter-turn, flare and exhale sparks."""
    rng = random.Random(4)
    c = Clip(rig, "Vandal_Shoot", 64)
    shots = [5 + 3 * k for k in range(12)]
    Clip2.fingers(c, "r", 2, finger_pose("r", "rest", 0), digits=("index",))
    Clip2.fingers(c, "r", 4, _mix_pose(finger_pose("r", "rest", 0), finger_pose("r", "pull")), digits=("index",))
    c.key("trigger", 2, rot=(0, 0, 0))
    c.key("trigger", 4, rot=(0, 14, 0))
    Clip2.fingers(c, "l", 3, finger_pose("l", "tight"))
    step = 360.0 / 16
    for k, f in enumerate(shots):
        climb = 4.6 * (1 - math.exp(-k / 4.5))
        yaw = 0.9 * math.sin(k * 0.55) * min(k / 5, 1)
        roll = 0.35 * math.sin(k * 1.3)
        c.key("gun", f, loc=(-0.013, 0.0, 0.0032), rot=(roll, -climb - 1.5, yaw))
        c.key("gun", f + 2, loc=(-0.0035, 0.0, 0.0009), rot=(roll * 0.5, -climb - 0.45, yaw))
        s_ = rng.uniform(0.85, 1.15)
        c.key("flash", f, scale=(s_ * rng.uniform(0.95, 1.25), s_, s_), rot=(rng.uniform(0, 60), 0, 0),
              interp="CONSTANT")
        c.key("flash", f + 1, scale=(s_ * 0.55, s_ * 0.65, s_ * 0.65), interp="CONSTANT")
        c.key("flash", f + 2, scale=0.0, interp="CONSTANT")
        # crystal drum: a notch per round, a small outward kick
        c.key("fx_ring", f, rot=(step * (k + 0.6), 0, 0), scale=1.10)
        c.key("fx_ring", f + 2, rot=(step * (k + 1), 0, 0), scale=1.0)
        c.glow(f, 2.4)
        c.glow(f + 2, 1.45)
        c.event(f, "shot")
    last = shots[-1]
    c.key("trigger", last + 2, rot=(0, 14, 0))
    c.key("trigger", last + 4, rot=(0, 0, 0))
    Clip2.fingers(c, "r", last + 2, _mix_pose(finger_pose("r", "rest", 0), finger_pose("r", "pull")),
                  digits=("index",))
    Clip2.fingers(c, "r", last + 5, finger_pose("r", "rest", 0), digits=("index",))
    Clip2.fingers(c, "l", last + 6, finger_pose("l", "rest", 0))
    c.event(last + 4, "trigger_reset")
    # vent
    vent = last + 7
    c.key("gun", last + 6, loc=(0.0015, 0, -0.0008), rot=(0, 0.7, -0.2))
    c.key("gun", vent + 3, loc=(0.002, 0.0, 0.003), rot=(-6, -2.5, 0.5))
    c.key("gun", vent + 14, loc=(-0.0005, 0, 0.0002), rot=(0, -0.2, 0.05))
    c.key("gun", 64, loc=(0, 0, 0), rot=(0, 0, 0))
    c.key("fx_ring", vent, rot=(step * 12, 0, 0), scale=1.0)
    c.key("fx_ring", vent + 6, rot=(step * 16 - 15, 0, 0), scale=1.45)
    c.key("fx_ring", vent + 16, rot=(360, 0, 0), scale=1.0)
    c.key("fx_ring", 64, rot=(360, 0, 0), scale=1.0)
    c.glow(vent, 1.2)
    c.glow(vent + 5, 3.0)
    c.glow(vent + 18, 1.0)
    c.event(vent, "vent")
    c.shots = shots
    c.marks = {"vent": vent + 2}
    return c


def make_reload(rig):
    """Crystal-pop reload: the left hand slaps the mag base and it pops out spinning; a fresh
    mag comes up in the hand and is slapped home; then the open hand SWIPES back over the
    crystal cluster, which flares and charges the rifle."""
    c = Clip(rig, "Vandal_Reload", 104)
    g = [(10, (-0.050, 0.040, -0.010), (24, 3, 8)),
         (14, (-0.050, 0.040, -0.016), (27, 4, 8)),     # slap jolt
         (18, (-0.050, 0.040, -0.008), (26, 3, 8)),
         (31, (-0.052, 0.045, -0.005), (27, 2, 9)),
         (44, (-0.050, 0.045, -0.008), (26, 3, 8)),
         (47, (-0.050, 0.045, -0.020), (22, 5, 8)),     # mag seated: the gun dips
         (51, (-0.050, 0.045, -0.010), (24, 3, 8)),
         (56, (-0.030, 0.030, 0.000), (10, -3, 4)),     # level out for the swipe
         (64, (-0.030, 0.030, 0.002), (8, -4, 3)),
         (69, (-0.012, 0.040, 0.010), (4, -9, 1)),      # charge jolt
         (78, (0.000, 0.010, 0.000), (2, -2, 1)),
         (94, (0, 0, 0), (0, 0, 0))]
    for f, off, rot in g:
        c.key("gun", f, loc=cam_vec(*off), rot=rot)
    # index off the trigger for the whole reload
    Clip2.fingers(c, "r", 4, finger_pose("r", "rest", 0), digits=("index",))
    Clip2.fingers(c, "r", 9, finger_pose("r", "off"), digits=("index",))
    Clip2.fingers(c, "r", 88, finger_pose("r", "off"), digits=("index",))
    Clip2.fingers(c, "r", 96, finger_pose("r", "rest", 0), digits=("index",))
    # magazine: pops out spinning (13-30), the new one rides up in the hand (32-50)
    roll = math.radians(26)
    down = Vector((0.0, -math.sin(roll), -math.cos(roll)))
    mag_keys = [(12, (0, 0, 0), (0, 0, 0), "BEZIER", None),
                (14, (0, 0, -0.016), (0, 0, 0), "BEZIER", None),
                (30, tuple(down * 0.55 + Vector((0.08, 0.10, 0))), (-210, 70, 25), "CONSTANT", None),
                (32, (-0.02, -0.08, -0.27), (6, -18, -10), "CUBIC", "EASE_OUT"),
                (44, (0, 0, -0.010), (0, 0, 0), "LINEAR", None),
                (47, (0, 0, 0.002), (0, 0, 0), "BEZIER", None),
                (50, (0, 0, 0), (0, 0, 0), "BEZIER", None)]
    for f, loc, rot, ip, ease in mag_keys:
        c.key("mag", f, loc=loc, rot=rot, interp=ip, easing=ease)
    Pm = rig.pose.bones["mag"].bone.head_local
    H0 = rig.pose.bones["hand_l"].bone.head_local
    Cg = px2w(492, 214) + Vector((0.012, 0.0, -0.022))
    Rg = Matrix.Rotation(math.radians(-25), 3, "Y")

    def grab(loc, rot):
        Lm, Rm = _xf(loc, rot)
        A = Rm @ Rg
        b = Pm + Rm @ (Cg - Rg @ H0 - Pm) + Lm
        return _pose_from_affine(A, b, H0)

    # left hand: off the handguard, slap up into the mag base, drop away
    c.key("hand_l", 4, loc=(0, 0, 0), rot=(0, 0, 0))
    Clip2.fingers(c, "l", 4, finger_pose("l", "rest", 0))
    Clip2.fingers(c, "l", 8, finger_pose("l", "open"))
    loc, rot = grab((0, 0, -0.05), (0, 0, 0))
    c.key("hand_l", 9, loc=loc, rot=rot)
    loc, rot = grab((0, 0, 0.004), (0, 0, 0))
    c.key("hand_l", 12, loc=loc, rot=rot)                 # slap
    loc, rot = grab((0, 0, -0.12), (0, 0, 0))
    c.key("hand_l", 18, loc=loc, rot=rot)
    loc, rot = grab(mag_keys[2][1], (0, 0, 0))
    c.key("hand_l", 30, loc=loc, rot=rot, interp="CONSTANT")
    for f, mk in ((32, mag_keys[3]), (44, mag_keys[4]), (47, mag_keys[5]), (50, mag_keys[6])):
        loc, rot = grab(mk[1], mk[2])
        c.key("hand_l", f, loc=loc, rot=rot, interp=mk[3], easing=mk[4])
    Clip2.fingers(c, "l", 28, finger_pose("l", "open"))
    Clip2.fingers(c, "l", 32, finger_pose("l", "half"))
    Clip2.fingers(c, "l", 46, finger_pose("l", "half"))
    Clip2.fingers(c, "l", 48, finger_pose("l", "open"))       # palm slap: fingers fly open
    # swipe: open palm slides back along the left flank, across the side crystal burst
    Rs = _frame_rot(HANDS["l"].dir_world((1, 0, 0)), -HANDS["l"].back,
                    Vector((1, 0, 0.12)), Vector((0, -1, 0)))
    eul = tuple(math.degrees(a) for a in Rs.to_euler("XYZ"))
    c.key("forearm_l", 50, rot=(0, 0, 0))
    for f, px in ((54, 360), (57, 450), (61, 560), (63, 610)):
        tgt = px2w(px - 70, 72, 0.052)
        c.key("hand_l", f, loc=tuple(tgt - H0), rot=eul)
        forearm_aim(c, "l", f, eul)
    c.key("forearm_l", 72, rot=(0, 0, 0))
    Clip2.fingers(c, "l", 54, finger_pose("l", "open"))
    Clip2.fingers(c, "l", 63, finger_pose("l", "open"))
    c.key("hand_l", 72, loc=(0, 0, 0.006), rot=(0, 0, 0))
    c.key("hand_l", 76, loc=(0, 0, 0), rot=(0, 0, 0))
    Clip2.fingers(c, "l", 74, finger_pose("l", "tight"))
    Clip2.fingers(c, "l", 80, finger_pose("l", "rest", 0))
    c.key("fx_ring", 54, rot=(0, 0, 0), scale=1.0)
    c.key("fx_ring", 64, rot=(300, 0, 0), scale=1.35)
    c.key("fx_ring", 72, rot=(360, 0, 0), scale=1.0)
    c.key("fx_ring", 104, rot=(360, 0, 0), scale=1.0)
    for f, v in ((14, 2.0), (18, 0.55), (44, 0.6), (47, 1.5), (52, 0.8), (57, 1.6), (63, 2.6), (69, 3.4),
                 (84, 1.0)):
        c.glow(f, v)
    for f, k in ((3, "cloth"), (8, "cloth"), (12, "pop"), (16, "whoosh_s"), (38, "mag_drop"),
                 (36, "mag_slide_in"), (47, "mag_insert"), (52, "cloth"), (55, "swipe"),
                 (69, "charge_hit"), (69, "shimmer"), (74, "grab"), (95, "trigger_touch")):
        c.event(f, k)
    c.marks = {"mag_seat": 47, "charge": 69, "pop": 13, "swipe": (54, 63)}
    return c


def make_inspect(rig):
    """The left hand lets go; the right wrist presents the left flank while the floating
    crystals rise into a halo around the barrel; the left index traces along the flank; the
    rifle flips to its right flank; the trigger finger taps the guard twice; the halo snaps
    back into place with a flare."""
    c = Clip(rig, "Vandal_Inspect", 156)
    cam, fwd, right, up = cam_frame()
    pivot = rig.pose.bones["gun"].bone.head_local
    centre = Vector(px2w(500, 95))

    def present(rot, dist, dx=0.0, dz=0.0):
        target = cam + fwd * dist + right * dx + up * dz
        R = Euler(tuple(math.radians(a) for a in rot), "XYZ").to_matrix()
        return tuple(target - (pivot + R @ (centre - pivot)))

    g = [(26, (18, -4, 34), 0.66, 0.03, -0.03),
         (40, (22, -2, 31), 0.65, 0.03, -0.025),
         (62, (24, -3, 31), 0.65, 0.03, -0.025),
         (86, (200, -2, 33), 0.67, 0.03, -0.025),
         (112, (194, -4, 30), 0.66, 0.03, -0.03)]
    for f, rot, dist, dx, dz in g:
        c.key("gun", f, loc=present(rot, dist, dx, dz), rot=rot)
    c.key("gun", 136, loc=(0, 0, 0), rot=(360, 0, 0))
    c.key("gun", 156, loc=(0, 0, 0), rot=(360, 0, 0))
    away = cam + fwd * 0.30 - up * 0.55 - right * 0.12
    # left hand: away (1-38), traces the flank (42-62), away again (66-126), home (140)
    c.key("hand_l", 1, loc=(0, 0, 0), rot=(0, 0, 0))
    Clip2.fingers(c, "l", 1, finger_pose("l", "rest", 0))
    Clip2.fingers(c, "l", 6, finger_pose("l", "open"))
    Clip2.lock(c, "hand_l", [10, 18, 26, 34, 38], _away_world(rig, "hand_l", away), aim_arm=True)
    H0 = rig.pose.bones["hand_l"].bone.head_local
    Rt = _frame_rot(HANDS["l"].dir_world((1, 0, 0)), -HANDS["l"].back,
                    Vector((1, 0, 0.15)), Vector((0, -1, 0)))
    eul = tuple(math.degrees(a) for a in Rt.to_euler("XYZ"))
    for f, px in ((42, 600), (48, 520), (55, 420), (62, 330)):
        tgt = px2w(px - 80, 70, 0.058)          # palm beside the flank, index reaching forward
        c.key("hand_l", f, loc=tuple(tgt - H0), rot=eul)
        forearm_aim(c, "l", f, eul)
    Clip2.fingers(c, "l", 40, finger_pose("l", "point"))
    Clip2.fingers(c, "l", 62, finger_pose("l", "point"))
    Clip2.fingers(c, "l", 68, finger_pose("l", "open"))
    Clip2.lock(c, "hand_l", [68, 80, 92, 104, 116, 126], _away_world(rig, "hand_l", away), aim_arm=True)
    c.key("hand_l", 140, loc=(0, 0, 0), rot=(0, 0, 0))
    c.key("forearm_l", 140, rot=(0, 0, 0))
    Clip2.fingers(c, "l", 134, finger_pose("l", "open"))
    Clip2.fingers(c, "l", 141, finger_pose("l", "tight"))
    Clip2.fingers(c, "l", 146, finger_pose("l", "rest", 0))
    # right index: off the trigger; two taps on the guard while the right flank is shown
    Clip2.fingers(c, "r", 4, finger_pose("r", "off"), digits=("index",))
    for f, pose in ((92, "off"), (95, "tap"), (98, "off"), (101, "tap"), (104, "off"), (140, "off")):
        Clip2.fingers(c, "r", f, finger_pose("r", pose), digits=("index",))
    Clip2.fingers(c, "r", 148, finger_pose("r", "rest", 0), digits=("index",))
    # halo
    c.key("fx_ring", 20, rot=(0, 0, 0), scale=1.0)
    c.key("fx_ring", 40, rot=(150, 0, 0), scale=1.75)
    c.key("fx_ring", 86, rot=(420, 0, 0), scale=1.75)
    c.key("fx_ring", 118, rot=(600, 0, 0), scale=1.75)
    c.key("fx_ring", 130, rot=(720, 0, 0), scale=0.92)
    c.key("fx_ring", 136, rot=(720, 0, 0), scale=1.0)
    c.key("fx_ring", 156, rot=(720, 0, 0), scale=1.0)
    for f, v in ((26, 1.3), (40, 2.0), (86, 2.4), (118, 1.8), (130, 3.6), (142, 1.0)):
        c.glow(f, v)
    for f, k in ((2, "cloth"), (5, "whoosh"), (24, "shimmer"), (44, "cloth"), (64, "whoosh"), (95, "tap"),
                 (101, "tap"), (114, "whoosh"), (129, "lock"), (136, "grab"), (147, "trigger_touch")):
        c.event(f, k)
    c.marks = {"flare": 129}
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
    _bone_child(ob, rig, "gun", piv["flash"] + Vector((0.03, 0, 0)))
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


VIEW_CAM = dict(loc=(-0.24, 0.30, 0.10), look=(0.7, -0.20, -0.14), lens=20)


def build_camera(coll, scene):
    cd = bpy.data.cameras.new("ViewModelCam")
    cd.lens = VIEW_CAM["lens"]
    cd.clip_start = 0.01
    cam = bpy.data.objects.new("ViewModelCam", cd)
    coll.objects.link(cam)
    cam.location = VIEW_CAM["loc"]
    cam.rotation_euler = (Vector(VIEW_CAM["look"]) - Vector(VIEW_CAM["loc"])).to_track_quat("-Z", "Y").to_euler()
    cd.dof.use_dof = True
    cd.dof.focus_distance = 0.55          # the gun stays sharp, the hall falls off softly
    cd.dof.aperture_fstop = 5.6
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
        for attr, val in (("use_raytracing", True), ("use_shadows", True), ("use_gtao", True),
                          ("volumetric_end", 60.0), ("volumetric_tile_size", "8"), ("volumetric_samples", 64),
                          ("use_volumetric_shadows", True), ("volumetric_light_clamp", 0.0)):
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
#  Showcase extras: camera rig, firing-range hall, lights, particle VFX
# ----------------------------------------------------------------------------

def to_global(timeline, clips, key, f30, nth=0):
    """Scene frame of a clip-local (30 fps) frame, for the nth time that clip plays."""
    hits = [(a, b) for k, a, b in timeline if k == key]
    a, _ = hits[nth]
    return a + F(f30) - 1


def _parent_keep(ob, parent):
    ob.parent = parent
    ob.matrix_parent_inverse = parent.matrix_world.inverted()


def build_camera_rig(scene, cam, rig, timeline, clips):
    """The camera and the whole gun rig hang off one empty at the eye: recoil kick and
    handheld sway move the world, the way a first-person view does."""
    eye = bpy.data.objects.new("CamRig", None)
    cam.users_collection[0].objects.link(eye)
    eye.location = cam.location
    eye.rotation_mode = "XYZ"
    bpy.context.view_layer.update()
    _parent_keep(cam, eye)
    _parent_keep(rig, eye)
    _, fwd, right, up = cam_frame()

    def pitch_yaw(p_deg, y_deg):
        R = Matrix.Rotation(math.radians(p_deg), 3, right) @ Matrix.Rotation(math.radians(y_deg), 3, up)
        return R.to_euler("XYZ")

    keys = {1: (0, 0)}
    shoot = clips["shoot"]
    for k, f in enumerate(shoot.shots):
        g = to_global(timeline, clips, "shoot", f)
        climb = 0.9 * (1 - math.exp(-k / 4.0))
        keys[g] = (climb + 0.35, 0.15 * math.sin(k))
        keys[g + F(3) - 2] = (climb + 0.1, 0.1 * math.sin(k))
    g_end = to_global(timeline, clips, "shoot", shoot.shots[-1])
    keys[g_end + F(8)] = (-0.08, 0)
    keys[g_end + F(22)] = (0, 0)
    for key, f30, amp in (("reload", 47, 0.25), ("reload", 64, 0.45), ("equip", 14, -0.3)):
        g = to_global(timeline, clips, key, f30)
        keys[g - 1] = keys.get(g - 1, (0, 0))
        keys[g + 2] = (amp, 0)
        keys[g + F(9)] = (0, 0)
    for f in sorted(keys):
        eye.rotation_euler = pitch_yaw(*keys[f])
        eye.keyframe_insert("rotation_euler", frame=f)
    # slow handheld sway on top
    for fc in _fcurves(eye):
        n = fc.modifiers.new("NOISE")
        n.scale = 70 * TS
        n.strength = 0.006
        n.phase = 3.7 * fc.array_index
    return eye


def _mat_emit(name, color, strength):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    N, L = m.node_tree.nodes, m.node_tree.links
    N.remove(N["Principled BSDF"])
    em = N.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (*color, 1)
    em.inputs["Strength"].default_value = strength
    L.new(em.outputs[0], N["Material Output"].inputs["Surface"])
    return m


def _mat_surface(name, color, rough, metal=0.0, grid=None, grid_color=(0.3, 0.15, 1.0), grid_strength=2.0):
    """Principled surface; optional emissive grid lines every `grid` metres (object space)."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    N, L = m.node_tree.nodes, m.node_tree.links
    p = N["Principled BSDF"]
    p.inputs["Base Color"].default_value = (*color, 1)
    p.inputs["Roughness"].default_value = rough
    p.inputs["Metallic"].default_value = metal
    if grid:
        tc = N.new("ShaderNodeTexCoord")
        sc = N.new("ShaderNodeVectorMath")
        sc.operation = "SCALE"
        sc.inputs[3].default_value = 1.0 / grid
        L.new(tc.outputs["Object"], sc.inputs[0])
        fr = N.new("ShaderNodeVectorMath")
        fr.operation = "FRACTION"
        L.new(sc.outputs[0], fr.inputs[0])
        sep = N.new("ShaderNodeSeparateXYZ")
        L.new(fr.outputs[0], sep.inputs[0])
        lines = []
        for axis in ("X", "Y"):
            d = N.new("ShaderNodeMath")
            d.operation = "PINGPONG"
            d.inputs[1].default_value = 0.5
            L.new(sep.outputs[axis], d.inputs[0])
            t = N.new("ShaderNodeMath")
            t.operation = "LESS_THAN"
            t.inputs[1].default_value = 0.006
            L.new(d.outputs[0], t.inputs[0])
            lines.append(t)
        mx = N.new("ShaderNodeMath")
        mx.operation = "MAXIMUM"
        L.new(lines[0].outputs[0], mx.inputs[0])
        L.new(lines[1].outputs[0], mx.inputs[1])
        ms = N.new("ShaderNodeMath")
        ms.operation = "MULTIPLY"
        ms.inputs[1].default_value = grid_strength
        L.new(mx.outputs[0], ms.inputs[0])
        p.inputs["Emission Color"].default_value = (*grid_color, 1)
        L.new(ms.outputs[0], p.inputs["Emission Strength"])
    return m


def _box(coll, name, size, loc, mat, parent):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    ob.location = loc
    ob.parent = parent
    return ob


def _crystal_obj(coll, name, length, radius, mat, loc=(0, 0, -60), sides=4, parent=None, forward=False):
    V, Fc = [], []
    crystal(V, Fc, Vector((0 if forward else -length * 0.5, 0, 0)), (1, 0, 0), length, radius, sides=sides,
            mid=0.12 if forward else 0.4, rng=random.Random(len(name)))
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in V], [], Fc)
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    ob.location = loc
    if parent:
        ob.parent = parent
    return ob


EYE_HEIGHT = 1.65


def build_environment(scene):
    """An original stylised firing-range hall, aligned with the view direction."""
    coll = bpy.data.collections.new("Environment")
    scene.collection.children.link(coll)
    cam, fwd, right, up = cam_frame()
    yaw = math.atan2(fwd.y, fwd.x)
    root = bpy.data.objects.new("Env", None)
    coll.objects.link(root)
    root.location = (cam.x, cam.y, cam.z - EYE_HEIGHT)          # floor under the eye
    root.rotation_euler = (0, 0, yaw)
    floor_m = _mat_surface("Env_Floor", (0.016, 0.015, 0.021), 0.18, 0.2, grid=2.0, grid_strength=0.7)
    wall_m = _mat_surface("Env_Wall", (0.030, 0.028, 0.040), 0.55, 0.1, grid=1.5,
                          grid_color=(0.25, 0.2, 0.5), grid_strength=0.35)
    dark_m = _mat_surface("Env_Dark", (0.012, 0.011, 0.016), 0.4, 0.4)
    trim_m = _mat_emit("Env_Trim", (0.40, 0.20, 1.0), 2.5)
    lamp_m = _mat_emit("Env_Lamp", (0.85, 0.82, 1.0), 4.0)
    sign_m = _mat_emit("Env_Sign", (0.50, 0.30, 1.0), 8.0)
    target_m = _mat_surface("Env_Target", (0.10, 0.10, 0.12), 0.5, 0.3)
    L, W, H = 60.0, 12.0, 4.8
    _box(coll, "Floor", (L, W, 0.2), (L / 2 - 4, 0, -0.1), floor_m, root)
    _box(coll, "Ceiling", (L, W, 0.2), (L / 2 - 4, 0, H + 0.1), dark_m, root)
    for sgn in (-1, 1):
        _box(coll, f"Wall{sgn}", (L, 0.3, H), (L / 2 - 4, sgn * W / 2, H / 2), wall_m, root)
        _box(coll, f"LampStrip{sgn}", (L - 6, 0.12, 0.06), (L / 2 - 2, sgn * 2.6, H - 0.05), lamp_m, root)
        _box(coll, f"FloorTrim{sgn}", (L, 0.05, 0.04), (L / 2 - 4, sgn * (W / 2 - 0.16), 0.03), trim_m, root)
        for i, x in enumerate(range(4, 52, 6)):
            _box(coll, f"Pillar{sgn}_{i}", (0.9, 0.9, H), (x, sgn * 4.6, H / 2), dark_m, root)
            for cy in (-0.46, 0.46):
                _box(coll, f"PillarTrim{sgn}_{i}_{cy}", (0.04, 0.04, H * 0.7),
                     (x - 0.46, sgn * 4.6 + cy, H * 0.4), trim_m, root)
            _box(coll, f"WallStrip{sgn}_{i}", (0.10, 0.06, 2.6), (x + 3, sgn * (W / 2 - 0.16), 1.9), trim_m, root)
    _box(coll, "BackWall", (0.3, W, H), (L - 4, 0, H / 2), wall_m, root)
    sign = _crystal_obj(coll, "BackSign", 2.4, 0.9, sign_m, loc=(L - 4.3, 0, 2.6), sides=4)
    sign.parent = root
    sign.rotation_euler = (0, math.radians(90), 0)
    rng = random.Random(9)
    for i, (x, y) in enumerate(((14, -1.6), (19, 1.4), (25, -0.2), (31, 2.2), (37, -2.4))):
        _box(coll, f"TargetPost{i}", (0.08, 0.08, 1.1), (x, y, 0.55), dark_m, root)
        _box(coll, f"Target{i}", (0.06, 0.7, 1.0), (x, y, 1.45), target_m, root)
        ring = _crystal_obj(coll, f"TargetMark{i}", 0.34, 0.14, trim_m, loc=(x - 0.05, y, 1.5), sides=4)
        ring.parent = root
        ring.rotation_euler = (0, math.radians(90), rng.uniform(0, 0.5))
    # haze
    fog_m = bpy.data.materials.new("Env_Haze")
    fog_m.use_nodes = True
    N, Lk = fog_m.node_tree.nodes, fog_m.node_tree.links
    N.remove(N["Principled BSDF"])
    vol = N.new("ShaderNodeVolumePrincipled")
    vol.inputs["Color"].default_value = (0.75, 0.72, 0.9, 1)
    vol.inputs["Density"].default_value = 0.008
    vol.inputs["Anisotropy"].default_value = 0.35
    Lk.new(vol.outputs[0], N["Material Output"].inputs["Volume"])
    _box(coll, "Haze", (L, W - 0.4, H - 0.1), (L / 2 - 4, 0, H / 2), fog_m, root)
    # hall lights: area lights under the lamp strips, a purple glow at the back
    lights = []
    for x in (2, 10, 18, 28, 40):
        for sgn in (-1, 1):
            ld = bpy.data.lights.new(f"HallLamp{x}{sgn}", "AREA")
            ld.shape, ld.size, ld.size_y = "RECTANGLE", 4.0, 0.3
            ld.energy = 70
            ld.color = (0.86, 0.84, 1.0)
            ob = bpy.data.objects.new(ld.name, ld)
            coll.objects.link(ob)
            ob.parent = root
            ob.location = (x, sgn * 2.6, H - 0.15)
            lights.append(ob)
    ld = bpy.data.lights.new("BackGlow", "POINT")
    ld.energy, ld.color, ld.shadow_soft_size = 600, (0.5, 0.3, 1.0), 1.0
    ob = bpy.data.objects.new("BackGlow", ld)
    coll.objects.link(ob)
    ob.parent = root
    ob.location = (L - 6, 0, 2.6)
    return root


def _bone_child(ob, rig, bone, world_loc):
    """Parent to a bone so the object sits at world_loc when the rig is in its rest pose
    (independent of whatever frame/pose is current while building)."""
    ob.location = world_loc
    ob.parent = rig
    ob.parent_type = "BONE"
    ob.parent_bone = bone
    b = rig.data.bones[bone]
    ob.matrix_parent_inverse = (b.matrix_local @ Matrix.Translation((0, b.length, 0))).inverted()


def build_gun_lights(coll, rig, piv):
    """Crystal glow lights that pulse with the rig's glow property."""
    specs = [("CrystalLight_Top", px2w(600, 45, 0.05), 0.35), ("CrystalLight_Stock", px2w(880, 100, 0.05), 0.25),
             ("CrystalLight_Mag", px2w(490, 190, 0.04), 0.15)]
    for name, loc, base in specs:
        ld = bpy.data.lights.new(name, "POINT")
        ld.color = (0.45, 0.25, 1.0)
        ld.shadow_soft_size = 0.02
        ob = bpy.data.objects.new(name, ld)
        coll.objects.link(ob)
        _bone_child(ob, rig, "mag" if "Mag" in name else "gun", loc)
        drv = ld.driver_add("energy").driver
        drv.type = "SCRIPTED"
        v = drv.variables.new()
        v.name = "g"
        v.type = "SINGLE_PROP"
        v.targets[0].id_type = "OBJECT"
        v.targets[0].id = rig
        v.targets[0].data_path = '["glow"]'
        drv.expression = f"g*{base}"


def _particles(emitter, name, count, start, end, life, inst, size, size_rand=0.5, vel=(0, 0, 0),
               vel_rand=0.0, normal=0.0, grav=1.0, damp=0.0, life_rand=0.5, spin=0.0, emit_from="VERT",
               brownian=0.0, align_vel=True, seed=0):
    mod = emitter.modifiers.new(name, "PARTICLE_SYSTEM")
    ps = mod.particle_system
    ps.seed = seed
    st = ps.settings
    st.name = name
    st.count = count
    st.frame_end = max(end, start)          # set end first: start may not pass end
    st.frame_start = start
    st.frame_end = max(end, start)
    st.lifetime, st.lifetime_random = life, life_rand
    st.emit_from = emit_from
    st.use_emit_random = True
    st.normal_factor = normal
    st.object_align_factor = vel
    st.factor_random = vel_rand
    st.effector_weights.gravity = grav
    st.damping = damp
    st.brownian_factor = brownian
    st.render_type = "OBJECT"
    st.instance_object = inst
    st.particle_size = size
    st.size_random = size_rand
    st.use_rotations = True
    st.rotation_mode = "VEL" if align_vel else "GLOB_X"
    if spin:
        st.angular_velocity_mode = "RAND"
        st.angular_velocity_factor = spin
    emitter.show_instancer_for_render = False
    emitter.show_instancer_for_viewport = False
    return ps


def _emitter(coll, name, radius=0.004):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=1, radius=radius)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    return ob


def build_vfx(scene, rig, piv, timeline, clips, end):
    coll = bpy.data.collections.new("VFX")
    scene.collection.children.link(coll)
    assets = bpy.data.collections.new("VFX_Assets")
    coll.children.link(assets)
    spark_m = _mat_emit("VFX_Spark", (0.78, 0.62, 1.0), 28.0)
    tracer_m = _mat_emit("VFX_Tracer", (0.70, 0.55, 1.0), 40.0)
    dust_m = _mat_emit("VFX_Dust", (0.55, 0.35, 1.0), 12.0)
    mote_m = _mat_emit("VFX_Mote", (0.65, 0.55, 1.0), 2.5)
    casing_m = bpy.data.materials.new("VFX_Casing")
    casing_m.use_nodes = True
    pc = casing_m.node_tree.nodes["Principled BSDF"]
    pc.inputs["Base Color"].default_value = (0.35, 0.22, 0.8, 1)
    pc.inputs["Metallic"].default_value = 0.3
    pc.inputs["Roughness"].default_value = 0.15
    pc.inputs["Emission Color"].default_value = (0.45, 0.25, 1.0, 1)
    pc.inputs["Emission Strength"].default_value = 3.0
    spark = _crystal_obj(assets, "VFX_SparkShard", 0.030, 0.0025, spark_m)
    tracer = _crystal_obj(assets, "VFX_TracerStreak", 1.6, 0.009, tracer_m, sides=6)
    dust = _crystal_obj(assets, "VFX_DustShard", 0.010, 0.0025, dust_m)
    mote = _crystal_obj(assets, "VFX_Mote", 0.006, 0.0022, mote_m)
    casing = _crystal_obj(assets, "VFX_CrystalCasing", 0.028, 0.0055, casing_m, sides=6)
    shoot = clips["shoot"]
    g0 = to_global(timeline, clips, "shoot", shoot.shots[0])
    g1 = to_global(timeline, clips, "shoot", shoot.shots[-1])
    step = (g1 - g0) / (len(shoot.shots) - 1)
    span = step * len(shoot.shots)
    muzzle = piv["flash"] + Vector((0.01, 0, 0))
    # muzzle sparks: a cone of crystal shards forward
    e = _emitter(coll, "Emit_MuzzleSparks")
    _bone_child(e, rig, "gun", muzzle)
    _particles(e, "MuzzleSparks", 26 * len(shoot.shots), g0, g0 + span, int(7 * TS), spark, 1.0, 0.6,
               vel=(5.0, 0, 0), vel_rand=2.6, grav=0.4, damp=0.1, life_rand=0.7, seed=1)
    # tracers: one keyed streak per shot, from the muzzle's real position at that frame
    cam, fwd, right, up = cam_frame()
    aim = cam + fwd * 40.0
    scene.frame_set(g0)
    for k, f30 in enumerate(shoot.shots):
        g = to_global(timeline, clips, "shoot", f30)
        scene.frame_set(g)
        pb = rig.pose.bones["flash"]
        m0 = rig.matrix_world @ pb.head
        cam_w = scene.camera.matrix_world.translation
        cam_f = -(scene.camera.matrix_world.to_3x3() @ Vector((0, 0, 1)))
        tgt = cam_w + cam_f * 40.0
        d = (tgt - m0).normalized()
        ob = _crystal_obj(coll, f"Tracer_{k:02d}", 1.4, 0.007, tracer_m, sides=6, forward=True)
        ob.rotation_euler = d.to_track_quat("X", "Z").to_euler()
        speed = 70.0 / FPS
        for fr, pos, sc in ((g - 1, m0, 0.0), (g, m0, 1.0), (g + 7, m0 + d * speed * 7, 1.0),
                            (g + 8, m0 + d * speed * 8, 0.0)):
            ob.location = pos
            ob.scale = (sc, sc, sc)
            ob.keyframe_insert("location", frame=fr)
            ob.keyframe_insert("scale", frame=fr)
        for fc in _fcurves(ob):
            for kp in fc.keyframe_points:
                kp.interpolation = "CONSTANT" if fc.data_path == "scale" else "LINEAR"
    scene.frame_set(1)
    # crystal casings ejected to the right, spinning, falling
    port = px2w(600, 70, -0.026)
    e = _emitter(coll, "Emit_Casings", 0.002)
    _bone_child(e, rig, "gun", port)
    _particles(e, "Casings", len(shoot.shots), g0, g0 + span, int(70 * TS), casing, 1.0, 0.2,
               vel=(-0.3, -1.3, 1.9), vel_rand=0.3, grav=1.0, life_rand=0.1, spin=18.0, align_vel=False, seed=3)
    # reload: dust when the mag seats, burst of shards on the crystal charge
    r = clips["reload"]
    gs = to_global(timeline, clips, "reload", r.marks["mag_seat"])
    e = _emitter(coll, "Emit_MagDust", 0.012)
    _bone_child(e, rig, "gun", px2w(540, 112, 0.0))
    _particles(e, "MagDust", 45, gs, gs + 1, int(20 * TS), dust, 1.0, 0.7, normal=0.7, vel_rand=0.5,
               grav=0.25, damp=0.15, emit_from="FACE", seed=4)
    for key, f30, name, count in (("reload", r.marks["charge"], "ChargeBurst", 90),
                                  ("equip", clips["equip"].marks["ignite"], "IgniteBurst", 70),
                                  ("inspect", clips["inspect"].marks["flare"], "FlareBurst", 60),
                                  ("shoot", clips["shoot"].marks["vent"], "VentBurst", 80),
                                  ("reload", r.marks["pop"], "PopBurst", 45)):
        gc = to_global(timeline, clips, key, f30)
        e = _emitter(coll, f"Emit_{name}", 0.03)
        _bone_child(e, rig, "gun", px2w(600, 55, 0.0))
        _particles(e, name, count, gc, gc + 2, int(26 * TS), dust, 1.0, 0.7, normal=1.1, vel_rand=0.6,
                   grav=0.0, damp=0.25, emit_from="FACE", seed=5)
    # reload swipe: sparkles trail the left hand as it sweeps over the crystals
    a_, b_ = r.marks["swipe"]
    e = _emitter(coll, "Emit_SwipeTrail", 0.02)
    _bone_child(e, rig, "hand_l", rig.data.bones["hand_l"].head_local.copy())
    _particles(e, "SwipeTrail", 140, to_global(timeline, clips, "reload", a_),
               to_global(timeline, clips, "reload", b_), int(18 * TS), mote, 1.6, 0.6, vel_rand=0.05,
               grav=0.0, damp=0.5, emit_from="FACE", align_vel=False, seed=8)
    # inspect: sparkle trails behind the floating crystals
    ga, gb = [(a, b) for k, a, b in timeline if k == "inspect"][0]
    for b in ("fx1", "fx2", "fx3"):
        e = _emitter(coll, f"Emit_Trail_{b}", 0.004)
        _bone_child(e, rig, b, piv[b])
        _particles(e, f"Trail_{b}", 160, ga + F(55), gb - F(12), int(24 * TS), mote, 1.3, 0.6, vel_rand=0.04,
                   grav=0.0, damp=0.5, emit_from="FACE", align_vel=False, seed=6)
    # ambient motes drifting in the air in front of the camera
    me = bpy.data.meshes.new("MoteVolume")
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(3.5, 2.6, 1.6), verts=bm.verts)
    bm.to_mesh(me)
    bm.free()
    mv = bpy.data.objects.new("Emit_Motes", me)
    coll.objects.link(mv)
    mv.location = cam + fwd * 2.2
    mv.rotation_euler = (0, 0, math.atan2(fwd.y, fwd.x))
    _particles(mv, "Motes", 200, -int(120 * TS), -int(119 * TS), end + int(200 * TS), mote, 1.0, 0.7,
               grav=0.0, brownian=0.015, damp=0.6, emit_from="VOLUME", life_rand=0.0, align_vel=False, seed=7)
    return coll

# ----------------------------------------------------------------------------
#  Sound (numpy)
# ----------------------------------------------------------------------------

def synth_audio(events, n_frames, path):
    """Procedural sound design (numpy only): layered gunshots with a crystal ring, casing
    tinkles, reload foley, crystal charge/ignite sweeps, cloth, room tone, and a generated
    room reverb applied by FFT convolution."""
    import numpy as np
    rng = np.random.default_rng(3)
    n = int((n_frames / FPS + 0.1) * SR)
    L = np.zeros(n)
    R = np.zeros(n)

    def t_(dur):
        return np.arange(int(dur * SR)) / SR

    def noise(dur):
        return rng.standard_normal(int(dur * SR))

    def band(x, lo, hi, order=4):
        X = np.fft.rfft(x)
        f = np.fft.rfftfreq(len(x), 1 / SR) + 1e-6
        g = 1.0 / np.sqrt(1 + (lo / f) ** (2 * order)) / np.sqrt(1 + (f / hi) ** (2 * order))
        return np.fft.irfft(X * g, n=len(x))

    def sweep(f0, f1, dur, shape=1.0):
        t = t_(dur)
        f = f0 + (f1 - f0) * (t / dur) ** shape
        return np.sin(2 * np.pi * np.cumsum(f) / SR)

    def place(sig, start_s, pan=0.0, gain=1.0):
        i = int(max(start_s, 0) * SR)
        if i >= n:
            return
        j = min(n, i + len(sig))
        s_ = sig[: j - i] * gain
        L[i:j] += s_ * math.cos((pan + 1) * math.pi / 4)
        R[i:j] += s_ * math.sin((pan + 1) * math.pi / 4)

    def shot():
        t = t_(0.7)
        click = band(noise(0.7), 3000, 14000) * np.exp(-t / 0.0015) * 1.3
        crack = band(noise(0.7), 1500, 9000) * np.exp(-t / 0.013) * 1.1
        body = band(noise(0.7), 110, 1500) * np.exp(-t / 0.055) * 2.2
        f = 38 + 85 * np.exp(-t / 0.022)
        sub = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.12) * 1.5
        ring = sum(np.sin(2 * np.pi * fr * t + ph) * a * np.exp(-t / tau)
                   for fr, a, tau, ph in ((1870, 0.13, 0.38, 0.0), (2960, 0.10, 0.30, 1.0),
                                          (4210, 0.07, 0.22, 2.0), (5630, 0.05, 0.16, 0.5)))
        mech = np.where(t > 0.032, band(noise(0.7), 700, 4500) * np.exp(-np.maximum(t - 0.032, 0) / 0.007), 0) * 0.45
        return np.tanh((click + crack + body + sub + ring + mech) * 0.9)

    def tink():
        out = np.zeros(int(0.35 * SR))
        for k, (dt, a) in enumerate(((0.0, 1.0), (0.11, 0.45), (0.19, 0.22), (0.24, 0.1))):
            t = t_(0.12)
            s_ = sum(np.sin(2 * np.pi * fr * t) / (1 + i) for i, fr in enumerate(rng.uniform(3500, 8200, 3)))
            s_ *= np.exp(-t / rng.uniform(0.03, 0.07)) * a
            i0 = int(dt * SR)
            out[i0:i0 + len(s_)] += s_[: len(out) - i0]
        return out * 0.5

    def click(dur=0.02, lo=1200, hi=9000, g=1.0, tau=None):
        t = t_(dur)
        return band(noise(dur), lo, hi) * np.exp(-t / (tau or dur / 5)) * g

    def mix(*sigs):
        out = np.zeros(max(len(x) for x in sigs))
        for x in sigs:
            out[:len(x)] += x
        return out

    def thunk(freq=170, dur=0.08, g=1.0):
        t = t_(dur)
        return np.sin(2 * np.pi * freq * t) * np.exp(-t / (dur / 4)) * g

    def cloth(dur=0.35, g=0.25):
        t = t_(dur)
        env = np.sin(np.pi * np.clip(t / dur, 0, 1)) ** 1.5
        wob = 0.6 + 0.4 * band(rng.standard_normal(len(t)), 4, 30)
        return band(noise(dur), 300, 3500) * env * wob * g

    def whoosh(dur=0.45, g=0.3, lo=180, hi=1800):
        t = t_(dur)
        env = np.sin(np.pi * np.clip(t / dur, 0, 1)) ** 2
        return band(noise(dur), lo, hi) * env * g * 2.0

    def shimmer(dur=1.4, g=0.2):
        t = t_(dur)
        out = np.zeros_like(t)
        for k, fr in enumerate(np.sort(rng.uniform(1900, 7000, 10))):
            trem = 1 + 0.3 * np.sin(2 * np.pi * rng.uniform(4, 9) * t)
            out += np.sin(2 * np.pi * fr * t + rng.uniform(0, 6)) * np.exp(-t / rng.uniform(0.25, 0.9)) * trem / (1 + 0.3 * k)
        return out * (1 - np.exp(-t / 0.008)) * g / 3

    def charge_up(dur=0.3, g=0.35):
        t = t_(dur)
        env = (t / dur) ** 2
        tone = sweep(500, 2600, dur, 1.5) * 0.5 + sweep(750, 3900, dur, 1.5) * 0.3
        return (tone + band(noise(dur), 1500, 7000) * 0.4) * env * g

    def charge_hit(g=0.8):
        t = t_(0.6)
        f = 45 + 60 * np.exp(-t / 0.03)
        sub = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.18)
        return (sub + band(noise(0.6), 900, 8000)[: len(t)] * np.exp(-t / 0.02) * 0.8) * g

    shot_s = shot()
    shot_times = []
    for frame, kind in sorted(events):
        s_ = (frame - 1) / FPS
        if kind == "shot":
            place(shot_s * rng.uniform(0.92, 1.05), s_, pan=0.18, gain=0.5)
            shot_times.append(s_)
        elif kind == "trigger_reset":
            place(click(0.015, 2000, 9000, 0.25), s_, 0.2)
        elif kind == "cloth":
            place(cloth(rng.uniform(0.25, 0.45)), s_, rng.uniform(-0.4, 0.4), 0.8)
        elif kind == "grab":
            place(cloth(0.15, 0.3), s_, -0.3)
            place(click(0.02, 600, 4000, 0.35), s_ + 0.05, -0.3)
        elif kind == "mag_release":
            place(click(0.02, 1500, 9000, 0.7), s_, 0.1)
            place(click(0.05, 400, 3000, 0.4, tau=0.012), s_ + 0.025, 0.1)
        elif kind == "mag_slide":
            t = t_(0.22)
            place(band(noise(0.22), 900, 6000) * np.sin(np.pi * t / 0.22) * (0.7 + 0.3 * np.sin(2 * np.pi * 55 * t)),
                  s_, 0.0, 0.35)
        elif kind == "mag_drop":
            place(mix(thunk(120, 0.15, 0.5), click(0.04, 300, 2500, 0.4, tau=0.01)), s_, -0.5, 0.35)
            place(tink() * 0.4, s_ + 0.12, -0.5)
        elif kind == "mag_slide_in":
            t = t_(0.18)
            place(band(noise(0.18), 700, 5000) * (t / 0.18) ** 1.5, s_, 0.0, 0.35)
        elif kind == "mag_insert":
            place(mix(click(0.025, 500, 6000, 1.0), thunk(190, 0.07, 0.8)), s_, 0.05)
            place(click(0.02, 1500, 9000, 0.7), s_ + 0.045, 0.05)
        elif kind == "bolt_pull":
            for i in range(5):
                place(click(0.012, 1500, 9000, 0.3), s_ + i * 0.022, 0.3)
        elif kind == "charge_up":
            place(charge_up(), s_, 0.0)
        elif kind in ("charge_hit", "bolt_release"):
            place(charge_hit(), s_, 0.0, 0.7)
            place(click(0.03, 400, 5000, 0.9), s_, 0.1)
        elif kind == "shimmer":
            place(shimmer(), s_, 0.0)
        elif kind == "ignite":
            place(charge_up(0.35, 0.3), s_ - 0.3, 0.0)
            place(charge_hit(0.5), s_, 0.0)
            place(shimmer(1.6, 0.25), s_, 0.0)
        elif kind == "whoosh":
            place(whoosh(0.5, 0.28), s_, -0.1)
        elif kind == "whoosh_s":
            place(whoosh(0.3, 0.18, 250, 2500), s_, 0.1)
        elif kind == "catch":
            place(mix(thunk(140, 0.09, 0.7), click(0.03, 400, 4000, 0.5, tau=0.008)), s_, 0.25)
            place(cloth(0.14, 0.35), s_, 0.25)
        elif kind == "trigger_touch":
            place(click(0.01, 2500, 9000, 0.18), s_, 0.25)
        elif kind == "vent":
            t = t_(1.0)
            hiss = band(noise(1.0), 2500, 9500) * np.minimum(t / 0.03, 1) * np.exp(-t / 0.4) * 0.4
            place(hiss, s_, 0.0)
            place(shimmer(1.3, 0.22), s_ + 0.05, 0.0)
            place(whoosh(0.5, 0.18, 120, 900), s_, 0.0)
        elif kind == "pop":
            place(charge_hit(0.45), s_, -0.1)
            place(click(0.02, 1500, 9000, 0.8), s_, -0.1)
            place(tink() * 0.6, s_ + 0.02, -0.2)
        elif kind == "swipe":
            place(cloth(0.35, 0.32), s_, 0.0)
            place(charge_up(0.32, 0.28), s_ + 0.05, 0.0)
        elif kind == "tap":
            place(mix(click(0.012, 1500, 8000, 0.4), thunk(1800, 0.03, 0.12)), s_, 0.25)
        elif kind == "lock":
            place(mix(click(0.03, 500, 5000, 0.8), thunk(150, 0.08, 0.6)), s_, 0.0)
            place(shimmer(1.1, 0.22), s_, 0.0)
        elif kind == "settle":
            place(mix(click(0.03, 500, 5000, 0.6), thunk(160, 0.06, 0.4)), s_, 0.15)
            place(shimmer(0.8, 0.08), s_, 0.0)
    # crystal casings landing on the floor ~0.75 s after each shot
    for st in shot_times:
        place(tink(), st + rng.uniform(0.70, 0.88), rng.uniform(0.35, 0.8), 0.3)
    # room tone + crystal hum
    t = np.arange(n) / SR
    tone = band(rng.standard_normal(n), 40, 350) * 0.012
    hum = (np.sin(2 * np.pi * 55 * t) * 0.012 + np.sin(2 * np.pi * 110.3 * t) * 0.007) * (0.8 + 0.2 * np.sin(2 * np.pi * 0.25 * t))
    L += tone + hum
    R += np.roll(tone, 997) + hum
    # room reverb: stereo decaying noise IR with a few early reflections, FFT convolution
    ir_len = int(1.4 * SR)
    ti = np.arange(ir_len) / SR
    irs = []
    for ch in range(2):
        ir = band(rng.standard_normal(ir_len), 150, 6500) * np.exp(-ti / 0.32)
        for d, a in ((0.013, 0.6), (0.021, 0.45), (0.034, 0.35), (0.047, 0.25)):
            ir[int((d + 0.002 * ch) * SR)] += a * 8
        irs.append(ir / np.sqrt(np.sum(ir ** 2)))
    size = 1 << int(np.ceil(np.log2(n + ir_len)))
    wet = [np.fft.irfft(np.fft.rfft(x, size) * np.fft.rfft(ir, size), size)[:n] for x, ir in zip((L, R), irs)]
    L = L + 0.28 * wet[0]
    R = R + 0.28 * wet[1]
    mx = max(np.abs(L).max(), np.abs(R).max(), 1e-9)
    L, R = np.tanh(L / mx * 1.3) * 0.9, np.tanh(R / mx * 1.3) * 0.9
    fade = int(0.6 * SR)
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
    trigger_setup()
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
    build_trigger(coll, rig, {"trigger": trigger_material()})
    global HANDS, FINGER_BONES
    hand_obs, HANDS, FINGER_BONES = build_hands(coll, rig, hand_materials(), body)
    for side in FINGER_BONES.values():
        for digit in DIGITS:
            for nm in side[digit]:
                CHANNELS[nm] = ("rotation_euler",)
        CHANNELS[side["forearm"]] = ("rotation_euler",)
    add_bob_drivers(rig)
    clips, timeline, sfx, end = build_animation(rig)
    build_world(scene)
    build_lights(lights, rig, piv)
    build_gun_lights(lights, rig, piv)
    cam = build_camera(coll, scene)
    build_camera_rig(scene, cam, rig, timeline, clips)
    build_environment(scene)
    build_vfx(scene, rig, piv, timeline, clips, end)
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
                              export_animation_mode="ACTIONS", export_force_sampling=True, export_apply=True)
    log("wrote", path)


if __name__ == "__main__":
    main()
