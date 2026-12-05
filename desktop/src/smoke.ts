/**
 * @file What `--smoke` checks in the packed app, beyond the server answering.
 */

/**
 * Python that makes a cover of one color and a song with the app's FFmpeg, thumbnails
 * the cover through the server's own thumbnailer, and probes the song with the app's
 * ffprobe. It prints what each said, as one line of JSON, with `worst`: how far the
 * thumbnail's farthest pixel strays from the cover's color, on a 0–255 scale. When the
 * cover or the thumbnail couldn't be read back, `worst` is null and `unread` names it.
 *
 * A thumbnail of one color can only be that color, so `worst` catches an FFmpeg that
 * makes thumbnails yet scales them wrong, as one built without its x86 assembly did.
 *
 * Run with the scratch folder as its one argument.
 */
export const FIXTURE_CHECK = `
import json, os, subprocess, sys
from medleyplay.plugin_api import ImageKind, MakeThumbnails, ThumbnailSize
from medleyplay.plugins.ffmpeg_thumbnails import FfmpegThumbnails

folder = sys.argv[1]
cover = os.path.join(folder, "cover.png")
song = os.path.join(folder, "song.m4a")
make = ["ffmpeg", "-v", "error", "-f", "lavfi", "-i"]
subprocess.run([*make, "color=c=0x3366cc:size=600x600", "-frames:v", "1", cover], check=True)
subprocess.run([*make, "sine=duration=2", "-c:a", "aac", song], check=True)
made = FfmpegThumbnails().make_thumbnails(
    MakeThumbnails(
        source_path=cover,
        kind=ImageKind.PNG,
        name="0" * 64,
        folder=folder,
        sizes=(ThumbnailSize(label="small", pixels=300),),
        quality=4,
    )
)
def rgb(path):
    decoded = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        capture_output=True, check=False,
    )
    return decoded.stdout if decoded.returncode == 0 else b""

color = rgb(cover)[:3]
pixels = rgb(os.path.join(folder, "0" * 64 + "-small"))
unread = (
    "cover" if len(color) != 3
    else "thumbnail" if not pixels or len(pixels) % 3 != 0
    else None
)
worst = None if unread else max(abs(value - color[i % 3]) for i, value in enumerate(pixels))
probed = subprocess.run(
    ["ffprobe", "-v", "error", "-show_streams", "-of", "json", song],
    capture_output=True, text=True, check=True,
)
streams = json.loads(probed.stdout)["streams"]
print(json.dumps({
    "thumbnails": made.model_dump(mode="json"),
    "worst": worst,
    "unread": unread,
    "codecs": [s["codec_name"] for s in streams],
}))
`;

/** How far, of 255, a thumbnail's pixel may stray from its cover's color: JPEG's own loss. */
const MOST_STRAY = 24;

/** Return what is wrong with what the fixture check printed; nothing when all went well. */
export function fixtureProblems(output: string): string[] {
  let said: {
    thumbnails?: { status?: unknown; made?: unknown };
    worst?: unknown;
    unread?: unknown;
    codecs?: unknown;
  };
  try {
    said = JSON.parse(output) as typeof said;
  } catch {
    return [`The fixture check printed no answer: ${output.trim()}`];
  }
  const problems: string[] = [];
  const { status, made } = said.thumbnails ?? {};
  if (status !== "ok" || !Array.isArray(made) || !made.includes("small")) {
    problems.push(
      `The server's thumbnailer made no thumbnail: ${JSON.stringify(said.thumbnails)}`,
    );
  }
  if (typeof said.worst !== "number") {
    const file = said.unread === "cover" ? "cover" : "thumbnail";
    problems.push(`The ${file} couldn't be read back.`);
  } else if (said.worst > MOST_STRAY) {
    problems.push(
      `The thumbnail strays from the cover's one color by up to ${String(said.worst)}, of 255: ` +
        "FFmpeg scales pictures wrong.",
    );
  }
  if (!Array.isArray(said.codecs) || !said.codecs.includes("aac")) {
    problems.push(
      `ffprobe didn't read the AAC song: ${JSON.stringify(said.codecs)}`,
    );
  }
  return problems;
}
