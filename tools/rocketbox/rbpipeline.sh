#!/bin/bash
# Convert one Microsoft RocketBox avatar (MIT) into a web-ready GLB with working
# blend shapes. FBX2glTF emits the blend-shape channels but ZEROES their vertex
# deltas, so the deltas are recovered from the FBX and re-injected by position match.
set -e
NAME="$1"                       # e.g. Female_Adult_01
PREFIX="$2"                     # texture prefix, e.g. f001
OUT="$3"                        # output glb
RB=https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/master/Assets/Avatars/Adults/$NAME
W=rbwork/$NAME
mkdir -p "$W/Textures"

echo "[1/5] fetching FBX + textures"
[ -f "$W/$NAME_facial.fbx" ] || curl -sSL -o "$W/${NAME}_facial.fbx" "$RB/Export/${NAME}_facial.fbx"
for T in body_color body_normal body_specular head_color head_normal head_specular opacity_color; do
  [ -f "$W/Textures/${PREFIX}_$T.tga" ] || curl -sSL -o "$W/Textures/${PREFIX}_$T.tga" "$RB/Textures/${PREFIX}_$T.tga" &
done; wait

echo "[2/5] FBX -> glTF"
./node_modules/fbx2gltf/bin/Darwin/FBX2glTF -i "$W/${NAME}_facial.fbx" -o "$W/raw" --binary --pbr-metallic-roughness 2>&1 | grep -E "^Wrote|Warning: Mat" || true

echo "[3/5] recovering blend-shape names + deltas from the FBX"
python3 fbxextract.py "$W/${NAME}_facial.fbx" "$W/shapes.bin" 
node rbfinish.cjs "$W/raw.glb" "$W/${NAME}_facial.fbx" "$W/named.glb" | tail -2
node rbinject.cjs "$W/named.glb" "$W/shapes.bin" "$W/shapes.glb" | tail -2

echo "[4/5] fixing materials (hair/lashes are alpha-cutout; FBX2glTF drops that)"
node rbmaterials.cjs "$W/shapes.glb" "$W/fixed.glb"

echo "[5/5] optimising"
npx -y @gltf-transform/cli@latest optimize "$W/fixed.glb" "$OUT" --texture-compress webp --texture-size 1024 --compress meshopt --simplify false 2>&1 | tail -1
