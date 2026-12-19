"""Create a credential-free preview archive after pnpm build."""
import tomllib
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]


def package():
    dist = ROOT / "web/dist"
    if not (dist / "index.html").exists():
        raise SystemExit("Run pnpm build in web first")
    api = ROOT / "api"
    dependencies = tomllib.loads((api / "pyproject.toml").read_text(encoding="utf8"))["project"]["dependencies"]
    files = [api / name for name in (".env.example", "pyproject.toml", "uv.lock")]
    files.extend((api / "app").glob("*.py"))
    files.extend(path for path in dist.rglob("*") if path.suffix in {".html", ".js", ".css", ".png", ".svg"})
    with ZipFile(ROOT / "submission/LiveMap-Preview.zip", "w", ZIP_DEFLATED) as archive:
        for path in sorted(files):
            archive.write(path, path.relative_to(ROOT).as_posix())
        archive.write(ROOT / "submission/安装说明.md", "README.md")
        tour = ROOT / "submission/tour"
        archive.write(tour / "index.html", "index.html")
        for step in ("ai", "weights", "pair", "compare", "route"):
            archive.write(tour / f"{step}.jpg", f"{step}.jpg")
        archive.writestr("api/requirements.txt", "\n".join(dependencies) + "\n")


if __name__ == "__main__":
    package()
