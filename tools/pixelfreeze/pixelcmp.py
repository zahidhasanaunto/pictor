#!/usr/bin/env python3
"""
Crop, compare and write PNGs, with nothing installed.

The device produces full-screen PNGs and the golden set stores crops, so this
needs to decode, crop, re-encode and diff. There is no Pillow and no
ImageMagick on this machine, and adding a dependency to compare screenshots
would be a strange thing to put in a video editor's toolchain — so this is
stdlib zlib plus the PNG filter reconstruction, which is about eighty lines and
has no version to drift.

Handles what `screencap -p` actually emits: 8-bit, non-interlaced, RGB or RGBA.
Anything else is refused loudly rather than guessed at, because a silently
mis-decoded reference would compare equal to itself and to nothing else.
"""
import struct
import sys
import zlib


def read_png(path):
    data = open(path, 'rb').read()
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        raise SystemExit(f'{path}: not a PNG')
    pos, idat, meta = 8, [], None
    while pos < len(data):
        (length,) = struct.unpack('>I', data[pos:pos + 4])
        kind = data[pos + 4:pos + 8]
        body = data[pos + 8:pos + 8 + length]
        if kind == b'IHDR':
            w, h, depth, colour, comp, filt, interlace = struct.unpack('>IIBBBBB', body)
            if depth != 8 or interlace != 0 or colour not in (2, 6):
                raise SystemExit(f'{path}: unsupported PNG ({depth}bit colour={colour} interlace={interlace})')
            meta = (w, h, 4 if colour == 6 else 3)
        elif kind == b'IDAT':
            idat.append(body)
        elif kind == b'IEND':
            break
        pos += 12 + length
    if meta is None:
        raise SystemExit(f'{path}: no IHDR')
    w, h, ch = meta
    raw = zlib.decompress(b''.join(idat))
    stride = w * ch
    out = bytearray(h * stride)
    prev = bytearray(stride)
    at = 0
    for y in range(h):
        f = raw[at]
        at += 1
        line = bytearray(raw[at:at + stride])
        at += stride
        if f == 1:
            for i in range(ch, stride):
                line[i] = (line[i] + line[i - ch]) & 0xFF
        elif f == 2:
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 0xFF
        elif f == 3:
            for i in range(stride):
                left = line[i - ch] if i >= ch else 0
                line[i] = (line[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif f == 4:
            for i in range(stride):
                a = line[i - ch] if i >= ch else 0
                b = prev[i]
                c = prev[i - ch] if i >= ch else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[i] = (line[i] + pr) & 0xFF
        elif f != 0:
            raise SystemExit(f'{path}: bad filter {f}')
        out[y * stride:(y + 1) * stride] = line
        prev = line
    return w, h, ch, bytes(out)


def crop(img, box):
    w, h, ch, px = img
    x, y, cw, chh = box
    if x < 0 or y < 0 or x + cw > w or y + chh > h or cw <= 0 or chh <= 0:
        raise SystemExit(f'crop {box} outside {w}x{h}')
    rows = []
    for row in range(y, y + chh):
        start = (row * w + x) * ch
        rows.append(px[start:start + cw * ch])
    return cw, chh, ch, b''.join(rows)


def write_png(path, img):
    w, h, ch, px = img
    stride = w * ch
    raw = b''.join(b'\x00' + px[i * stride:(i + 1) * stride] for i in range(h))
    def chunk(kind, body):
        return struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body) & 0xFFFFFFFF)
    ihdr = struct.pack('>IIBBBBB', w, h, 8, 6 if ch == 4 else 2, 0, 0, 0)
    open(path, 'wb').write(
        b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')
    )


def compare(a, b):
    """Differing pixels and the worst channel delta. Both, because a thousand
    pixels off by one is a different problem from one pixel off by two hundred."""
    if a[:3] != b[:3]:
        raise SystemExit(f'size mismatch {a[:3]} vs {b[:3]}')
    w, h, ch, pa = a
    pb = b[3]
    differing = 0
    worst = 0
    for i in range(0, len(pa), ch):
        if pa[i:i + ch] != pb[i:i + ch]:
            differing += 1
            for c in range(ch):
                worst = max(worst, abs(pa[i + c] - pb[i + c]))
    total = w * h
    if total == 0:
        raise SystemExit('empty comparison region — an absent clip would pass')
    return differing, total, worst


if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'crop':
        _, _, src, dst, x, y, w, h = sys.argv
        write_png(dst, crop(read_png(src), (int(x), int(y), int(w), int(h))))
    elif cmd == 'diff':
        d, t, worst = compare(read_png(sys.argv[2]), read_png(sys.argv[3]))
        print(f'differing={d} of={t} ratio={d / t:.6f} worstChannel={worst}')
        sys.exit(0 if d == 0 else 1)
    else:
        raise SystemExit('usage: pixelcmp.py crop src dst x y w h | diff a b')
