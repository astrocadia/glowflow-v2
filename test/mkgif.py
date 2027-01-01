"""GIF fixtures, with Pillow's own compositing as the reference."""
import os, random
from PIL import Image, ImageSequence
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tmp"); os.makedirs(out, exist_ok=True)
random.seed(1)
def save(name, frames, **k):
    p = os.path.join(out, name + ".gif")
    frames[0].save(p, save_all=True, append_images=frames[1:], duration=120, loop=0, **k)
    data = b""
    for f in ImageSequence.Iterator(Image.open(p)):
        f = f.convert("RGBA"); bg = Image.new("RGBA", f.size, (0, 0, 0, 255)); bg.alpha_composite(f); w = f.size[0]; s = w // 16
        px = bg.convert("RGB").load()
        for y in range(16):
            for x in range(16):
                b = [px[x * s + i, y * s + j] for i in range(s) for j in range(s)]
                data += bytes(int(sum(c[k] for c in b) / len(b) + .5) for k in range(3))
    open(os.path.join(out, name + ".rgb"), "wb").write(data)
def noise(s, n):
    r = []
    for _ in range(n):
        im = Image.new("RGB", (s, s)); im.putdata([(random.randrange(4) * 85, random.randrange(4) * 85, random.randrange(4) * 85) for _ in range(s * s)]); r.append(im)
    return r
def sprite(n):
    r = []
    for i in range(n):
        im = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
        for y in range(4):
            for x in range(4): im.putpixel(((x + i * 3) % 16, y + i), (255, 40 * i, 0, 255))
        r.append(im)
    return r
save("plain", noise(16, 3)); save("interlaced", noise(32, 2), interlace=True); save("disposal", sprite(5), disposal=2); save("big", noise(160, 3))
