"""Draws the app icons (black tile, an off-white record half out of its sleeve) as PNGs using only the standard library."""
import math
import os
import struct
import zlib

BG = (0, 0, 0)
FG = (230, 225, 214)
GROOVE = (26, 26, 25)
VINYL = (12, 12, 12)


def draw(size):
    px = [[BG for _ in range(size)] for _ in range(size)]
    ss = 3

    def sample(x, y):
        u, v = x / size, y / size
        # Disc, centred right of the sleeve.
        cx, cy, r = 0.60, 0.5, 0.29
        d = math.hypot(u - cx, v - cy)
        sleeve = 0.14 <= u <= 0.56 and 0.26 <= v <= 0.74
        if sleeve:
            return FG
        if d <= r:
            if d <= r * 0.34:
                return FG if d > r * 0.06 else BG
            ring = int(d * size / max(2, size / 90)) % 2
            return GROOVE if ring else VINYL
        return BG

    for y in range(size):
        row = px[y]
        for x in range(size):
            acc = [0, 0, 0]
            for sy in range(ss):
                for sx in range(ss):
                    c = sample(x + (sx + 0.5) / ss, y + (sy + 0.5) / ss)
                    acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]
            n = ss * ss
            row[x] = (acc[0] // n, acc[1] // n, acc[2] // n)
    return px


def write_png(path, px):
    h = len(px)
    w = len(px[0])
    raw = b''.join(b'\x00' + bytes(c for p in row for c in p) for row in px)

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)

    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
    png += chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')
    with open(path, 'wb') as f:
        f.write(png)


if __name__ == '__main__':
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'icons')
    os.makedirs(out, exist_ok=True)
    for s in (180, 192, 512):
        write_png(os.path.join(out, 'icon-%d.png' % s), draw(s))
