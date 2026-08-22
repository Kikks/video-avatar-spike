# Avatar assets

Eight models ship in `public/avatars/`, switchable live from the debug panel (press `` ` ``
→ *Avatar asset* → *Model*). They exist so you can judge lip sync by eye against the same
audio, which is the only way this question gets settled.

| Model | Visemes | Size (gzip) | Tris | Licence |
|---|---|---|---|---|
| **RocketBox — Ada** `rocketbox-f01.glb` | **15** + ARKit 52 + 48 FACS | 1.0 MB (599 KB) | 8.7k | **MIT** |
| **RocketBox — Kene** `rocketbox-m12.glb` | same rig | **624 KB** | 6.7k | **MIT** |
| **RocketBox — Zola** `rocketbox-fp02.glb` | same rig | 1.2 MB | 9.9k | **MIT** |
| **RocketBox — Ravi** `rocketbox-m10.glb` | same rig | 888 KB | 6.7k | **MIT** |
| Ready Player Me `rpm-brunette.glb` | 15 + ARKit 52 | 945 KB (689 KB) | 13.3k | CC BY-NC 4.0 |
| VRoid `vroid-anime.glb` | 5 vowels, exaggerated | 1.9 MB (0.9 MB) | 40.8k | VRoid terms |
| MPFB / MakeHuman `mpfb-cc0.glb` | 14 + ARKit 52 | 3.0 MB (1.9 MB) | 83.7k | CC0 / CC-BY |
| Face Cap scan `facecap.glb` | none (ARKit only) | 304 KB (201 KB) | 8.0k | unresolved |

**RocketBox is the recommendation**: MIT, the best rig, the smallest files, and 36 more
adults available through the one-command pipeline in [`tools/rocketbox/`](tools/rocketbox/).
The four here were picked off the contact sheet for visible variety.

## Why the original scan syncs badly — measured, not guessed

Facial morph amplitude, as a percentage of head height (`jawOpen` = how far the furthest
vertex travels at full influence):

| Shape | Face Cap scan | Ready Player Me |
|---|---|---|
| `jawOpen` / open-close axis | **19.74%** | — |
| `mouthFunnel` | 6.70% | — |
| `mouthPucker` | 5.61% | — |
| `mouthPress_L` | 5.10% | — |
| `tongueOut` | **0.00%** (target exists, no geometry) | — |
| `viseme_aa` | *(synthesised)* | 5.98% |
| `viseme_O` | *(synthesised)* | 7.54% |
| `viseme_E` / `viseme_I` | *(synthesised)* | 4.00% |
| `viseme_PP` (lips closed) | *(synthesised)* | 2.08% |

The scan's open-close axis is **3–4× stronger than every shape that distinguishes one
sound from another**. It is a hinge with detail work too faint to read, so whatever the
analyser decides, the face mostly just opens and closes. It is also solved-from-capture,
which is why the subtle shapes came out subtle — and why `tongueOut` is an empty target.

The other three ship a **complete pose per sound**, authored by a person. `viseme_O` is not
"jawOpen plus some funnel"; it *is* the O mouth. That is the difference, and it is the part
of this problem that buying a better asset actually fixes.

**What a better model does not fix:** which sound the analyser thinks it heard. Energy-band
analysis cannot tell a P from a B, and there are no phoneme timings in the Realtime API. See
question 1 in [FINDINGS.md](FINDINGS.md).

## ⚠️ Licences (read before shipping anything)

**None of the four is cleared for a commercial product except MPFB.**

- **Ready Player Me / `brunette.glb`** — CC BY-NC 4.0 per the TalkingHead repository that
  ships it. Non-commercial. Fine for this spike, not for a paid training product. RPM shut
  down its public creator and API on 31 January 2026, so you cannot mint new ones either.
- **VRoid** — permissive but not CC0; check the specific model's terms. Generating your own
  character in VRoid Studio puts you on much firmer ground than reusing someone else's.
- **MPFB / MakeHuman** — CC0 / CC-BY. **The one you can actually ship.**
- **Face Cap scan** — unresolved, as below.

### The Face Cap scan specifically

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

---

# Where to get better models

Ordered by how useful they are to *this* product, with the licence question front and centre
— because the technical fit was never the hard part.

### 1. Microsoft RocketBox — **MIT, 115 avatars** — ✅ tested, working, recommended
<https://github.com/microsoft/Microsoft-Rocketbox>

MIT licensed, so you can actually ship it. 40 rigged adult avatars (115 including children
and professions), diverse, professionally made — and the **best facial rig surveyed here**:
15 Oculus visemes + 52 ARKit blendshapes + 48 FACS action units, all authored.

`Female_Adult_01` is converted and in the app. At **996 KB and 8,732 triangles** it is the
smallest *and* the best-rigged of the five.

**It does not convert with off-the-shelf tools**, which is the catch. Two silent failures:
FBX2glTF writes all 175 blend-shape channels but **zeroes every vertex delta**, and glTF has
no TGA support so **every RocketBox texture is dropped without an error** — leaving a white,
bald, untextured model that looks converted. Both are fixable, and the pipeline that fixes
them is committed at [`tools/rocketbox/`](tools/rocketbox/) with a one-command script for
converting any of the other 39. Budget half a day if you want the full set.

### 2. MPFB / MakeHuman — **CC0 / CC-BY** — already working here
<https://github.com/makehumancommunity/mpfb2> · shipped as `mpfb-cc0.glb`

A Blender extension that generates humans from CC0/CC-BY assets, with a documented ARKit +
Oculus viseme setup. Free, commercially usable, and infinitely customisable — you author the
character rather than picking one. Cost: it is the heaviest model here (83.7k triangles, 3 MB)
and needs decimation for the low tier.

### 3. VRoid Studio — generate your own stylised character
<https://vroid.com/en/studio> · sample shipped as `vroid-anime.glb`

Free character creator, anime styling, exports VRM (which is glTF underneath and loads
directly). The mouth shapes are enormous and extremely readable — exactly the exaggeration
trick traditional animation uses. Only five vowels natively, but this repo's alias layer maps
them onto the canonical viseme names, and a community project retrofits the full ARKit 52
("Perfect Sync"): <https://github.com/hinzka/52blendshapes-for-VRoid-face> (no licence stated
— treat as reference, not as an asset to ship). Generating your own character in VRoid Studio
is the cleanest route to a *branded* character on a small budget.

### 4. Transfer blendshapes onto any character you already like
<https://github.com/digitalp/arkit-blendshape-tool> · and TalkingHead's
[`build-visemes-from-arkit.py`](https://github.com/met4citizen/TalkingHead/blob/main/blender/build-visemes-from-arkit.py)

These transfer the 52 ARKit shapes and 15 Oculus visemes from a reference GLB onto a target
GLB that lacks them. **This is the one that matters if you want your own brand character**:
commission or buy any model you like, then graft the blendshape set on. It also means the
choice of character stops being constrained by whose model happens to have visemes.

### 5. Commercial, if there is budget
- **Reallusion Character Creator 4** — full ARKit + viseme sets, production quality, paid.
- **Avaturn** (<https://avaturn.me>) — photo → avatar, free for non-commercial, commercial on request.
- **Avatar SDK** (<https://avatarsdk.com>) — photo → avatar as a paid service.

### Not worth pursuing
- **Ready Player Me** — public avatar creator and developer APIs shut down 31 January 2026.
  The model here predates that. Do not build on it.
- **Mixamo** — body rigs and animation only, no facial blendshapes.
- **Sketchfab / generic marketplaces** — most "avatar" models have no facial morph targets at
  all. Filter for ARKit/blendshapes explicitly or you will waste an afternoon.

### What to check before adopting any model

1. Does it have **15 Oculus visemes** (`viseme_aa` …) or at least the five vowels? Without
   them you are back to synthesising mouths from ARKit parts, which is what made the scan
   read as a hinge.
2. **Measure the amplitudes**, do not trust the target list — `tongueOut` existed on the scan
   and moved nothing. The script used for the tables above is worth keeping.
3. Is the licence usable **commercially**? This eliminated three of the four models here.
4. Triangle and texture budget for the low tier — MPFB needs decimating at 83.7k triangles.
5. Load it and look at it. Two of these needed loader fixes before they rendered correctly.

---

# Recommended configuration

Everything below is what the app now defaults to. The debug panel (`` ` ``) overrides all of it.

| Setting | Value | Why |
|---|---|---|
| **Avatar** | RocketBox (any of the four) | MIT, 15 authored visemes + ARKit 52, smallest files (624 KB–1.2 MB), best rig measured |
| **Shape source** | `transcript + audio timing` | Places bilabials **8.9× more densely** inside the right window than outside; the acoustic modes place them at 0.0 |
| **Text weight** | `0.85` | Swept: 0.40→1.8, 0.65→7.1, 0.85→8.9, 1.00→9.2. Plateaus past 0.85; 1.0 discards the acoustic fallback for 3% |
| **Material** | `stylised (matte)` | Photoreal at this fidelity reads uncanny; matte reads as a character |
| **Quality tier** | `auto` | Correctly picks low on mobile; override only to test |
| Smoothing / release | 0.40 / 0.22 | **Tuned by eye, not swept** — release is deliberately slower than attack so stop closures do not read as chatter |
| Jaw from energy | 0.18 | Amplitude follow on top of the authored shape |

## What the ranking is actually based on

Two different things, and they are worth separating:

- **The avatar choice is well evidenced.** Morph amplitudes were measured per shape across
  all eight models, and the licences are documented. RocketBox wins on rig, size and licence
  simultaneously — there is no trade-off to weigh.
- **The lipsync mode ranking is well evidenced for *placement*.** Bilabials and sibilants
  provably land in the right windows in transcript mode and provably do not in the acoustic
  modes. That is a correctness result, not a taste one.
- **The smoothing values are not evidenced.** They were set by eye early on, against the
  facecap scan, and never re-swept for models whose visemes are complete authored poses.
  If anyone tunes one more thing, tune these.

## What would change the recommendation

- **A non-English deployment.** The grapheme-to-viseme rules are English-only. Another
  language falls back to the acoustic blend, where RocketBox is still the right avatar but
  the mode ranking no longer holds.
- **A licence clearance for something better.** RocketBox is a 2020-era game-engine asset.
  If budget exists for Character Creator or a commissioned character, the blendshape
  transfer tool in the sourcing guide above puts the same rig on a better model.
- **Anyone actually watching it on a phone.** Every judgement here was made on a laptop.
