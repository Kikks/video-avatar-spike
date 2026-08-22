# Converting Microsoft RocketBox avatars to web-ready GLB

[Microsoft RocketBox](https://github.com/microsoft/Microsoft-Rocketbox) is **MIT licensed**
and ships 40 rigged adult avatars whose facial rig is the best of anything surveyed for this
spike: **15 Oculus visemes + 52 ARKit blendshapes + 48 FACS action units**, all authored.

It also does not convert cleanly with off-the-shelf tools, which is why these scripts exist.

## Two traps, both silent

1. **FBX2glTF writes the blend-shape channels but zeroes every vertex delta.** You get a
   model with 175 correctly-named morph targets that do absolutely nothing. The deltas *are*
   in the FBX (`Geometry`/`Shape` records with `Indexes` + `Vertices`); they have to be
   parsed out and re-injected. The shapes index FBX **control points** while the glTF has
   seam-split vertices, so the injector matches them **by position** (5672/5673 matched on
   the test avatar, at an auto-detected cm→m scale of 0.01).
2. **glTF has no TGA support, and RocketBox ships only TGA.** FBX2glTF drops all of them
   without failing, leaving a white, bald, untextured character. The textures must be
   converted to PNG and re-assigned. FBX2glTF also collapses `f001_head` into `f001_body`,
   so head and body end up sharing one material and one UV set — the assign step rebuilds
   one material per primitive, identifying the head as the primitive that carries the
   facial morph deltas.

## Usage

```bash
pnpm add -D fbx2gltf            # ships the x86_64 FBX2glTF binary (runs under Rosetta)
pip3 install pillow             # TGA decoding
./rbpipeline.sh Female_Adult_01 f001 ../../public/avatars/rocketbox-f01.glb
```

Arguments are the avatar folder name and its texture prefix; browse
`Assets/Avatars/Adults/` in the RocketBox repo for the other 39 (`Male_Adult_01` / `m001`
and so on). Do not clone that repo — it is 4.1 GB. The script fetches only the one FBX and
its seven textures.

Result for `Female_Adult_01`: **996 KB** (599 KB gzipped), 8,732 triangles, 173 working
morph targets on the head.

## Verify before trusting the output

Two separate silent failures were hit while building this, so check:

```bash
node checkprims.mjs out.glb     # nonZeroTargets must be > 0 on the head primitive
```

If every target reports `maxDelta=0.00000`, the injection step did not take.
