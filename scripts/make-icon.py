"""Regenerate desktop and Android icons from the supplied source artwork.

Raster work uses Windows' built-in System.Drawing through PowerShell. No global
image tool or Python package is required.
"""

from pathlib import Path
import subprocess


script = Path(__file__).with_suffix(".ps1")
subprocess.run(
    ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(script)],
    check=True,
)
