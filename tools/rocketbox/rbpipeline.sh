#!/bin/bash
# Convert one Microsoft RocketBox avatar (MIT) into a web-ready GLB with working
# blend shapes AND textures. Two silent failures are worked around here:
#  1. FBX2glTF emits the blend-shape channels but ZEROES their vertex deltas.
#  2. glTF has no TGA support, so every RocketBox texture is dropped without an error.
set -e
NAME="$1"; PREFIX="$2"; OUT="$3"
RB=https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/master/Assets/Avatars/Adults/$NAME
W=rbwork/$NAME
mkdir -p "$W/Textures" "$W/png"

echo "[1/6] fetching FBX + textures ($NAME, $PREFIX)"
[ -f "$W/${NAME}_facial.fbx" ] || curl -sSL -o "$W/${NAME}_facial.fbx" "$RB/Export/${NAME}_facial.fbx"
for T in body_color body_normal body_specular head_color head_normal head_specular opacity_color; do
  [ -f "$W/Textures/${PREFIX}_$T.tga" ] || curl -sSL -o "$W/Textures/${PREFIX}_$T.tga" "$RB/Textures/${PREFIX}_$T.tga" &
done; wait

echo "[2/6] FBX -> glTF"
./node_modules/fbx2gltf/bin/Darwin/FBX2glTF -i "$W/${NAME}_facial.fbx" -o "$W/raw" --binary --pbr-metallic-roughness >/dev/null 2>&1

echo "[3/6] recovering blend-shape names + deltas"
python3 fbxextract.py "$W/${NAME}_facial.fbx" "$W/shapes.bin" | sed 's/^/      /'
node rbfinish.cjs "$W/raw.glb" "$W/${NAME}_facial.fbx" "$W/named.glb" | grep named | sed 's/^/      /'
node rbinject.cjs "$W/named.glb" "$W/shapes.bin" "$W/shapes.glb" | grep matched | sed 's/^/      /'

echo "[4/6] TGA -> PNG"
python3 rbtex.py "$W/Textures/${PREFIX}_body_color.tga"    "$W/png/body.png"    1024 | sed 's/^/    /'
python3 rbtex.py "$W/Textures/${PREFIX}_head_color.tga"    "$W/png/head.png"    1024 | sed 's/^/    /'
python3 rbtex.py "$W/Textures/${PREFIX}_opacity_color.tga" "$W/png/opacity.png" 1024 | sed 's/^/    /'

echo "[5/6] rebuilding materials per primitive"
node rbassign.cjs "$W/shapes.glb" "$W/png" "$W/textured.glb" | grep prim | sed 's/^/    /'

echo "[6/6] optimising"
npx -y @gltf-transform/cli@latest optimize "$W/textured.glb" "$OUT" --texture-compress webp --texture-size 1024 --compress meshopt --simplify false 2>&1 | tail -1 | sed 's/^/    /'
node checkprims.mjs "$OUT" | grep -E "nonZeroTargets=[1-9]" | sed 's/^/    OK /'
