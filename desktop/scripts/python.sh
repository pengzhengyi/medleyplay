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
rm -rf "${stdlib[0]}"/{test,idlelib,tkinter,turtledemo,ensurepip} "$output"/lib/tcl* "$output"/lib/tk*

find "$output" -name __pycache__ -type d -prune -exec rm -rf {} +
"$python" -m compileall -q -j 0 --invalidation-mode unchecked-hash "$output/lib"
"$python" -c "import medleyplay, sys; print('medleyplay', medleyplay.__version__, 'on Python', sys.version.split()[0])"
