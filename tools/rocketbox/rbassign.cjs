const fs = require('fs');
(async () => {
  const { NodeIO } = await import('@gltf-transform/core');
  const { ALL_EXTENSIONS } = await import('@gltf-transform/extensions');
  const { MeshoptDecoder, MeshoptEncoder } = await import('meshoptimizer');
  await MeshoptDecoder.ready; await MeshoptEncoder.ready;
  const [, , glbIn, texDir, glbOut] = process.argv;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  const doc = await io.read(glbIn);
  const root = doc.getRoot();

  const tex = (file) => doc.createTexture(file).setImage(fs.readFileSync(`${texDir}/${file}`)).setMimeType('image/png');
  const bodyTex = tex('body.png'), headTex = tex('head.png'), opaTex = tex('opacity.png');

  // FBX2glTF collapsed f001_head into f001_body, so the head primitive renders with the
  // body's UV set and texture. Rebuild one material per primitive, keyed by which
  // primitive actually carries the facial morph deltas.
  const mkMat = (name, texture, mask) => {
    const m = doc.createMaterial(name)
      .setBaseColorTexture(texture)
      .setBaseColorFactor([1, 1, 1, 1])
      .setRoughnessFactor(0.72)
      .setMetallicFactor(0);
    if (mask) m.setAlphaMode('MASK').setAlphaCutoff(0.4).setDoubleSided(true);
    return m;
  };
  const matBody = mkMat('f001_body', bodyTex, false);
  const matHead = mkMat('f001_head', headTex, false);
  const matOpa  = mkMat('f001_opacity', opaTex, true);

  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const targets = prim.listTargets();
      const morphMoves = targets.some((t) => {
        const a = t.getAttribute('POSITION'); if (!a) return false;
        for (let v = 0; v < a.getCount(); v += 11) {
          const e = a.getElement(v, []);
          if (Math.abs(e[0]) + Math.abs(e[1]) + Math.abs(e[2]) > 1e-6) return true;
        }
        return false;
      });
      const wasMask = prim.getMaterial()?.getAlphaMode() === 'MASK';
      const chosen = wasMask ? matOpa : morphMoves ? matHead : matBody;
      prim.setMaterial(chosen);
      console.log(`  prim verts=${prim.getAttribute('POSITION').getCount()} -> ${chosen.getName()}`);
    }
  }
  await io.write(glbOut, doc);
  console.log('  wrote', glbOut, (fs.statSync(glbOut).size / 1024 / 1024).toFixed(2), 'MB');
})().catch(e => { console.error(e); process.exit(1); });
