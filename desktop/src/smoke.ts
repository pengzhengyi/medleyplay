/**
 * @file What `--smoke` checks in the packed app, beyond the server answering.
 */

/**
 * Python that makes a cover and a song with the app's FFmpeg, thumbnails the cover
 * through the server's own thumbnailer, and probes the song with the app's ffprobe.
 * It prints what each said, as one line of JSON.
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
subprocess.run([*make, "testsrc=size=600x600", "-frames:v", "1", cover], check=True)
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
probed = subprocess.run(
    ["ffprobe", "-v", "error", "-show_streams", "-of", "json", song],
    capture_output=True, text=True, check=True,
)
streams = json.loads(probed.stdout)["streams"]
print(json.dumps({"thumbnails": made.model_dump(mode="json"), "codecs": [s["codec_name"] for s in streams]}))
`;

/** Return what is wrong with what the fixture check printed; nothing when all went well. */
export function fixtureProblems(output: string): string[] {
  let said: { thumbnails?: { status?: unknown; made?: unknown }; codecs?: unknown };
  try {
    said = JSON.parse(output) as typeof said;
  } catch {
    return [`The fixture check printed no answer: ${output.trim()}`];
  }
  const problems: string[] = [];
  const { status, made } = said.thumbnails ?? {};
  if (status !== "ok" || !Array.isArray(made) || !made.includes("small")) {
    problems.push(`The server's thumbnailer made no thumbnail: ${JSON.stringify(said.thumbnails)}`);
  }
  if (!Array.isArray(said.codecs) || !said.codecs.includes("aac")) {
    problems.push(`ffprobe didn't read the AAC song: ${JSON.stringify(said.codecs)}`);
  }
  return problems;
}
