"""TGA -> PNG. glTF supports PNG/JPEG only, which is why FBX2glTF silently drops
RocketBox's TGA textures and leaves every material untextured."""
import sys
from PIL import Image
src, dst, size = sys.argv[1], sys.argv[2], int(sys.argv[3])
import os
if not os.path.exists(src) or os.path.getsize(src) < 128:
    print(f'  {src.split("/")[-1]}: absent — skipping (not every avatar has one)')
    raise SystemExit(0)
try:
    im = Image.open(src)
except Exception as e:
    print(f'  {src.split("/")[-1]}: not decodable ({e.__class__.__name__}) — skipping')
    raise SystemExit(0)
if im.size[0] > size:
    im = im.resize((size, size), Image.LANCZOS)
im.save(dst, 'PNG', optimize=False)
print(f'  {src.split("/")[-1]} -> {dst.split("/")[-1]} {im.size} {im.mode}')
