#!/usr/bin/env bash
# .actor/banner.png (1200x630), .actor/icon.png (512) and .actor/icon-250.png from the HTML and SVG here.
set -euo pipefail
cd "$(dirname "$0")"
out=../../.actor; tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
shot() { google-chrome --headless=new --hide-scrollbars --default-background-color=00000000 --user-data-dir="$tmp/$3" --window-size="$1" --screenshot="$(realpath "$out")/$2" "$4" >/dev/null 2>&1; }
for s in 512 250; do
  printf '<style>html,body{margin:0;background:transparent}svg{width:%spx;height:%spx;display:block}</style>%s' $s $s "$(cat icon-mark.svg)" > "$tmp/$s.html"
done
shot 1200,630 banner.png b "file://$PWD/banner.html" & a=$!
shot 512,512 icon.png i "file://$tmp/512.html" & b=$!
shot 250,250 icon-250.png j "file://$tmp/250.html" & c=$!
wait $a; wait $b; wait $c
