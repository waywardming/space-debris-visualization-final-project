"""Build the narrative video from the visualization, voice cues and captions."""

from argparse import ArgumentParser
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory, mkstemp

from imageio_ffmpeg import get_ffmpeg_exe

from render import DURATION_SECONDS, FPS, PAGES, render_frames
from voice import synthesize_narration

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1]
DEFAULT_OUTPUT = HERE / "output" / "三百九十公里之上-叙事版.mp4"


def encode(ffmpeg, frames, narration, destination):
    """Publish the MP4 after FFmpeg closes the complete file."""
    destination.parent.mkdir(parents=True, exist_ok=True)
    descriptor, name = mkstemp(prefix=".narrative-", suffix=".mp4", dir=destination.parent)
    os.close(descriptor)
    pending = Path(name)
    try:
        subprocess.run([
            ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
            "-framerate", str(FPS), "-i", str(frames / "%05d.jpg"), "-i", str(narration),
            "-map", "0:v:0", "-map", "1:a:0",
            "-vf", "fps=24,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
            "-c:v", "libx264", "-preset", "fast", "-crf", "18",
            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
            "-color_range", "tv", "-af", "loudnorm=I=-17:LRA=8:TP=-1.5",
            "-c:a", "aac", "-b:a", "160k", "-ar", "48000",
            "-metadata:s:a:0", "language=zho", "-movflags", "+faststart", str(pending),
        ], check=True)
        if destination.exists():
            raise FileExistsError(destination)
        pending.replace(destination)
    finally:
        pending.unlink(missing_ok=True)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=PROJECT, help="Project checkout containing the visualization pages")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT, help="Output MP4 path")
    parser.add_argument("--browser", choices=("chrome", "msedge", "chromium"), default="chrome",
                        help="Installed browser or Playwright Chromium")
    arguments = parser.parse_args()
    source = arguments.source.resolve()
    output = arguments.output.resolve()
    missing = [name for name in PAGES.values() if not (source / name).is_file()]
    if missing:
        parser.error(f"Could not find visualization pages in {source}: {', '.join(missing)}")
    if output.exists():
        parser.error(f"Output file already exists: {output}")
    if output.suffix.lower() != ".mp4":
        parser.error("The output path must end in .mp4")

    cues = json.loads((HERE / "cues.json").read_text(encoding="utf-8"))
    ffmpeg = get_ffmpeg_exe()
    with TemporaryDirectory(prefix="orbit-narrative-") as directory:
        work = Path(directory)
        narration, captions = synthesize_narration(cues, work, ffmpeg, DURATION_SECONDS)
        frames = render_frames(source, work, captions, browser_channel=arguments.browser)
        encode(ffmpeg, frames, narration, output)
    print(output)


if __name__ == "__main__":
    main()
