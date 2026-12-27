# QuickAI
## The Umbrella Rule (video pipeline)

- `script.txt` - narration script (first-person 10-year-old, twist reveal)
- `tts_espeak.py` - offline voiceover (espeak-ng) -> `voice.mp3`, `voice.srt`
- `build_scene.py` - procedural bpy scene + keyframes -> `scene.blend`, `shot_list.json`
- `render_frames.py` - Cycles PNG sequence -> `frames/`
- `make_media.py` - `music.wav` (cheerful, then sad) and `captions.ass`
- `final.mp4` - 1080x1920, 30 fps, H.264 + AAC

Rendering used 540x960 at 8 samples (upscaled to 1080x1920) because the sandbox has 2 CPU cores.
