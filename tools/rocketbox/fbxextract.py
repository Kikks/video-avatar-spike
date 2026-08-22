"""Extract control points and blend-shape deltas from a binary FBX into a compact sidecar.

FBX2glTF writes the blend-shape *channels* but zeroes their vertex deltas, so the data has
to be recovered from the FBX and re-injected. Shapes index FBX control points; the glTF has
seam-split vertices, so the injector matches them by position.
"""
import struct, sys, json, zlib

def parse(path):
    data = open(path, 'rb').read()
    ver = struct.unpack('<I', data[23:27])[0]
    hdr = struct.Struct('<QQQB' if ver >= 7500 else '<IIIB')

    def prop(buf, i):
        t = chr(buf[i]); i += 1
        if t in 'YCIFDL':
            sz = {'Y':2,'C':1,'I':4,'F':4,'D':8,'L':8}[t]
            fm = {'Y':'<h','C':'<?','I':'<i','F':'<f','D':'<d','L':'<q'}[t]
            return struct.unpack(fm, buf[i:i+sz])[0], i+sz
        if t in 'fdlib':
            n, enc, clen = struct.unpack('<III', buf[i:i+12]); i += 12
            raw = buf[i:i+clen]; i += clen
            if enc: raw = zlib.decompress(raw)
            code = {'f':'f','d':'d','l':'q','i':'i','b':'b'}[t]
            return list(struct.unpack('<%d%s' % (n, code), raw)), i
        if t in 'SR':
            n = struct.unpack('<I', buf[i:i+4])[0]; i += 4
            v = buf[i:i+n]; i += n
            return (v.decode('utf-8','replace') if t == 'S' else v), i
        raise ValueError(t)

    control, shapes = [], []
    def rec(buf, start, end, ctx=None):
        i = start
        while i < end:
            if i + hdr.size > end: break
            eo, npr, plen, nlen = hdr.unpack_from(buf, i)
            if eo == 0: break
            j = i + hdr.size
            name = buf[j:j+nlen].decode('utf-8','replace'); j += nlen
            props, k, pend = [], j, j + plen
            for _ in range(npr):
                if k >= pend: break
                v, k = prop(buf, k); props.append(v)
            nc = ctx
            if name == 'Geometry' and len(props) >= 3:
                if props[2] == 'Shape':
                    nc = {'name': (props[1] or '').split('\x00')[0], 'idx': [], 'd': []}
                    shapes.append(nc)
                elif props[2] == 'Mesh':
                    nc = {'mesh': True}
            if ctx is not None:
                if name == 'Vertices' and props and isinstance(props[0], list):
                    if ctx.get('mesh'): control.extend(props[0])
                    else: ctx['d'] = props[0]
                elif name == 'Indexes' and props and isinstance(props[0], list) and not ctx.get('mesh'):
                    ctx['idx'] = props[0]
            if pend < eo: rec(buf, pend, eo, nc)
            i = eo
    rec(data, 27, len(data))
    return control, shapes

cps, shapes = parse(sys.argv[1])
out = sys.argv[2]
with open(out, 'wb') as f:
    f.write(struct.pack('<II', len(cps)//3, len(shapes)))
    f.write(struct.pack('<%dd' % len(cps), *cps))
    meta = []
    for s in shapes:
        meta.append({'name': s['name'], 'n': len(s['idx'])})
        f.write(struct.pack('<I', len(s['idx'])))
        if s['idx']: f.write(struct.pack('<%di' % len(s['idx']), *s['idx']))
        if s['d']:   f.write(struct.pack('<%dd' % len(s['d']), *s['d']))
json.dump(meta, open(out + '.json', 'w'))
print(f'controlPoints={len(cps)//3} shapes={len(shapes)} movedTotal={sum(m["n"] for m in meta)}')
