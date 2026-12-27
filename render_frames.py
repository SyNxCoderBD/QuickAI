#!/usr/bin/env python3
"""render_frames.py - render the PNG sequence from scene.blend (Cycles, headless).

Run:  blender -b --python render_frames.py
Env:  FRAME_START / FRAME_END to render a sub-range (benchmarking / retries).
Output: frames/frame_####.png
"""
import bpy, os, time

ROOT = os.getcwd()
bpy.ops.wm.open_mainfile(filepath=os.path.join(ROOT, "scene.blend"))
sc = bpy.context.scene
os.makedirs(os.path.join(ROOT, "frames"), exist_ok=True)
sc.render.filepath = os.path.join(ROOT, "frames", "frame_")
sc.render.image_settings.file_format = "PNG"
if os.environ.get("FRAME_START"):
    sc.frame_start = int(os.environ["FRAME_START"])
if os.environ.get("FRAME_END"):
    sc.frame_end = int(os.environ["FRAME_END"])
if os.environ.get("SAMPLES"):
    sc.cycles.samples = int(os.environ["SAMPLES"])
# CPU budget: 2 cores, 1080x1920 @64spp was ~100 s/frame (1531 frames = ~42 h).
# Render 540x960 @8spp (no OIDN, ~3 s/frame) and upscale to 1080x1920 in ffmpeg.
if os.environ.get("RENDER_RES"):
    rw, rh = map(int, os.environ["RENDER_RES"].split("x"))
    sc.render.resolution_x, sc.render.resolution_y = rw, rh
if os.environ.get("DENOISE") == "0":
    sc.cycles.use_denoising = False
print(f"RENDER range {sc.frame_start}-{sc.frame_end} samples={sc.cycles.samples} "
      f"res={sc.render.resolution_x}x{sc.render.resolution_y}", flush=True)
t0 = time.time()
bpy.ops.render.render(animation=True)
n = sc.frame_end - sc.frame_start + 1
print(f"RENDER DONE {n} frames in {time.time() - t0:.1f}s = {(time.time() - t0) / n:.2f}s/frame", flush=True)
