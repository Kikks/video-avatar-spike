const fs = require('fs');
(async () => {
  const { NodeIO } = await import('@gltf-transform/core');
  const { ALL_EXTENSIONS } = await import('@gltf-transform/extensions');
  const { MeshoptDecoder, MeshoptEncoder } = await import('meshoptimizer');
  await MeshoptDecoder.ready; await MeshoptEncoder.ready;
  const [, , glbIn, binIn, glbOut] = process.argv;

  // ---- sidecar: control points + per-shape (indices, deltas) -------------------
  const buf = fs.readFileSync(binIn);
  const meta = JSON.parse(fs.readFileSync(binIn + '.json', 'utf8'));
  let o = 0;
  const nCP = buf.readUInt32LE(o); o += 4;
  const nShapes = buf.readUInt32LE(o); o += 4;
  const cp = new Float64Array(nCP * 3);
  for (let i = 0; i < nCP * 3; i++) { cp[i] = buf.readDoubleLE(o); o += 8; }
  const shapes = [];
  for (let s = 0; s < nShapes; s++) {
    const n = buf.readUInt32LE(o); o += 4;
    const idx = new Int32Array(n);
    for (let i = 0; i < n; i++) { idx[i] = buf.readInt32LE(o); o += 4; }
    const d = new Float64Array(n * 3);
    for (let i = 0; i < n * 3; i++) { d[i] = buf.readDoubleLE(o); o += 8; }
    shapes.push({ name: meta[s].name, idx, d });
  }
  console.log(`sidecar: ${nCP} control points, ${nShapes} shapes`);

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  const doc = await io.read(glbIn);
  const root = doc.getRoot();

  // ---- scale: FBX is authored in cm, the converter emits metres ----------------
  let fbxMaxY = -Infinity, fbxMinY = Infinity;
  for (let i = 1; i < cp.length; i += 3) { if (cp[i] > fbxMaxY) fbxMaxY = cp[i]; if (cp[i] < fbxMinY) fbxMinY = cp[i]; }
  let gMaxY = -Infinity, gMinY = Infinity;
  for (const mesh of root.listMeshes())
    for (const prim of mesh.listPrimitives()) {
      const p = prim.getAttribute('POSITION'); if (!p) continue;
      for (let i = 0; i < p.getCount(); i++) { const e = p.getElement(i, []); if (e[1] > gMaxY) gMaxY = e[1]; if (e[1] < gMinY) gMinY = e[1]; }
    }
  const scale = (gMaxY - gMinY) / (fbxMaxY - fbxMinY);
  console.log(`scale FBX->glTF: ${scale.toFixed(6)}`);

  // ---- position -> control point lookup (glTF splits verts at UV/normal seams) --
  const key = (x, y, z) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
  const lookup = new Map();
  for (let c = 0; c < nCP; c++) {
    const k = key(cp[c*3] * scale, cp[c*3+1] * scale, cp[c*3+2] * scale);
    if (!lookup.has(k)) lookup.set(k, []);
    lookup.get(k).push(c);
  }

  let injected = 0, matchedVerts = 0, totalVerts = 0;
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      const targets = prim.listTargets();
      if (!pos || !targets.length) continue;
      const count = pos.getCount();
      totalVerts += count;

      // glTF vertex -> FBX control point
      const vToCp = new Int32Array(count).fill(-1);
      for (let v = 0; v < count; v++) {
        const e = pos.getElement(v, []);
        const hit = lookup.get(key(e[0], e[1], e[2]));
        if (hit) { vToCp[v] = hit[0]; matchedVerts++; }
      }
      // control point -> every glTF vertex that came from it
      const cpToV = new Map();
      for (let v = 0; v < count; v++) {
        const c = vToCp[v]; if (c < 0) continue;
        if (!cpToV.has(c)) cpToV.set(c, []);
        cpToV.get(c).push(v);
      }

      targets.forEach((t, ti) => {
        const shape = shapes[ti]; if (!shape) return;
        const attr = t.getAttribute('POSITION'); if (!attr) return;
        const arr = new Float32Array(count * 3);
        for (let i = 0; i < shape.idx.length; i++) {
          const vs = cpToV.get(shape.idx[i]); if (!vs) continue;
          const dx = shape.d[i*3] * scale, dy = shape.d[i*3+1] * scale, dz = shape.d[i*3+2] * scale;
          for (const v of vs) { arr[v*3] = dx; arr[v*3+1] = dy; arr[v*3+2] = dz; }
        }
        attr.setArray(arr);
        injected++;
      });
    }
  }
  console.log(`vertices matched: ${matchedVerts}/${totalVerts}; target attributes rewritten: ${injected}`);
  await io.write(glbOut, doc);
  console.log('wrote', glbOut, (fs.statSync(glbOut).size / 1024 / 1024).toFixed(2), 'MB');
})().catch(e => { console.error(e); process.exit(1); });
