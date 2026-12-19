"""Create a credential-free preview archive after pnpm build."""
import argparse
import tomllib
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]


def package(windows=False):
    dist = ROOT / "web/dist"
    if not (dist / "index.html").exists():
        raise SystemExit("Run pnpm build in web first")
    api = ROOT / "api"
    dependencies = tomllib.loads((api / "pyproject.toml").read_text(encoding="utf8"))["project"]["dependencies"]
    files = [api / name for name in (".env.example", "pyproject.toml", "uv.lock")]
    files.extend((api / "app").glob("*.py"))
    files.extend(path for path in dist.rglob("*") if path.suffix in {".html", ".js", ".css", ".png", ".svg"})
    output = ROOT / "submission/LiveMap-Preview.zip"
    binary = api / ".tmp/desktop/bin/LiveMap.exe"
    if windows:
        if not binary.is_file() or any(
            path.stat().st_mtime > binary.stat().st_mtime
            for path in [*files, api / "desktop.py", *(ROOT / "submission/tour").glob("*")]
        ):
            raise SystemExit("Rebuild LiveMap.exe with scripts/build_windows.py first")
        output = ROOT / "submission/待上传/LiveMap-Preview.zip"
        output.parent.mkdir(exist_ok=True)
    with ZipFile(output, "w", ZIP_DEFLATED) as archive:
        if windows:
            archive.write(binary, "LiveMap.exe")
            archive.write(api / ".env.example", ".env.example")
            archive.write(ROOT / "submission/开始使用.txt", "开始使用.txt")
        for path in sorted(files):
            archive.write(path, path.relative_to(ROOT).as_posix())
        archive.write(ROOT / "submission/安装说明.md", "README.md")
        tour = ROOT / "submission/tour"
        archive.write(tour / "index.html", "index.html")
        for step in ("ai", "weights", "pair", "compare", "route"):
            archive.write(tour / f"{step}.jpg", f"{step}.jpg")
        archive.writestr("api/requirements.txt", "\n".join(dependencies) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--windows", action="store_true", help="Include the tested Windows executable")
    package(parser.parse_args().windows)
