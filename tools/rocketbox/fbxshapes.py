"""Do the FBX blend shapes actually carry vertex deltas?

FBX stores blend shape geometry as `Geometry` records of subtype "Shape", each holding
`Indexes` (which vertices move) and `Vertices` (by how much). If those are populated, the
data exists and the converter lost it; if they are empty, the rig is bone-driven.
"""
import struct, sys

def walk(path):
    data = open(path, 'rb').read()
    ver = struct.unpack('<I', data[23:27])[0]
    wide = ver >= 7500
    hdr = struct.Struct('<QQQB' if wide else '<IIIB')
    shapes = []

    def read_prop(buf, i):
        t = chr(buf[i]); i += 1
        if t in 'YCIFDL':
            size = {'Y':2,'C':1,'I':4,'F':4,'D':8,'L':8}[t]
            fmt  = {'Y':'<h','C':'<?','I':'<i','F':'<f','D':'<d','L':'<q'}[t]
            return ('scalar', struct.unpack(fmt, buf[i:i+size])[0]), i+size
        if t in 'fdlib':
            n, enc, clen = struct.unpack('<III', buf[i:i+12]); i += 12
            return ('array', n), i + clen
        if t in 'SR':
            n = struct.unpack('<I', buf[i:i+4])[0]; i += 4
            v = buf[i:i+n]; i += n
            return ('str', v.decode('utf-8','replace') if t=='S' else None), i
        raise ValueError(t)

    def rec(buf, start, end, ctx=None):
        i = start
        while i < end:
            if i + hdr.size > end: break
            eo, nprops, plen, nlen = hdr.unpack_from(buf, i)
            if eo == 0: break
            j = i + hdr.size
            name = buf[j:j+nlen].decode('utf-8','replace'); j += nlen
            props, k = [], j
            for _ in range(nprops):
                if k >= j + plen: break
                v, k = read_prop(buf, k)
                props.append(v)
            newctx = ctx
            if name == 'Geometry' and len(props) >= 3 and props[2][1] == 'Shape':
                newctx = {'name': (props[1][1] or '').split('\x00')[0], 'idx': 0, 'verts': 0}
                shapes.append(newctx)
            if ctx is not None and name in ('Indexes', 'Vertices') and props and props[0][0] == 'array':
                ctx['idx' if name == 'Indexes' else 'verts'] = props[0][1]
            if j + plen < eo:
                rec(buf, j + plen, eo, newctx)
            i = eo
    rec(data, 27, len(data))
    return shapes

s = walk(sys.argv[1])
nonzero = [x for x in s if x['idx'] > 0]
print(f'Shape geometries found: {len(s)}   with vertex deltas: {len(nonzero)}')
for x in s[:8]:
    print(f"   {x['name'][:44]:44} movedVerts={x['idx']:6}  floats={x['verts']}")
