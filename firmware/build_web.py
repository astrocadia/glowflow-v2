"""Inlines the web app into one gzipped page that gets embedded in the firmware."""
import gzip
import os

try:
    Import("env")  # noqa: F821 (provided by PlatformIO)
    root = env["PROJECT_DIR"]  # noqa: F821
except NameError:
    root = os.path.dirname(os.path.abspath(__file__))

web = os.path.join(root, "web")


def read(name):
    with open(os.path.join(web, name), encoding="utf-8") as f:
        return f.read()


page = read("index.html")
page = page.replace("/*STYLE*/", read("style.css"))
page = page.replace("/*CORE*/", read("core.js")).replace("/*APP*/", read("app.js"))
data = gzip.compress(page.encode(), 9, mtime=0)
out = os.path.join(web, "dist", "index.html.gz")
os.makedirs(os.path.dirname(out), exist_ok=True)
old = open(out, "rb").read() if os.path.exists(out) else b""
if old != data:
    with open(out, "wb") as f:
        f.write(data)
print("web app: %d bytes gzipped" % len(data))
