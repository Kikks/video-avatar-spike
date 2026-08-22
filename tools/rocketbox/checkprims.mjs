import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(process.argv[2]);
for (const mesh of doc.getRoot().listMeshes()) {
  mesh.listPrimitives().forEach((prim, pi) => {
    const targets = prim.listTargets();
    const pos = prim.getAttribute('POSITION');
    if (!targets.length) { console.log(`prim ${pi}: verts=${pos?.getCount()} targets=0`); return; }
    let nonzero = 0, maxAll = 0;
    const named = [];
    targets.forEach((t, ti) => {
      const a = t.getAttribute('POSITION'); if (!a) return;
      let m = 0;
      for (let v = 0; v < a.getCount(); v++) { const e = a.getElement(v, []); const L = Math.hypot(e[0],e[1],e[2]); if (L > m) m = L; }
      if (m > 1e-6) { nonzero++; if (m > maxAll) maxAll = m; }
      const nm = t.getName() || '';
      if (/AA_VI_(01_PP|10_aa|13_O)|AK_25_JawOpen/.test(nm)) named.push(`${nm.replace('blendShape1.','')}=${m.toFixed(5)}`);
    });
    console.log(`prim ${pi}: verts=${pos.getCount()} targets=${targets.length} nonZeroTargets=${nonzero} maxDelta=${maxAll.toFixed(5)}`);
    if (named.length) console.log('   ', named.join('  '));
  });
}
