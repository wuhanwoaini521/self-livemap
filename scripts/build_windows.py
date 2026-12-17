"""Build a local Windows executable without packaging any .env secrets."""
import os
import shutil
import subprocess
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
api = root / "api"
dist = root / "web" / "dist"
build = api / ".tmp" / "desktop"
output = build / "bin"
if sys.platform != "win32" or not (dist / "index.html").is_file():
    raise SystemExit("Use Windows and run pnpm build in web first.")
if any(p.suffix not in {".css", ".js", ".svg", ".html", ".png"} for p in dist.rglob("*") if p.is_file()):
    raise SystemExit("Unexpected frontend asset. Review web/dist.")
env = dict(os.environ, PYTHONPATH=str(api / ".tmp" / "freezer"))
subprocess.run([sys.executable, "-m", "PyInstaller", "--onefile", "--noconfirm", "--clean",
                "--name", "LiveMap", "--log-level", "WARN", "--specpath", str(build),
                "--workpath", str(build / "work"), "--distpath", str(output),
                "--add-data", f"{dist}:dist", "--exclude-module", "pytest",
                "--exclude-module", "tkinter", str(api / "desktop.py")],
               cwd=api, env=env, check=True)
shutil.copyfile(api / ".env.example", output / ".env.example")
print(output / "LiveMap.exe")
