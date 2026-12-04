#!/usr/bin/env bash
# 生成内置示例短片 public/sample.mp4（1280x720 / 30fps / 12s / H.264）。
# 三段各 4 秒，画面里用黄色框模拟“人物”、底部深色条模拟“字幕区”，
# 并标注 SHOT 1/2/3，方便校样时在 4s、8s 切分并录入保留区。
#
# 用法：
#   FFMPEG_BIN=/path/to/ffmpeg bash scripts/generate-sample.sh
# 或 PATH 中已有 ffmpeg 时直接：bash scripts/generate-sample.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/public/sample.mp4"
FFMPEG_BIN="${FFMPEG_BIN:-ffmpeg}"
FONT="${FONT:-/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf}"

mkdir -p "$ROOT/public"

DRAWTEXT=""
FILTERS="$("$FFMPEG_BIN" -hide_banner -filters 2>/dev/null || true)"
if [ -r "$FONT" ] && printf '%s' "$FILTERS" | grep -q 'drawtext'; then
  DRAWTEXT=1
fi

LABELS=""
if [ -n "$DRAWTEXT" ]; then
  LABELS=",drawtext=fontfile='$FONT':text='SHOT 1':fontsize=56:fontcolor=white:borderw=4:bordercolor=black:x=(w-text_w)/2:y=26:enable='between(t,0,4)'"
  LABELS="$LABELS,drawtext=fontfile='$FONT':text='SHOT 2':fontsize=56:fontcolor=white:borderw=4:bordercolor=black:x=(w-text_w)/2:y=26:enable='between(t,4,8)'"
  LABELS="$LABELS,drawtext=fontfile='$FONT':text='SHOT 3':fontsize=56:fontcolor=white:borderw=4:bordercolor=black:x=(w-text_w)/2:y=26:enable='between(t,8,12)'"
  LABELS="$LABELS,drawtext=fontfile='$FONT':text='SUBTITLE BAND':fontsize=30:fontcolor=white:borderw=2:bordercolor=black:x=40:y=652"
fi

# 三个镜头的“人物”框位置不同（左/中/右），对应不同保留区
PERSON_BOXES=""
# shot1 人物在左
PERSON_BOXES="$PERSON_BOXES,drawbox=x=110:y=170:w=250:h=430:color=0xfbbf24@0.16:t=fill:enable='between(t,0,4)'"
PERSON_BOXES="$PERSON_BOXES,drawbox=x=110:y=170:w=250:h=430:color=0xfbbf24@0.9:t=4:enable='between(t,0,4)'"
# shot2 人物居中
PERSON_BOXES="$PERSON_BOXES,drawbox=x=515:y=170:w=250:h=430:color=0xfbbf24@0.16:t=fill:enable='between(t,4,8)'"
PERSON_BOXES="$PERSON_BOXES,drawbox=x=515:y=170:w=250:h=430:color=0xfbbf24@0.9:t=4:enable='between(t,4,8)'"
# shot3 人物在右
PERSON_BOXES="$PERSON_BOXES,drawbox=x=920:y=170:w=250:h=430:color=0xfbbf24@0.16:t=fill:enable='between(t,8,12)'"
PERSON_BOXES="$PERSON_BOXES,drawbox=x=920:y=170:w=250:h=430:color=0xfbbf24@0.9:t=4:enable='between(t,8,12)'"

# 底部通栏字幕带
SUB_BAND=",drawbox=x=0:y=636:w=1280:h=84:color=0x000000@0.62:t=fill"

"$FFMPEG_BIN" -y -hide_banner -loglevel error \
  -f lavfi -i "testsrc2=size=1280x720:rate=30:duration=12" \
  -vf "scale=1280:720,format=yuv420p${SUB_BAND}${PERSON_BOXES}${LABELS}" \
  -c:v libx264 -profile:v high -level 4.0 -crf 21 -preset medium \
  -movflags +faststart -an "$OUT"

echo "generated: $OUT ($(stat -c%s "$OUT") bytes)"
