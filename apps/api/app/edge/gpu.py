"""GPU detection: a board without one never gets on-board (Ollama) inference."""

from __future__ import annotations

import shutil
import subprocess
from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=1)
def board_has_gpu() -> bool:
    """True on an NVIDIA (discrete or Jetson) or AMD ROCm GPU; False on a CPU-only machine."""
    if Path("/etc/nv_tegra_release").exists() or Path("/dev/kfd").exists():
        return True
    if any(Path("/dev").glob("nvidia[0-9]*")) if Path("/dev").exists() else False:
        return True
    smi = shutil.which("nvidia-smi")
    if smi:
        try:
            out = subprocess.run([smi, "-L"], capture_output=True, text=True, timeout=5, check=False)
            return out.returncode == 0 and "GPU" in out.stdout
        except (OSError, subprocess.SubprocessError):
            return False
    return False
