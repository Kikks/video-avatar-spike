const fs = require('fs');
const { execFileSync } = require('child_process');
(async () => {
  const { NodeIO } = await import('@gltf-transform/core');
  const { ALL_EXTENSIONS } = await import('@gltf-transform/extensions');
  const { MeshoptDecoder, MeshoptEncoder } = await import('meshoptimizer');
  await MeshoptDecoder.ready; await MeshoptEncoder.ready;

  const [, , glbIn, fbxIn, glbOut] = process.argv;
  // names, in the order FBX2glTF emitted the targets
  const names = execFileSync('python3', ['fbxnames.py', fbxIn], { encoding: 'utf8' })
    .trim().split('\n').slice(1);

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  const doc = await io.read(glbIn);
  const root = doc.getRoot();

  for (const mesh of root.listMeshes()) {
    const n = mesh.listPrimitives()[0]?.listTargets().length ?? 0;
    if (!n) continue;
    if (n !== names.length) { console.warn(`  ! mesh has ${n} targets but FBX named ${names.length} — skipping`); continue; }
    // Name the PrimitiveTargets, not the mesh extras: gltf-transform regenerates
    // extras.targetNames from these on write, so setting extras directly is discarded.
    for (const prim of mesh.listPrimitives()) {
      prim.listTargets().forEach((t, i) => t.setName(names[i]));
    }
    console.log(`  named ${n} targets on "${mesh.getName()}"`);
  }
  await io.write(glbOut, doc);
  console.log('wrote', glbOut, (fs.statSync(glbOut).size / 1024 / 1024).toFixed(2), 'MB');
})().catch(e => { console.error(e); process.exit(1); });
