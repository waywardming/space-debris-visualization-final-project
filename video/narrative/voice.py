"""Synthesize the Mandarin narration and align it with the storyboard."""

import asyncio
import json
from pathlib import Path
import subprocess
import wave

import edge_tts
import numpy as np

SAMPLE_RATE = 48000


async def synthesize_clips(cues, folder):
    limiter = asyncio.Semaphore(4)

    async def synthesize_one(index, words):
        target = folder / f"{index:02d}.mp3"
        async with limiter:
            for attempt in range(3):
                try:
                    voice = edge_tts.Communicate(words, "zh-CN-XiaoxiaoNeural", rate="-2%", pitch="-3Hz")
                    await asyncio.wait_for(voice.save(str(target)), timeout=20)
                    if target.stat().st_size <= 1000:
                        raise ValueError(f"Empty narration clip {index + 1}")
                    return target
                except Exception:
                    if attempt == 2:
                        raise
                    await asyncio.sleep(0.7)

    return await asyncio.gather(*(synthesize_one(i, cue[2]) for i, cue in enumerate(cues)))


def decode_audio(ffmpeg, arguments, audio_bytes=None):
    result = subprocess.run([ffmpeg, "-v", "error", *map(str, arguments)], input=audio_bytes,
                            stdout=subprocess.PIPE, check=True)
    return np.frombuffer(result.stdout, dtype="<f4").copy()


def synthesize_narration(cues, work: Path, ffmpeg: str, duration: int):
    """Write a mono WAV and return caption intervals measured from the spoken audio."""
    previous_end = 0.0
    for index, (start, end, _, _) in enumerate(cues, 1):
        if not previous_end <= start < end <= duration:
            raise ValueError(f"Invalid or overlapping timing for narration cue {index}")
        previous_end = end

    folder = work / "speech"
    folder.mkdir(parents=True, exist_ok=True)
    files = asyncio.run(synthesize_clips(cues, folder))
    track = np.zeros(duration * SAMPLE_RATE, dtype=np.float32)
    captions = []
    for (start, end, _, caption), media in zip(cues, files):
        sound = decode_audio(ffmpeg, [
            "-i", media, "-vn", "-ac", 1, "-ar", SAMPLE_RATE, "-f", "f32le", "pipe:1",
        ])
        audible = np.flatnonzero(np.abs(sound) > 0.004)
        if len(audible) <= 100:
            raise ValueError(f"No audible speech in {media.name}")
        sound = sound[max(0, audible[0] - int(0.07 * SAMPLE_RATE)):
                      min(len(sound), audible[-1] + int(0.10 * SAMPLE_RATE))]
        limit = int((end - start) * SAMPLE_RATE)
        speed = 1.0
        if len(sound) > limit:
            speed = len(sound) / (limit - int(0.08 * SAMPLE_RATE))
            if speed >= 1.42:
                raise ValueError(f"Narration cue starting at {start}s needs a shorter script or more time")
            sound = decode_audio(ffmpeg, [
                "-f", "f32le", "-ar", SAMPLE_RATE, "-ac", 1, "-i", "pipe:0",
                "-af", f"atempo={speed:.6f}", "-f", "f32le", "pipe:1",
            ], sound.tobytes())
        if len(sound) > limit:
            raise ValueError(f"Narration cue starting at {start}s extends past its end time")
        fade = np.linspace(0, 1, min(768, len(sound) // 2), dtype=np.float32)
        sound[:len(fade)] *= fade
        sound[-len(fade):] *= fade[::-1]
        begin = round(start * SAMPLE_RATE)
        track[begin:begin + len(sound)] = sound
        captions.append([start, min(end, start + len(sound) / SAMPLE_RATE + 0.31), caption])
        print(f"Narration {start:6.2f}s · {len(sound) / SAMPLE_RATE:5.2f}s · tempo {speed:.2f}", flush=True)

    peak = max(1.0, float(np.abs(track).max()) / 0.95)
    narration = work / "narration.wav"
    with wave.open(str(narration), "wb") as output:
        output.setparams((1, 2, SAMPLE_RATE, 0, "NONE", "not compressed"))
        output.writeframes((track / peak * 32767).astype("<i2").tobytes())
    (work / "captions.json").write_text(json.dumps(captions, ensure_ascii=False), encoding="utf-8")
    return narration, captions
