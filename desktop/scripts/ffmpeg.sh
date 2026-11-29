#!/usr/bin/env bash
# Build the app's FFmpeg: ffmpeg and ffprobe, LGPL, with no library from outside macOS.
#
# Usage: scripts/ffmpeg.sh <output folder> [<work folder>]
#
# medleyplay decodes and probes the audio a Library holds, encodes AAC with
# FFmpeg's own encoder, and scales cover pictures to PNG or JPEG; FFmpeg's own
# code does all of it. Without --enable-gpl or --enable-nonfree the build is LGPL.
# --disable-autodetect keeps libraries a developer installed (Homebrew's, say)
# out of it, so the binaries run on any Mac.
set -euo pipefail

VERSION="8.1.3"
SHA256="7138d28c96d9d3e3af4ee3d8cad72741f8ffb40da90c1112235dea3ecd3178a3"
SOURCE="https://ffmpeg.org/releases/ffmpeg-${VERSION}.tar.xz"

output="$(mkdir -p "$1" && cd "$1" && pwd)"
work="${2:-$(mktemp -d)}"
mkdir -p "$work"
cd "$work"

if [[ ! -f "ffmpeg-${VERSION}.tar.xz" ]]; then
  curl -sSfL --retry 3 -o "ffmpeg-${VERSION}.tar.xz" "$SOURCE"
fi
echo "${SHA256}  ffmpeg-${VERSION}.tar.xz" | shasum -a 256 -c -
rm -rf "ffmpeg-${VERSION}"
tar -xf "ffmpeg-${VERSION}.tar.xz"
cd "ffmpeg-${VERSION}"

./configure \
  --disable-autodetect \
  --enable-zlib \
  --enable-audiotoolbox \
  --disable-x86asm \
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
FFmpeg ${VERSION}, built from ${SOURCE}
SHA-256 of the source: ${SHA256}
Configured with: $(./ffbuild/config.sh 2>/dev/null || grep '^FFMPEG_CONFIGURATION' ffbuild/config.mak | cut -d= -f2-)
License: GNU Lesser General Public License, version 2.1 or later (LICENSE.txt)
EOF
"$output/ffmpeg" -hide_banner -version | head -1
