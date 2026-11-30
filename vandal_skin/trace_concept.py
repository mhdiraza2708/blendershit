"""
Trace the concept sheet (ref/concept.png) into data the Blender script builds from.

    pip install opencv-python-headless scipy numpy
    python trace_concept.py            # writes ref/trace.json + ref/*.png

What it extracts, all in the side view's pixel frame:
  * the gun's silhouette (side view), cut into parts: body, magazine, floating shards
  * a triangulation of each part whose edges follow the painted facet lines
  * per-vertex depth: a faceted bevel inwards from the outline, capped by the
    half-width the top view shows at that point along the gun
  * albedo + glow textures: the side view for the left flank and the opposite view,
    mirrored and registered onto the side view, for the right flank

The front/back views are not used for shape: they are drawn ~2.5x taller than the gun
is in the side view, so no single 3D shape can match both.
"""

import json
import os

import cv2
import numpy as np
from scipy import ndimage
from scipy.spatial import Delaunay

HERE = os.path.dirname(os.path.abspath(__file__))
REF = os.path.join(HERE, "ref")

SIDE = (15, 85, 1025, 300)       # x0, y0, x1, y1 in the concept sheet
OPP = (15, 365, 1035, 590)
TOP = (1410, 55, 1520, 600)
THR = 11.0                       # colour distance from the backdrop that counts as "gun"
GUN_LENGTH_M = 0.95              # muzzle tip to butt plate
GRID = 10                        # interior vertex spacing, px
EDGE_STEP = 5                    # spacing of vertices placed on painted facet edges, px
EDGE0_M = 0.0018                 # half-thickness right at the outline
BEVEL = 0.85                     # depth gained per metre inwards from the outline

# Hand-placed cuts in side-crop pixel coords (the painting fuses these to the body)
MAG_POLY = [(523, 111), (576, 111), (534, 215), (438, 215), (449, 200)]
SHADOW_POLY = [(420, 113), (519, 113), (452, 198), (436, 215), (405, 215)]   # drop shadow beside the mag
SHARD_POLYS = [[(112, 34), (168, 34), (168, 53), (112, 53)],                  # above the muzzle
               [(746, 26), (832, 26), (832, 49), (746, 49)],                  # above the stock
               [(392, 102), (452, 102), (452, 114), (392, 114)]]              # under the barrel


def load():
    im = cv2.imread(os.path.join(REF, "concept.png"), cv2.IMREAD_COLOR)
    if im is None:
        raise SystemExit("ref/concept.png not found")
    return im


def crop(im, box):
    x0, y0, x1, y1 = box
    return im[y0:y1, x0:x1].copy()


def largest(m):
    n, lab, st, _ = cv2.connectedComponentsWithStats(m, 8)
    return (lab == int(np.argmax(st[1:, 4]) + 1)).astype(np.uint8) if n > 1 else m


def gun_mask(c, thr=THR):
    f = cv2.GaussianBlur(c.astype(np.float32), (3, 3), 0)
    bg = np.median(f.reshape(-1, 3), axis=0)
    d = np.linalg.norm(f - bg, axis=2)
    m = (d > thr).astype(np.uint8)
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    body = largest(m)
    inv = 1 - body
    n2, l2, s2, _ = cv2.connectedComponentsWithStats(inv, 4)
    for i in range(1, n2):
        x, y, w, h, a = s2[i]
        if a < 500 and x > 0 and y > 0 and x + w < body.shape[1] and y + h < body.shape[0]:
            body[l2 == i] = 1
    body = cv2.morphologyEx(body, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    # smooth the pixel stair-steps off the outline
    return (cv2.GaussianBlur(body.astype(np.float32), (0, 0), 1.2) > 0.5).astype(np.uint8)


def fill_background(img, mask):
    """Replace every pixel outside the mask with its nearest gun pixel (no backdrop bleed)."""
    _, idx = ndimage.distance_transform_edt(mask == 0, return_indices=True)
    return img[idx[0], idx[1]]


def glow_map(img):
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV).astype(np.float32)
    h, s, v = hsv[..., 0], hsv[..., 1] / 255, hsv[..., 2] / 255
    purple = ((h > 118) & (h < 150)).astype(np.float32)
    g = purple * np.clip((s - 0.28) / 0.3, 0, 1) * np.clip((v - 0.42) / 0.35, 0, 1)
    return cv2.GaussianBlur(g, (3, 3), 0)


def register_opposite(side_mask, opp_img, opp_mask):
    """Mirror the opposite view and fit an affine map onto the side view's silhouette."""
    opp_img = cv2.flip(opp_img, 1)
    opp_mask = cv2.flip(opp_mask, 1)
    H, W = side_mask.shape

    def bbox(m):
        ys, xs = np.nonzero(m)
        return xs.min(), ys.min(), xs.max(), ys.max()

    a, b = bbox(side_mask), bbox(opp_mask)
    sx = (a[2] - a[0]) / (b[2] - b[0])
    sy = (a[3] - a[1]) / (b[3] - b[1])
    M = np.array([[sx, 0, a[0] - b[0] * sx], [0, sy, a[1] - b[1] * sy]], np.float32)
    img = cv2.warpAffine(opp_img, M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    msk = cv2.warpAffine(opp_mask, M, (W, H), flags=cv2.INTER_NEAREST)
    tmpl = cv2.GaussianBlur(side_mask.astype(np.float32), (0, 0), 3)
    inp = cv2.GaussianBlur(msk.astype(np.float32), (0, 0), 3)
    W2 = np.eye(2, 3, dtype=np.float32)
    try:
        _, W2 = cv2.findTransformECC(tmpl, inp, W2, cv2.MOTION_AFFINE,
                                     (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 200, 1e-6), None, 5)
    except cv2.error:
        pass
    # ECC's warp maps template -> input coords, so resample with the inverse map flag
    img = cv2.warpAffine(img, W2, (W, H), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP,
                         borderMode=cv2.BORDER_REPLICATE)
    msk = cv2.warpAffine(msk, W2, (W, H), flags=cv2.INTER_NEAREST | cv2.WARP_INVERSE_MAP)
    iou = (msk & side_mask).sum() / max((msk | side_mask).sum(), 1)
    return img, msk, iou


def top_halfwidth(im, side_mask):
    """Half-width (metres) of the gun along its length, read off the top view."""
    m = gun_mask(crop(im, TOP))
    rows = np.nonzero(m.any(1))[0]
    r0, r1 = rows.min(), rows.max()
    widths = np.array([m[r].sum() for r in range(r0, r1 + 1)], np.float32)
    widths = ndimage.median_filter(widths, 9)
    m_per_px_top = GUN_LENGTH_M / (r1 - r0)
    cols = np.nonzero(side_mask.any(0))[0]
    x0, x1 = cols.min(), cols.max()
    # top view: muzzle at the top row; side view: muzzle at the left
    prof = []
    for x in range(side_mask.shape[1]):
        t = np.clip((x - x0) / (x1 - x0), 0, 1)
        prof.append(float(widths[int(t * (len(widths) - 1))] * 0.5 * m_per_px_top))
    return prof


def triangulate(mask, img, name):
    """Vertices on the outline, on painted facet edges and on a grid; Delaunay; keep inside."""
    pts = []
    disk = lambda r: cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
    # outline, plus a second ring 3 px inside it: the bevel becomes one clean strip
    for m, step in ((mask, 4.0), (cv2.erode(mask, disk(3)), 5.0)):
        cnts, _ = cv2.findContours(m, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
        for c in cnts:
            if len(c) < 8:
                continue
            c = cv2.approxPolyDP(c, 1.6, True)[:, 0, :].astype(np.float32)
            for i in range(len(c)):
                p, q = c[i], c[(i + 1) % len(c)]
                n = max(1, int(np.ceil(np.linalg.norm(q - p) / step)))
                for k in range(n):
                    pts.append(p + (q - p) * k / n)
    inner = cv2.erode(mask, disk(6))
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(cv2.GaussianBlur(gray, (5, 5), 0), 55, 140)
    edges[inner == 0] = 0
    # keep only long painted facet lines, not texture noise
    n, lab, st, _ = cv2.connectedComponentsWithStats(edges, 8)
    for i in range(1, n):
        if max(st[i, 2], st[i, 3]) < 14:
            edges[lab == i] = 0
    ey, ex = np.nonzero(edges)
    seen = set()
    for x, y in zip(ex, ey):
        k = (x // EDGE_STEP, y // EDGE_STEP)
        if k not in seen:
            seen.add(k)
            pts.append(np.array([x, y], np.float32))
    for y in range(GRID // 2, mask.shape[0], GRID):
        for x in range(GRID // 2 + (y // GRID % 2) * GRID // 2, mask.shape[1], GRID):
            k = (x // EDGE_STEP, y // EDGE_STEP)
            if inner[y, x] and k not in seen:
                seen.add(k)
                pts.append(np.array([x, y], np.float32))
    P = np.array(pts, np.float32)
    P = np.unique(np.round(P * 4) / 4, axis=0)
    tri = Delaunay(P)
    H, W = mask.shape
    soft = cv2.dilate(mask, np.ones((2, 2), np.uint8))

    def inside(q):
        x, y = int(round(min(max(q[0], 0), W - 1))), int(round(min(max(q[1], 0), H - 1)))
        return soft[y, x] > 0

    keep = []
    for t in tri.simplices:
        a, b, c = P[t]
        if all(inside(q) for q in ((a + b + c) / 3, (a + b) / 2, (b + c) / 2, (c + a) / 2)):
            keep.append(t)
    keep = np.array(keep)
    used = np.unique(keep)
    remap = -np.ones(len(P), int)
    remap[used] = np.arange(len(used))
    print(f"  {name}: {len(used)} verts, {len(keep)} tris")
    return P[used], remap[keep]


def main():
    im = load()
    side = crop(im, SIDE)
    opp = crop(im, OPP)
    side_mask = gun_mask(side)
    opp_mask = gun_mask(opp)
    H, W = side_mask.shape

    opp_reg, opp_reg_mask, iou = register_opposite(side_mask, opp, opp_mask)
    print(f"opposite view registered onto side view, silhouette IoU {iou:.3f}")

    # textures (backdrop replaced by the nearest gun colour so edges don't go grey)
    side_tex = fill_background(side, side_mask)
    opp_tex = fill_background(opp_reg, opp_reg_mask)
    for name, img, m in (("side", side_tex, side_mask), ("opp", opp_tex, opp_reg_mask)):
        cv2.imwrite(os.path.join(REF, f"{name}_albedo.png"), img)
        g = glow_map(img)
        g = fill_background((g * 255).astype(np.uint8)[..., None], m)[..., 0]
        cv2.imwrite(os.path.join(REF, f"{name}_glow.png"), g)
        # emission texture for game engines: the painting, only where it glows
        cv2.imwrite(os.path.join(REF, f"{name}_emit.png"), (img.astype(np.float32) * (g[..., None] / 255.0)).astype(np.uint8))

    # parts
    def poly_mask(poly):
        pm = np.zeros_like(side_mask)
        cv2.fillPoly(pm, [np.array(poly, np.int32)], 1)
        return pm

    mag = largest(side_mask & poly_mask(MAG_POLY))
    shards = [largest(side_mask & poly_mask(p)) for p in SHARD_POLYS]
    body = side_mask & (1 - mag) & (1 - poly_mask(SHADOW_POLY))
    for m in shards:
        body &= 1 - cv2.dilate(m, np.ones((3, 3), np.uint8))
    body = largest(cv2.morphologyEx(body, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)))

    cols = np.nonzero(side_mask.any(0))[0]
    m_per_px = GUN_LENGTH_M / (cols.max() - cols.min())
    hw = top_halfwidth(im, side_mask)

    parts = []
    specs = [("body", body, "gun"), ("mag", mag, "mag")] + \
            [(f"fx{i + 1}", m, f"fx{i + 1}") for i, m in enumerate(shards)]
    for name, m, bone in specs:
        V, T = triangulate(m, side, name)
        dist = ndimage.distance_transform_edt(cv2.dilate(m, np.ones((2, 2), np.uint8)))
        dist = ndimage.gaussian_filter(dist, 1.2)
        depth = []
        for x, y in V:
            xi, yi = int(min(max(round(x), 0), W - 1)), int(min(max(round(y), 0), H - 1))
            d = EDGE0_M + BEVEL * max(dist[yi, xi] - 1.0, 0.0) * m_per_px
            cap = hw[xi] if bone in ("gun", "mag") else 0.005
            if bone == "mag":
                cap = min(cap, 0.014)
            depth.append(min(d, max(cap, EDGE0_M * 1.5)))
        ys, xs = np.nonzero(m)
        parts.append({"name": name, "bone": bone, "verts": V.round(2).tolist(), "tris": T.tolist(),
                      "depth": [round(float(d), 5) for d in depth],
                      "centroid": [float(xs.mean()), float(ys.mean())],
                      "bbox": [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]})

    # landmarks (pixel coords in the side crop)
    bys, bxs = np.nonzero(body)
    muzzle_x = int(bxs.min())
    muzzle_y = float(bys[bxs <= muzzle_x + 2].mean())
    mag_ys, mag_xs = np.nonzero(mag)
    top_rows = mag_ys <= mag_ys.min() + 4
    data = {
        "size": [W, H],
        "m_per_px": m_per_px,
        "half_width": hw,
        "landmarks": {
            "muzzle": [muzzle_x, muzzle_y],
            "mag_top": [float(mag_xs[top_rows].mean()), float(mag_ys.min())],
            "grip": [760.0, 150.0],
            "origin": [660.0, 105.0],
        },
        "parts": parts,
        "opp_iou": iou,
    }
    with open(os.path.join(REF, "trace.json"), "w") as f:
        json.dump(data, f)
    # debug overlay
    dbg = (side * 0.55).astype(np.uint8)
    for p in parts:
        V = np.array(p["verts"])
        col = (0, 255, 0) if p["bone"] == "gun" else (0, 200, 255) if p["bone"] == "mag" else (255, 120, 255)
        for t in p["tris"]:
            cv2.polylines(dbg, [V[t].astype(np.int32)], True, col, 1)
    dbg = cv2.resize(dbg, None, fx=2, fy=2, interpolation=cv2.INTER_NEAREST)
    cv2.imwrite(os.path.join(REF, "trace_debug.png"), dbg)
    print(f"{len(parts)} parts, {m_per_px * 1000:.3f} mm/px, wrote ref/trace.json")


if __name__ == "__main__":
    main()
