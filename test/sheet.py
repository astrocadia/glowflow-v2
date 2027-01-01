"""Contact sheet of every starter animation: python test/sheet.py out.png [pixelart]"""
import json, subprocess, sys
from PIL import Image
d = json.loads(subprocess.check_output(["node", "-e", "console.log(JSON.stringify(require('./test/'+(process.argv[1]||'starters')+'.js')().map(a=>a.frames.map(f=>[...f]))))", *sys.argv[2:]]))
N, S = 12, 6
im = Image.new("RGB", (N * 100, len(d) * 100), (70, 70, 70))
for r, fr in enumerate(d):
    for c in range(N):
        im.paste(Image.frombytes("RGB", (16, 16), bytes(fr[c * len(fr) // N])).resize((96, 96), 0), (c * 100 + 2, r * 100 + 2))
im.save(sys.argv[1])
