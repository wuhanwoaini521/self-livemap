"""Local single-user launcher. Only the compiled UI goes into the executable."""
import argparse
import os
import sys
import threading
import webbrowser
from pathlib import Path

import uvicorn
from dotenv import load_dotenv
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware


def start():
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--port", type=int, default=8010)
    args = parser.parse_args()
    frozen = getattr(sys, "frozen", False)
    root = Path(sys.executable if frozen else __file__).resolve().parent
    dist = Path(__file__).parent / "dist" if frozen else root.parent / "web" / "dist"
    config = root / ".env"
    if not config.exists():
        print("Missing .env. Copy .env.example to .env next to the launcher and configure your keys.")
        if not args.no_browser:
            input("Press Enter to exit.")
        return 2
    load_dotenv(config, interpolate=False)
    if not all(os.getenv(k, "").strip() for k in ("AMAP_JS_API_KEY", "AMAP_SECURITY_JS_CODE")):
        print("AMap keys are missing. Configure .env and restart.")
    from app.main import app

    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1"])
    app.mount("/", StaticFiles(directory=dist, html=True))
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=args.port,
                                           access_log=False, ws="none", loop="asyncio", http="h11"))

    def open_page():
        for _ in range(100):
            if server.started:
                webbrowser.open(f"http://127.0.0.1:{args.port}/?economy=1")
                return
            threading.Event().wait(.1)

    if not args.no_browser:
        threading.Thread(target=open_page, daemon=True).start()
    server.run()
    return 0


if __name__ == "__main__":
    raise SystemExit(start())
