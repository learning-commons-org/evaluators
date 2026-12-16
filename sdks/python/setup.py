"""Bundle the evals/ contracts into the package before setuptools collects its files.

Metadata lives in pyproject.toml; this file only adds the build step. A repo checkout has
scripts/ and evals/, so the bundle is rebuilt from evals/ on every build. An sdist ships
the bundle and not scripts/, so a wheel built from it uses the bundle as it is.
"""

import subprocess
import sys
from pathlib import Path

from setuptools import setup
from setuptools.command.egg_info import egg_info

_GENERATOR = Path(__file__).resolve().parent / "scripts" / "generate_contracts.py"


def _bundle_contracts() -> None:
    if _GENERATOR.is_file():
        subprocess.run([sys.executable, str(_GENERATOR), "--bundle"], check=True)


# egg_info runs first in every build, sdist and editable install, and is where setuptools
# lists the package's files; bundling any later leaves the bundle off that list.
class EggInfo(egg_info):
    def run(self) -> None:
        _bundle_contracts()
        super().run()


setup(cmdclass={"egg_info": EggInfo})
