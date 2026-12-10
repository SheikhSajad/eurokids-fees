#!/usr/bin/env python3
"""Inline supabase/functions/_shared/* into one file per function (for deploying from the dashboard editor)."""
import re, pathlib
root = pathlib.Path(__file__).resolve().parent.parent / "supabase" / "functions"
out = root.parent.parent / "dist-functions"; out.mkdir(exist_ok=True)
shared = {p.name: p.read_text() for p in (root / "_shared").glob("*.ts")}
for fn in sorted(d for d in root.iterdir() if d.is_dir() and not d.name.startswith("_")):
    src = (fn / "index.ts").read_text()
    npm_imports, seen, body = [], set(), []
    used = re.findall(r'from "\.\./_shared/([\w-]+\.ts)"', src)
    for name in used + [n for n in shared if n == "common.ts" and "common.ts" not in used]:
        if name in seen or name not in used: continue
        seen.add(name)
        code = shared[name]
        for imp in re.findall(r'^import .* from "npm:[^"]+";$', code, re.M):
            if imp not in npm_imports: npm_imports.append(imp)
        code = re.sub(r'^import .* from "npm:[^"]+";\n', "", code, flags=re.M)
        body.append(f"// ── from _shared/{name} ──\n" + code)
    main = re.sub(r'^import .* from "\.\./_shared/[^"]+";\n', "", src, flags=re.M)
    (out / f"{fn.name}.ts").write_text("// Bundled for dashboard deploy — source: supabase/functions/" + fn.name + "\n"
        + "\n".join(npm_imports) + "\n\n" + "\n".join(body) + "\n// ── function ──\n" + main)
    print("bundled", fn.name)
