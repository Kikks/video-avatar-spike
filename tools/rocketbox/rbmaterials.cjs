const fs = require('fs');
(async () => {
  const { NodeIO } = await import('@gltf-transform/core');
  const { ALL_EXTENSIONS } = await import('@gltf-transform/extensions');
  const { MeshoptDecoder, MeshoptEncoder } = await import('meshoptimizer');
  await MeshoptDecoder.ready; await MeshoptEncoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  const doc = await io.read(process.argv[2]);
  for (const mat of doc.getRoot().listMaterials()) {
    const name = (mat.getName() || '').toLowerCase();
    // RocketBox packs hair, eyelashes and eyebrows into one alpha-cutout material.
    // FBX2glTF discards the TransparentColor texture, so they render as opaque slabs.
    if (name.includes('opacity')) {
      mat.setAlphaMode('MASK').setAlphaCutoff(0.5).setDoubleSided(true);
      const base = mat.getBaseColorTexture();
      if (base) mat.setBaseColorTexture(base); // keep; alpha lives in its A channel
      console.log(`  ${mat.getName()}: alphaMode=MASK, doubleSided`);
    }
    mat.setRoughnessFactor(0.75).setMetallicFactor(0);
    // FBX2glTF can leave a tinted baseColorFactor that fights the texture.
    if (mat.getBaseColorTexture()) mat.setBaseColorFactor([1, 1, 1, 1]);
  }
  await io.write(process.argv[3], doc);
  console.log('  materials fixed ->', process.argv[3]);
})().catch(e => { console.error(e); process.exit(1); });
