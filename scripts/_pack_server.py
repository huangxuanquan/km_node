# -*- coding: utf-8 -*-
"""打包 km_node 运行时代码，供宝塔文件管理上传覆盖 server 目录。"""
import os
import zipfile

ROOT = r"D:\kjkm\km_node"
OUT = os.path.join(os.environ["USERPROFILE"], "Desktop", "km-node-server.zip")

INCLUDE_FILES = ["package.json", "package-lock.json", ".env.example", ".env.online.example"]
INCLUDE_DIRS = ["src"]
SKIP_DIR_NAMES = {"node_modules", ".git", "data", "patched_apk", "__pycache__"}

if os.path.exists(OUT):
    os.remove(OUT)

count = 0
total = 0
with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
    for name in INCLUDE_FILES:
        p = os.path.join(ROOT, name)
        if os.path.isfile(p):
            z.write(p, name)
            count += 1
            total += os.path.getsize(p)
    for d in INCLUDE_DIRS:
        base = os.path.join(ROOT, d)
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [x for x in dirnames if x not in SKIP_DIR_NAMES]
            for fn in filenames:
                if fn.endswith((".log", ".tmp", ".pyc")):
                    continue
                p = os.path.join(dirpath, fn)
                rel = os.path.relpath(p, ROOT).replace("\\", "/")
                z.write(p, rel)
                count += 1
                total += os.path.getsize(p)

print("zip=%s" % OUT)
print("files=%d raw=%dKB zipsize=%dKB" % (count, total // 1024, os.path.getsize(OUT) // 1024))

with zipfile.ZipFile(OUT) as z:
    names = z.namelist()
print("has pcLicenses:", "src/routes/pcLicenses.js" in names)
print("has asyncHandler:", "src/utils/asyncHandler.js" in names)
print("has .env in zip (must be False):", ".env" in names)
print("members:")
for n in names:
    print("  " + n)
