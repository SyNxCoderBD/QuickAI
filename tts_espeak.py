#!/usr/bin/env python3
"""Offline voiceover generator (espeak-ng via ctypes).

edge-tts needs Microsoft's speech endpoint, which is not reachable from this
sandbox, so this uses the espeak-ng engine bundled in the `espeakng-loader`
PyPI wheel. Each sentence is synthesized separately so that voice.srt gets
exact sentence timestamps.

Outputs: voice.wav (intermediate), voice.mp3, voice.srt
"""
import ctypes, re, subprocess, wave, sys
import espeakng_loader

SCRIPT = "script.txt"
OUT_MP3 = "voice.mp3"
OUT_SRT = "voice.srt"
FFMPEG = "/home/user/bin/ffmpeg"

lib = ctypes.CDLL(espeakng_loader.get_library_path())
AUDIO_OUTPUT_SYNCHRONOUS = 2
espeakCHARS_UTF8 = 1
PARAM_RATE, PARAM_VOLUME, PARAM_PITCH, PARAM_RANGE = 1, 2, 3, 4

CB = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.POINTER(ctypes.c_short), ctypes.c_int, ctypes.c_void_p)
chunks = []

@CB
def on_samples(wav, n, events):
    if wav and n > 0:
        chunks.append(ctypes.string_at(wav, n * 2))
    return 0

lib.espeak_Initialize.restype = ctypes.c_int
rate = lib.espeak_Initialize(AUDIO_OUTPUT_SYNCHRONOUS, 0, espeakng_loader.get_data_path().encode(), 0)
if rate <= 0:
    sys.exit("espeak init failed")
lib.espeak_SetVoiceByName(b"en-us")
lib.espeak_SetParameter(PARAM_RATE, 188, 0)   # slightly quick, kid-like pace
lib.espeak_SetParameter(PARAM_PITCH, 72, 0)   # higher pitch for a 10-year-old
lib.espeak_SetParameter(PARAM_RANGE, 60, 0)
lib.espeak_SetParameter(PARAM_VOLUME, 100, 0)
lib.espeak_SetSynthCallback(on_samples)

def synth(text):
    chunks.clear()
    b = text.encode("utf-8")
    lib.espeak_Synth(b, len(b) + 1, 0, 0, 0, espeakCHARS_UTF8, None, None)
    lib.espeak_Synchronize()
    return b"".join(chunks)

raw = open(SCRIPT, encoding="utf-8").read()
paragraphs = [p.strip() for p in re.split(r"\n\s*\n", raw) if p.strip()]

pieces = []  # (text, pcm_bytes)
for para in paragraphs:
    for sent in re.split(r"(?<=[.!?])\s+", para.replace("\n", " ")):
        sent = sent.strip()
        if sent:
            pieces.append((sent, synth(sent)))

SR = rate
GAP_SENT = 0.28   # seconds of silence between sentences
GAP_PARA = 0.75   # seconds between paragraphs
silence = lambda s: b"\x00\x00" * int(SR * s)

pcm = bytearray()
srt_lines = []
t = 0.0
idx = 1
def fmt(ts):
    h = int(ts // 3600); m = int((ts % 3600) // 60); s = ts % 60
    return f"{h:02d}:{m:02d}:{int(s):02d},{int((s - int(s)) * 1000):03d}"

para_ends = set()
k = 0
for para in paragraphs:
    n = len([s for s in re.split(r"(?<=[.!?])\s+", para.replace("\n", " ")) if s.strip()])
    k += n
    para_ends.add(k - 1)

for i, (text, data) in enumerate(pieces):
    dur = len(data) / 2 / SR
    start, end = t, t + dur
    srt_lines.append(f"{idx}\n{fmt(start)} --> {fmt(end)}\n{text}\n")
    idx += 1
    pcm += data
    t = end
    gap = GAP_PARA if i in para_ends else GAP_SENT
    if i < len(pieces) - 1:
        pcm += silence(gap)
        t += gap

with wave.open("voice.wav", "wb") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
    w.writeframes(bytes(pcm))

subprocess.run([FFMPEG, "-loglevel", "error", "-y", "-i", "voice.wav", "-codec:a", "libmp3lame",
                "-b:a", "192k", OUT_MP3], check=True)
open(OUT_SRT, "w", encoding="utf-8").write("\n".join(srt_lines))
print(f"sentences={len(pieces)} sample_rate={SR} duration={t:.2f}s -> {OUT_MP3}, {OUT_SRT}")
