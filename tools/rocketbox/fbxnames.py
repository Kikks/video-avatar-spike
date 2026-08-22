"""Extract BlendShapeChannel names, in file order, from a binary FBX.

FBX2glTF writes morph targets but drops their names, which leaves the glTF with 175
anonymous targets that no mapping layer can bind to. The names are in the FBX: every
blend shape channel is a `Deformer` record whose 3rd property is the subtype
"BlendShapeChannel" and whose 2nd is the name (FBX packs names as "Name\\x00\\x01Class").
"""
import struct, sys, zlib

def parse(path):
    data = open(path, 'rb').read()
    ver = struct.unpack('<I', data[23:27])[0]
    wide = ver >= 7500
    hdr = struct.Struct('<QQQB' if wide else '<IIIB')
    names = []

    def read_prop(buf, i):
        t = chr(buf[i]); i += 1
        if t in 'YCIFDL':
            size = {'Y':2,'C':1,'I':4,'F':4,'D':8,'L':8}[t]
            fmt  = {'Y':'<h','C':'<?','I':'<i','F':'<f','D':'<d','L':'<q'}[t]
            return struct.unpack(fmt, buf[i:i+size])[0], i+size
        if t in 'fdlib':
            n, enc, clen = struct.unpack('<III', buf[i:i+12]); i += 12
            return None, i + clen
        if t in 'SR':
            n = struct.unpack('<I', buf[i:i+4])[0]; i += 4
            v = buf[i:i+n]; i += n
            return (v.decode('utf-8','replace') if t == 'S' else None), i
        raise ValueError('unknown property type %r' % t)

    def walk(buf, start, end):
        i = start
        while i < end:
            if i + hdr.size > end: break
            eo, nprops, plen, nlen = hdr.unpack_from(buf, i)
            if eo == 0: break
            j = i + hdr.size
            name = buf[j:j+nlen].decode('utf-8','replace'); j += nlen
            props, pend = [], j + plen
            k = j
            for _ in range(nprops):
                if k >= pend: break
                v, k = read_prop(buf, k)
                props.append(v)
            if name == 'Deformer' and len(props) >= 3 and props[2] == 'BlendShapeChannel':
                raw = props[1] or ''
                names.append(raw.split('\x00')[0])
            if pend < eo:                       # nested records
                walk(buf, pend, eo)
            i = eo
    walk(data, 27, len(data))
    return names

if __name__ == '__main__':
    ns = parse(sys.argv[1])
    print(len(ns))
    for n in ns: print(n)
