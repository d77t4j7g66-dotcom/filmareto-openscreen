#!/usr/bin/env bash
# Test clips for the portrait and rotated camera feature (crates/compositor/tests/portrait_camera_e2e.rs).
#
# An upright test card, drawn with Pillow (this ffmpeg build has no drawtext): a big red arrow
# pointing up in the upper half, the word TOP above it, a green disc marked L at the left and a
# blue disc marked R at the right (both at mid-height), BOTTOM at the foot, and a white square
# moving along the bottom so every frame differs. Written as:
#
#   portrait_1080x1920_hevc.mov     1080x1920 HEVC, upright (what a DJI Pocket 4P delivers)
#   sideways_1920x1080_hevc.mov     1920x1080 HEVC, the card turned a quarter counter-clockwise
#                                   (a camera on its side); 90 degrees clockwise makes it upright
#   sideways_1920x1080_main10.mov   the same in HEVC Main 10 (10-bit)
#   tagged_minus90_hevc.mov         the sideways frames plus a -90 container rotation tag (a phone
#                                   clip: players show it upright with no user turn)
#   screen_1920x1080_h264.mp4       a flat dark "screen" for the screen-plus-camera cases (flat, so
#                                   none of its pixels can pass for the card's red, green or blue)
#
# 2 s at 30 fps each, no audio. Usage: make-portrait-test-clips.sh [output dir]
# (default: $TMPDIR/openscreen-portrait-clips). Idempotent: a stamp holding this script's hash
# says the files are current, and they are only rebuilt when the script changes or a file is
# missing. Nothing here is committed: the clips are generated on demand.
#
# Exit codes: 0 done; 3 a required tool or capability is missing (ffmpeg, ffprobe, libx264,
# libx265 with Main 10, -display_rotation, ffprobe's rotation side data, python3 + Pillow with
# textbbox), probed up front with a one-line reason on stderr, and the Rust test skips on it;
# anything else is a real failure.

set -euo pipefail

MISSING=3
die_missing() { echo "make-portrait-test-clips: missing tool or capability: $*" >&2; exit "$MISSING"; }
die() { echo "make-portrait-test-clips: $*" >&2; exit 1; }

out="${1:-${TMPDIR:-/tmp}/openscreen-portrait-clips}"

command -v ffmpeg >/dev/null 2>&1 || die_missing "ffmpeg"
command -v ffprobe >/dev/null 2>&1 || die_missing "ffprobe"
command -v python3 >/dev/null 2>&1 || die_missing "python3"
python3 -c 'import PIL' >/dev/null 2>&1 || die_missing "Pillow (python3 -m pip install Pillow)"
ffmpeg -hide_banner -encoders 2>/dev/null | grep -q ' libx265 ' || die_missing "ffmpeg built with libx265"
ffmpeg -hide_banner -encoders 2>/dev/null | grep -q ' libx264 ' || die_missing "ffmpeg built with libx264"

# Capabilities, tried on tiny files, so an older ffmpeg or Pillow is a skip, not a failure.
probe_dir=""
work=""
cleanup() { rm -rf "${probe_dir:-}" "${work:-}"; }
trap cleanup EXIT
probe_dir="$(mktemp -d "${TMPDIR:-/tmp}/openscreen-clip-probe.XXXXXX")"
python3 - >/dev/null 2>&1 <<'PY' || die_missing "Pillow with ImageDraw.textbbox (Pillow >= 8)"
from PIL import Image, ImageDraw, ImageFont
d = ImageDraw.Draw(Image.new("RGB", (8, 8)))
d.textbbox((0, 0), "T", font=ImageFont.load_default())
PY
ffmpeg -hide_banner -loglevel error -y -f lavfi -i "color=s=64x32:d=0.1:r=10" -pix_fmt yuv420p10le \
  -c:v libx265 -profile:v main10 -x265-params log-level=error -tag:v hvc1 "$probe_dir/p10.mov" >/dev/null 2>&1 \
  || die_missing "ffmpeg's libx265 cannot encode HEVC Main 10"
ffmpeg -hide_banner -loglevel error -y -display_rotation:v:0 -90 -i "$probe_dir/p10.mov" -c copy \
  "$probe_dir/tagged.mov" >/dev/null 2>&1 || die_missing "ffmpeg without -display_rotation (ffmpeg >= 7)"
[[ "$(ffprobe -v error -select_streams v:0 -show_entries stream_side_data=rotation -of default=nw=1:nk=1 \
  "$probe_dir/tagged.mov" 2>/dev/null | head -1)" == "-90" ]] \
  || die_missing "ffprobe does not report stream_side_data=rotation as -90"

script_hash="$(shasum -a 256 "$0" | cut -d' ' -f1)"
files=(portrait_1080x1920_hevc.mov sideways_1920x1080_hevc.mov sideways_1920x1080_main10.mov
       tagged_minus90_hevc.mov screen_1920x1080_h264.mp4)

current=1
[[ -f "$out/.stamp" && "$(cat "$out/.stamp")" == "$script_hash" ]] || current=0
for f in "${files[@]}"; do [[ -s "$out/$f" ]] || current=0; done
if [[ $current == 1 ]]; then
  echo "make-portrait-test-clips: up to date in $out"
  exit 0
fi

mkdir -p "$out"
rm -f "$out/.stamp"
work="$(mktemp -d "$out/.work.XXXXXX")"

# The card, 1080x1920, upright. Geometry the test relies on (in card pixels):
#   red arrow: x 340..740, y 330..900 (upper half only, horizontally centred)
#   L disc: centre (170, 1100), radius 120, green; R disc: centre (910, 1100), radius 120, blue
#   moving square: 120x120, white, y 1560..1680
python3 - "$work/card.png" <<'PY'
import sys
from PIL import Image, ImageDraw, ImageFont

W, H = 1080, 1920
img = Image.new("RGB", (W, H), (96, 96, 96))
d = ImageDraw.Draw(img)

def font(size):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # Pillow < 10.1 has no sized default font
        return ImageFont.load_default()

def centred_text(text, y, size, fill):
    f = font(size)
    box = d.textbbox((0, 0), text, font=f)
    d.text(((W - (box[2] - box[0])) / 2 - box[0], y - box[1]), text, font=f, fill=fill)

# Arrow pointing up: a triangle head and a shaft, pure red.
red = (230, 20, 20)
d.polygon([(540, 330), (740, 600), (340, 600)], fill=red)
d.rectangle([460, 600, 620, 900], fill=red)
centred_text("TOP", 90, 170, (255, 255, 255))
# L and R discs at mid-height, letters in black.
for cx, colour, letter in ((170, (20, 200, 20), "L"), (910, (20, 60, 230), "R")):
    d.ellipse([cx - 120, 1100 - 120, cx + 120, 1100 + 120], fill=colour)
    f = font(150)
    box = d.textbbox((0, 0), letter, font=f)
    d.text((cx - (box[2] - box[0]) / 2 - box[0], 1100 - (box[3] - box[1]) / 2 - box[1]), letter, font=f, fill=(0, 0, 0))
centred_text("BOTTOM", 1740, 120, (255, 255, 255))
img.save(sys.argv[1])
PY

ff() { ffmpeg -hide_banner -loglevel error -y "$@"; }
# The moving square: 120x120 white, sliding from x=60 to the right along the bottom.
moving="[0][1]overlay=x=60+12*n:y=1560:shortest=1"
x265=(-c:v libx265 -preset ultrafast -crf 28 -x265-params log-level=error -tag:v hvc1)

ff -loop 1 -framerate 30 -t 2 -i "$work/card.png" -f lavfi -i "color=c=white:s=120x120:r=30:d=2" \
   -filter_complex "$moving,format=yuv420p" "${x265[@]}" "$work/portrait_1080x1920_hevc.mov"
ff -loop 1 -framerate 30 -t 2 -i "$work/card.png" -f lavfi -i "color=c=white:s=120x120:r=30:d=2" \
   -filter_complex "$moving,transpose=cclock,format=yuv420p" "${x265[@]}" "$work/sideways_1920x1080_hevc.mov"
ff -loop 1 -framerate 30 -t 2 -i "$work/card.png" -f lavfi -i "color=c=white:s=120x120:r=30:d=2" \
   -filter_complex "$moving,transpose=cclock,format=yuv420p10le" "${x265[@]}" -profile:v main10 \
   "$work/sideways_1920x1080_main10.mov"
ff -display_rotation:v:0 -90 -i "$work/sideways_1920x1080_hevc.mov" -c copy "$work/tagged_minus90_hevc.mov"
ff -f lavfi -i "color=c=0x202830:size=1920x1080:rate=30:duration=2" -c:v libx264 -preset ultrafast -pix_fmt yuv420p \
   "$work/screen_1920x1080_h264.mp4"

# Check what was written before calling it done.
probe() { ffprobe -v error -select_streams v:0 -show_entries "$1" -of default=nw=1:nk=1 "$2" | tr '\n' ' ' | sed 's/ *$//'; }
expect() { # file, entries, wanted
  local got; got="$(probe "$2" "$work/$1")"
  [[ "$got" == "$3" ]] || die "$1: $2 is '$got', expected '$3'"
}
expect portrait_1080x1920_hevc.mov stream=codec_name,width,height,pix_fmt "hevc 1080 1920 yuv420p"
expect sideways_1920x1080_hevc.mov stream=codec_name,width,height,pix_fmt "hevc 1920 1080 yuv420p"
expect sideways_1920x1080_main10.mov stream=codec_name,profile,width,height,pix_fmt "hevc Main 10 1920 1080 yuv420p10le"
expect tagged_minus90_hevc.mov stream=codec_name,width,height "hevc 1920 1080"
expect tagged_minus90_hevc.mov stream_side_data=rotation "-90"
for f in portrait_1080x1920_hevc.mov sideways_1920x1080_hevc.mov sideways_1920x1080_main10.mov; do
  [[ -z "$(probe stream_side_data=rotation "$work/$f")" ]] || die "$f carries a rotation tag"
done
for f in "${files[@]}"; do
  n="$(ffprobe -v error -count_frames -select_streams v:0 -show_entries stream=nb_read_frames -of default=nw=1:nk=1 "$work/$f")"
  [[ "$n" == 60 ]] || die "$f has $n frames, expected 60"
done

for f in "${files[@]}"; do mv -f "$work/$f" "$out/$f"; done
cp "$work/card.png" "$out/card.png"
echo "$script_hash" > "$out/.stamp"
echo "make-portrait-test-clips: wrote ${#files[@]} clips to $out"
