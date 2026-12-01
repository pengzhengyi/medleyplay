#!/usr/bin/env bash
# Put the app's Python together: CPython with medleyplay and its locked dependencies.
#
# Usage: scripts/python.sh <output folder>
#
# CPython comes from python-build-standalone, as `uv python install` fetches it,
# which runs from any folder. The wheel and the constraints are the ones the
# preview installs. Bytecode is compiled here, valid whatever the files' times,
# so the server never writes into the app; the console scripts uv writes carry
# this machine's paths, so they go, and the app runs `python -m medleyplay`.
#
# CPython has libraries built into it (OpenSSL, SQLite, libffi, and more) whose
# licenses ask to travel with it. python-build-standalone keeps those only in the
# full archive of the same build, so they're fetched from it, checked against the
# release's SHA256SUMS, and put in licenses/.
# cspell:ignore dynload itcl libtcl libtk libpython otool pydoc
set -euo pipefail

PYTHON="3.14"

desktop="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$desktop/.." && pwd)"
output="$(mkdir -p "$(dirname "$1")" && cd "$(dirname "$1")" && pwd)/$(basename "$1")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

uv python install --install-dir "$work/pythons" "$PYTHON"
installed=("$work"/pythons/cpython-"$PYTHON".*)
rm -rf "$output"
cp -R "${installed[0]}" "$output"
python="$output/bin/python3"

# cpython-3.14.9-macos-aarch64-none, built by python-build-standalone release BUILD.
IFS=- read -r _ version _ arch _ <<<"$(basename "${installed[0]}")"
build="$(cat "$output/BUILD")"
full="cpython-${version}+${build}-${arch}-apple-darwin-pgo+lto-full.tar.zst"
releases="https://github.com/astral-sh/python-build-standalone/releases/download/${build}"
# GitHub's asset host sometimes answers with an odd status, such as 618, that curl
# doesn't otherwise retry.
fetch() { curl -sSfL --retry 5 --retry-delay 5 --retry-all-errors -o "$1" "$2"; }
fetch "$work/SHA256SUMS" "$releases/SHA256SUMS"
fetch "$work/$full" "$releases/${full//+/%2B}"
(cd "$work" && grep -F "  $full" SHA256SUMS | shasum -a 256 -c -)
mkdir -p "$work/full"
# Unpacked to a file first: tar may stop reading once it has what it was asked for,
# and a pipe into it would then fail.
zstd -q -d "$work/$full" -o "$work/full.tar"
tar -x -f "$work/full.tar" -C "$work/full" python/licenses
cp -R "$work/full/python/licenses" "$output/licenses"

(cd "$repo/web" && npm run -s build)
(cd "$repo" && uv build -q --wheel --out-dir "$work/wheel")
(cd "$repo" && uv export -q --locked --no-dev --no-emit-project --no-hashes \
  --output-file "$work/constraints.txt")
uv pip install --python "$python" --break-system-packages --no-cache --link-mode copy \
  --constraint "$work/constraints.txt" "$work"/wheel/medleyplay-*.whl

# Scripts with this machine's paths, and parts of the standard library nothing uses.
for file in "$output"/bin/*; do
  if [[ -f "$file" && ! -L "$file" ]] && head -c 2 "$file" | grep -q '#!'; then
    rm "$file"
  fi
done
# Links to the scripts just removed.
find "$output/bin" -type l ! -exec test -e {} \; -delete
stdlib=("$output"/lib/python"$PYTHON")
rm -rf "${stdlib[0]}"/{test,idlelib,tkinter,turtledemo,ensurepip,pydoc_data} \
  "${stdlib[0]}"/lib-dynload/_tkinter.* "$output"/lib/{tcl,tk,itcl,libtcl,libtk,thread}*
# pip came with CPython; uv installed everything, and nothing installs later.
rm -rf "${stdlib[0]}"/site-packages/{pip,pip-*.dist-info}
# The interpreter has CPython built into it, so the shared library beside it, and the
# headers for building against it, go too. A build whose interpreter loads the shared
# library would break without it, so that stops here.
if otool -L "$python" | grep -q 'libpython'; then
  echo "$python loads libpython; keep lib/libpython*.dylib" >&2
  exit 1
fi
rm -rf "$output"/lib/libpython*.dylib "$output"/include "$output"/lib/pkgconfig
# Nothing left may load what went.
if find "$output" -type f \( -name '*.so' -o -name '*.dylib' -o -perm -u+x \) -exec otool -L {} + 2>/dev/null |
  grep -E 'libpython|libtcl|libtk'; then
  echo "A file above loads a library this script removed." >&2
  exit 1
fi

find "$output" -name __pycache__ -type d -prune -exec rm -rf {} +
"$python" -m compileall -q -j 0 --invalidation-mode unchecked-hash "$output/lib"
"$python" -c "import medleyplay, sys; print('medleyplay', medleyplay.__version__, 'on Python', sys.version.split()[0])"
