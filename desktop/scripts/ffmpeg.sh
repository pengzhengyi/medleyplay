#!/usr/bin/env bash
# Build the app's FFmpeg: ffmpeg and ffprobe, LGPL, with no library from outside macOS.
#
# Usage: scripts/ffmpeg.sh <output folder> <source folder> [<work folder>]
#
# The output folder holds what the app carries: the binaries, their license, and
# SOURCE.txt. The source folder holds what each release carries beside the app, as
# the LGPL asks of whoever passes the binaries on: the exact source they were built
# from, and this script, which says how.
#
# medleyplay decodes and probes the audio a Library holds, encodes AAC with
# FFmpeg's own encoder, and scales cover pictures to PNG or JPEG; FFmpeg's own
# code does all of it. Without --enable-gpl or --enable-nonfree the build is LGPL.
# --disable-autodetect keeps libraries a developer installed (Homebrew's, say)
# out of it, so the binaries run on any Mac.
#
# On an Intel Mac FFmpeg needs NASM for its x86 assembly. Without it, FFmpeg falls
# back to inline code whose picture scaling returns garbage, so thumbnails come out
# striped; the build stops instead. CI builds only for Apple silicon, so the Intel
# path is checked by hand: build here, then run the app's --smoke check.
set -euo pipefail

VERSION="8.1.3"
SHA256="7138d28c96d9d3e3af4ee3d8cad72741f8ffb40da90c1112235dea3ecd3178a3"
SOURCE="https://ffmpeg.org/releases/ffmpeg-${VERSION}.tar.xz"

if [[ "$(uname -m)" == "x86_64" ]] && ! command -v nasm >/dev/null; then
  echo "FFmpeg needs NASM on an Intel Mac: brew install nasm" >&2
  exit 1
fi

output="$(mkdir -p "$1" && cd "$1" && pwd)"
source_out="$(mkdir -p "$2" && cd "$2" && pwd)"
recipe="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
work="${3:-$(mktemp -d)}"
mkdir -p "$work"
cd "$work"

if [[ ! -f "ffmpeg-${VERSION}.tar.xz" ]]; then
  curl -sSfL --retry 3 -o "ffmpeg-${VERSION}.tar.xz" "$SOURCE"
fi
echo "${SHA256}  ffmpeg-${VERSION}.tar.xz" | shasum -a 256 -c -
cp "ffmpeg-${VERSION}.tar.xz" "$source_out/"
cp "$recipe" "$source_out/ffmpeg-${VERSION}-build.sh"
rm -rf "ffmpeg-${VERSION}"
tar -xf "ffmpeg-${VERSION}.tar.xz"
cd "ffmpeg-${VERSION}"

./configure \
  --disable-autodetect \
  --enable-zlib \
  --enable-audiotoolbox \
  --disable-doc \
  --disable-debug \
  --disable-ffplay \
  --disable-shared \
  --enable-static \
  --enable-pthreads

make -j"$(sysctl -n hw.ncpu)"

mkdir -p "$output"
cp ffmpeg ffprobe "$output/"
cp COPYING.LGPLv2.1 "$output/LICENSE.txt"
cat > "$output/SOURCE.txt" <<EOF
FFmpeg ${VERSION}, unmodified, under the GNU Lesser General Public License,
version 2.1 or later (LICENSE.txt).

Each medleyplay release for Mac carries the exact source of this FFmpeg,
ffmpeg-${VERSION}.tar.xz, and the script that built it, ffmpeg-${VERSION}-build.sh,
beside the app: https://github.com/pengzhengyi/medleyplay/releases
The same source is at ${SOURCE}
SHA-256 of the source: ${SHA256}
Configured with: $(grep '^FFMPEG_CONFIGURATION' ffbuild/config.mak | cut -d= -f2-)
EOF
"$output/ffmpeg" -hide_banner -version | head -1
