"""Clean flat baked floor-shadow oval (81, 81, 84) from run frames and assemble 512x64 sheets."""
import collections
import os
import numpy as np
from PIL import Image

RAW_DIR = r"c:\Projects\Jueguin\art_source\ai\lady_run\raw"
CLEAN_DIR = r"c:\Projects\Jueguin\art_source\ai\lady_run\clean"
os.makedirs(CLEAN_DIR, exist_ok=True)

SHADOW_RGB = np.array([81, 81, 84], dtype=int)
VIEWS = ["south", "north", "west", "east"]


def remove_floor_shadow(arr):
    """Flood-fill remove only flat (81,81,84) (Manhattan <= 2) pixels in y >= 45
    connected to exterior transparency (never touching interior dress/hair pixels)."""
    out = arr.copy()
    h, w = out.shape[:2]
    alpha = out[..., 3]
    rgb = out[..., :3].astype(int)
    dist = np.abs(rgb - SHADOW_RGB).sum(axis=2)
    is_shadow = (alpha > 0) & (dist <= 2) & (np.arange(h)[:, None] >= 45)

    # Seed BFS from every shadow pixel 4-connected to any transparent pixel
    visited = np.zeros((h, w), dtype=bool)
    q = collections.deque()
    for y in range(45, h):
        for x in range(w):
            if not is_shadow[y, x]:
                continue
            for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                ny, nx = y + dy, x + dx
                if ny < 0 or ny >= h or nx < 0 or nx >= w or alpha[ny, nx] == 0:
                    visited[y, x] = True
                    q.append((y, x))
                    break

    while q:
        y, x = q.popleft()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = y + dy, x + dx
            if 45 <= ny < h and 0 <= nx < w and is_shadow[ny, nx] and not visited[ny, nx]:
                visited[ny, nx] = True
                q.append((ny, nx))

    removed = int(visited.sum())
    out[visited] = 0
    return out, removed


for view in VIEWS:
    frames = []
    ymaxs = []
    cxs = []
    total_removed = 0
    for i in range(8):
        p = os.path.join(RAW_DIR, view, f"frame_{i:03d}.png")
        arr = np.array(Image.open(p).convert("RGBA"))
        cleaned, rem = remove_floor_shadow(arr)
        total_removed += rem
        ys, xs = np.nonzero(cleaned[..., 3] > 0)
        ymaxs.append(int(ys.max()))
        cxs.append(float((xs.min() + xs.max()) * 0.5))
        frames.append(cleaned)
    sheet = np.concatenate(frames, axis=1)
    out_p = os.path.join(CLEAN_DIR, f"run_{view}_sheet.png")
    Image.fromarray(sheet).save(out_p)
    med_y = int(round(np.median(ymaxs)))
    med_x = int(round(np.median(cxs)))
    print(f"[{view:5s}] removed_shadow_px={total_removed:3d} ymax={ymaxs} med_y={med_y} med_x={med_x} -> {out_p}")
