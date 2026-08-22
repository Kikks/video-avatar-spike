# Avatar asset

## What is in the repo

`public/avatars/facecap.glb` — a head-and-neck scan with the full ARKit 52-blendshape set.

| | |
|---|---|
| **Source file** | `examples/models/gltf/facecap.glb` from the [three.js repository](https://github.com/mrdoob/three.js) (`dev` branch, fetched 2026-08-22) |
| **Original author** | Credited in `webgl_morphtargets_face.html` as *"model by Face Cap"* → [bannaflak.com/face-cap](https://www.bannaflak.com/face-cap). Face Cap is an iOS facial-capture app; this is one of its export samples. |
| **Licence** | **Unresolved — see the warning below.** |
| **Size (as shipped here)** | 311,328 bytes on disk; **201 KB transferred** (gzip, measured in the browser) |
| **Size (upstream original)** | 332,808 bytes |
| **Triangles** | **8,042** total |
| **Meshes** | 4: `mesh_2` head (5,032 tris, **52 morph targets**), `mesh_0`/`mesh_1` eyes (960 tris each), `mesh_3` teeth (1,090 tris) |
| **Texture** | one 1024×1024 base-colour map, WebP, 22.7 KB. No normal/roughness/AO maps. |
| **Compression** | `EXT_meshopt_compression` + `KHR_mesh_quantization` (geometry), `EXT_texture_webp` (texture) |
| **Draw calls** | 9 at high tier (includes the shadow pass), 6 at low tier |

Comfortably inside the brief's budget (< 5 MB, 1K texture, tens of thousands of triangles).

## ⚠️ Licence is NOT cleared for production

The three.js repository is MIT-licensed, and this file ships inside it, but MIT covers
the *library source*; bundled example assets frequently carry their own terms. I could
not find an explicit licence grant for this specific GLB — no `LICENSE` beside the model,
no statement on the Face Cap site covering redistribution of its sample exports.

**Treat this asset as spike-only.** Before anything ships, either get written permission
from Face Cap/Bannaflak, or replace the model. Do not let it drift into production on the
assumption that "it came from three.js, so it's MIT."

## Morph targets it exposes

52 ARKit blendshapes, named with `_L` / `_R` suffixes rather than `Left` / `Right`:

```
browInnerUp, browDown_L/R, browOuterUp_L/R,
eyeLookUp_L/R, eyeLookDown_L/R, eyeLookIn_L/R, eyeLookOut_L/R,
eyeBlink_L/R, eyeSquint_L/R, eyeWide_L/R,
cheekPuff, cheekSquint_L/R, noseSneer_L/R,
jawOpen, jawForward, jawLeft, jawRight,
mouthFunnel, mouthPucker, mouthLeft, mouthRight,
mouthRollUpper, mouthRollLower, mouthShrugUpper, mouthShrugLower, mouthClose,
mouthSmile_L/R, mouthFrown_L/R, mouthDimple_L/R,
mouthUpperUp_L/R, mouthLowerDown_L/R, mouthPress_L/R, mouthStretch_L/R,
tongueOut
```

`lib/morphs.ts` normalises these onto canonical ARKit names, so `_L`/`_R`, `Left`/`Right`,
namespaced (`blendShape1.jawOpen`) and Oculus/RPM (`viseme_aa`) conventions all work
without touching the driver code. The debug panel reports which convention was detected
and lists any ARKit shape the model is missing (this one is missing none).

## How it was prepared

The upstream file uses a KTX2/ETC1S texture, which needs a Basis transcoder at runtime and
adds a second decoder dependency. It was re-encoded to WebP:

1. Transcode KTX2 → PNG with the Basis transcoder that ships with three.js.
2. `gltf-transform` `textureCompress` → WebP q82, then `dedup` + `prune`.
3. Re-apply `EXT_meshopt_compression`.

**A warning for whoever repeats this.** The obvious pipeline —
`gltf-transform webp` then `gltf-transform meshopt` — silently destroyed the model:
`meshopt` re-quantized `POSITION` to normalised `Int16`, and the decoder bundled with
`three-stdlib` (which `drei`'s `useGLTF` uses) decoded every vertex to `(0,0,0)`. No error,
no warning — just an invisible model and a bounding box of zero. Two independent fixes were
needed, and both are load-bearing:

- Keep the original quantization (`textureCompress` alone preserves it) rather than
  re-encoding geometry that was already meshopt-compressed.
- Load with **three's own `GLTFLoader` + the `MeshoptDecoder` bundled with the same three
  version** (`components/Avatar.tsx`), not `drei`'s `useGLTF`, whose decoder comes from
  `three-stdlib` and lagged the codec `gltf-transform` emits.

## What a production asset needs that this one lacks

- **A cleared licence** (above). This is the blocking item.
- **Shoulders and a torso.** This is a head-and-neck scan only. The bust in the scene is a
  procedural cylinder and squashed sphere — fine at this crop, useless if the camera pulls back.
- **Hair.** The model is bald, which reads as "medical scan", not "colleague".
- **Better material inputs.** One 1024² base-colour map, no normal/roughness/AO. The albedo
  is a near-neutral grey, so the warm skin tone is a colour multiplier applied at runtime —
  a hack that works at this framing and will not survive closer inspection or relighting.
- **Deliberate stylisation.** This is a photoreal-ish scan pushed toward matte; the brief
  asks for "well-crafted animated character". A purpose-built stylised model would land the
  intended tone instead of approximating it.
- **A rigged neck/jaw**, so head turns and jaw motion are skeletal rather than a rotated
  group plus morph targets.
- **Character variety.** One face cannot carry three scenarios, let alone a product.
