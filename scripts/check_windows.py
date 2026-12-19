"""Smoke check the standalone build with an isolated, blank configuration."""
import json
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.request import urlopen

build = Path(__file__).resolve().parents[1] / "api/.tmp/desktop"
with tempfile.TemporaryDirectory(dir=build) as directory:
    root = Path(directory)
    binary = root / "LiveMap.exe"
    shutil.copyfile(build / "bin/LiveMap.exe", binary)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    process = subprocess.Popen([str(binary), "--no-browser", "--port", str(port)], cwd=root)
    try:
        for _ in range(100):
            if process.poll() is not None:
                raise RuntimeError("Launcher exited")
            try:
                with urlopen(url + "/api/v1/health", timeout=1) as response:
                    assert json.load(response)["status"] == "ok"
                break
            except OSError:
                time.sleep(.25)
        else:
            raise RuntimeError("Launcher timed out")
        with urlopen(url + "/tour/") as response:
            assert "离线导览" in response.read().decode()
        with urlopen(url + "/tour/route.jpg") as response:
            assert response.read(2) == b"\xff\xd8"
        with urlopen(url + "/") as response:
            assert b'id="root"' in response.read()
        with urlopen(url + "/openapi.json") as response:
            assert "/api/v1/ai/explain" in json.load(response)["paths"]
        print("Standalone UI and API ready")
    finally:
        if process.poll() is None:
            subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], check=True)
            process.wait(timeout=10)
            time.sleep(1)
