#!/usr/bin/env python3
"""make_media.py - synthesize music.wav (cheerful piano-ish loop -> sad minor after the twist)
and captions.ass (big bold Arial, white with black outline, 2-3 words per line,
bottom centre, yellow word highlight) from voice.srt. Pure python + numpy."""
import re, math, wave, json
import numpy as np

SR = 22050
shots = json.load(open("shot_list.json"))
DUR = shots["duration"]
TWIST = shots["twist_time"]
N = int(DUR * SR) + SR

def tone(freq, dur, amp=0.12):
    t = np.arange(int(dur * SR)) / SR
    env = np.exp(-3.0 * t / max(dur, 0.01))          # plucky piano-like decay
    return amp * env * (np.sin(2 * math.pi * freq * t) + 0.3 * np.sin(4 * math.pi * freq * t))

def note(m):
    return 440.0 * 2 ** ((m - 69) / 12)

# cheerful C major arpeggio, then sad A minor arpeggio after the twist
happy = [60, 64, 67, 72, 67, 64, 62, 65, 69, 72, 69, 65]
sad = [57, 60, 64, 57, 55, 59, 62, 55, 52, 55, 59, 52]
music = np.zeros(N, dtype=np.float64)
beat = 0.5
i = 0
t = 0.0
while t < DUR + 0.5:
    sadmode = t >= TWIST
    seq = sad if sadmode else happy
    m = seq[i % len(seq)]
    seg = tone(note(m), beat * 0.9, amp=0.10 if not sadmode else 0.09)
    s0 = int(t * SR)
    music[s0:s0 + len(seg)] += seg[:max(0, N - s0)]
    i += 1
    t += beat
# soft low pad under the cheerful part, darker drone after the twist
pad = np.zeros(N)
tt = np.arange(N) / SR
pad += np.where(tt < TWIST, 0.02 * np.sin(2 * math.pi * note(48) * tt), 0.03 * np.sin(2 * math.pi * note(45) * tt))
music = music + pad
music = music / max(1e-9, np.max(np.abs(music))) * 0.5
pcm = (music * 32767).astype(np.int16)
with wave.open("music.wav", "wb") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())

# ---- captions
def ts(sec):
    h = int(sec // 3600); m = int((sec % 3600) // 60); s = sec % 60
    return f"{h}:{m:02d}:{s:05.2f}"

subs = []
for b in re.split(r"\n\s*\n", open("voice.srt", encoding="utf-8").read().strip()):
    L = b.strip().splitlines()
    if len(L) < 3:
        continue
    a, z = L[1].split(" --> ")
    def p(x):
        h, m, rest = x.split(":"); s, ms = rest.split(",")
        return int(h) * 3600 + int(m) * 60 + int(s) + int(ms) / 1000
    subs.append((p(a), p(z), " ".join(L[2:])))

header = """[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,96,&H0000FFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,7,2,2,60,60,260,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
lines = [header]
for s, e, text in subs:
    words = text.split()
    # split into chunks of 2-3 words
    chunks = []
    k = 0
    while k < len(words):
        n = 3 if len(words) - k in (3, 4, 5) or len(words) - k > 5 else 2
        n = min(n, len(words) - k)
        chunks.append(words[k:k + n]); k += n
    total = e - s
    wcount = len(words)
    cs = s
    for ch in chunks:
        dur = total * len(ch) / wcount
        # karaoke: highlight each word in yellow in turn
        per = dur / len(ch)
        txt = ""
        for w in ch:
            cs_ms = int(per * 100)
            txt += "{\\kf%d}%s " % (cs_ms, w.upper())
        lines.append(f"Dialogue: 0,{ts(cs)},{ts(cs + dur)},Default,,0,0,0,,{txt.strip()}\n")
        cs += dur
open("captions.ass", "w", encoding="utf-8").write("".join(lines))
print(f"music.wav {DUR:.1f}s, captions.ass {len(lines)-1} cues")
