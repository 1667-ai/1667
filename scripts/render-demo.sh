#!/bin/sh

# Renders the product demo into demo-out/, which is not committed.
#
# The homepage artifacts come out of one terminal recording, and the README GIF
# starts with the same recording, so the README and the homepage can never
# drift apart:
#
#   1667-demo.mp4         the full 29.5s terminal recording, re-encoded for the web
#   1667-demo-poster.png  the frame the homepage shows before playback
#   1667-web-demo.mp4     the web UI recording, `1667 web --demo` in Chrome
#   demo.gif              the README hero: the terminal, then the web UI, framed
#
# It needs vhs, ffmpeg, Bun, Chrome, and python3 with Pillow for the chrome.
#
# The homepage consumes the first two through its own scripts/render-demo.sh.
# The GIF is published to 1667.ai under a revision-carrying name, because the
# README embeds an absolute URL: npmjs.com renders that README too and drops
# relative paths, and GitHub's camo proxy caches an overwritten file for far
# too long to update one in place.

set -eu

out_dir="demo-out"
demo_mp4="$out_dir/1667-demo.mp4"
web_mp4="$out_dir/1667-web-demo.mp4"
demo_gif="$out_dir/demo.gif"
font="${DEMO_FONT:-$HOME/Library/Fonts/BerkeleyMono-Regular.ttf}"
temp_dir="$(mktemp -d "${TMPDIR:-/tmp}/1667-demo.XXXXXX")"

trap 'rm -rf "$temp_dir"' EXIT

mkdir -p "$out_dir"
vhs scripts/demo.tape

ffmpeg -v error -i "$demo_mp4" \
  -c:v libx264 -preset slow -crf 24 \
  -pix_fmt yuv420p -movflags +faststart \
  "$temp_dir/1667-demo.mp4"
mv "$temp_dir/1667-demo.mp4" "$demo_mp4"

bun scripts/record-web-demo.ts

# The GIF carries the homepage's terminal chrome. That frame is CSS on the site
# and cannot be on GitHub or npm, so it is drawn once per half and composited
# under each recording. The MP4s above stay bare: the site draws its own.
terminal_chrome="$temp_dir/terminal-chrome.png"
web_chrome="$temp_dir/web-chrome.png"
if [ ! -f "$font" ]; then
  echo "Berkeley Mono not found at $font" >&2
  echo "set DEMO_FONT to its path; the tape needs the same font" >&2
  exit 1
fi
offset="$(python3 scripts/demo-chrome.py "$font" "$terminal_chrome" "1667 · terminal")"
python3 scripts/demo-chrome.py "$font" "$web_chrome" "1667 web · browser" > /dev/null
chrome_x="${offset% *}"
chrome_y="${offset#* }"

# The terminal half stops after the path map opens, which is the beat that
# separates 1667 from a chat box. The keyboard reference after it is in the
# README as text. The web half then shows the same story in the browser, and
# a half-second fade joins the two.
#
# 800px wide at 10fps keeps Berkeley Mono and the web UI's serif legible
# while the file stays near 3 MB. GitHub renders README images at roughly
# 890px, so a wider source buys display sharpness the reader never sees.
terminal_seconds=17.5
fade_seconds=0.5
fade_offset="$(echo "$terminal_seconds - $fade_seconds" | bc)"
ffmpeg -v error -y \
  -loop 1 -i "$terminal_chrome" -t "$terminal_seconds" -i "$demo_mp4" \
  -loop 1 -i "$web_chrome" -i "$web_mp4" -filter_complex \
  "[0][1]overlay=$chrome_x:$chrome_y:shortest=1,fps=24,format=yuv444p,settb=AVTB[terminal];\
[2][3]overlay=$chrome_x:$chrome_y:shortest=1,fps=24,format=yuv444p,settb=AVTB[web];\
[terminal][web]xfade=transition=fade:duration=$fade_seconds:offset=$fade_offset,\
fps=10,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];\
[b][p]paletteuse=dither=bayer:bayer_scale=3" \
  "$demo_gif"

printf '\n%s\n' "wrote:"
ls -lh "$out_dir"
printf '\n%s\n' "To publish the GIF, copy it into the homepage as the next revision:"
printf '%s\n' "  cp $demo_gif ../1667-homepage/public/demo-<n>.gif"
printf '%s\n' "then update the README link and the homepage _headers rule."
