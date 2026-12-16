#!/usr/bin/env python3
"""Build the sdist and wheel and verify each carries exactly the bundled contracts.

The bundle is not committed: ``setup.py`` writes it from ``evals/`` during the build, and
the sdist has to carry it because a wheel built from the sdist has no ``evals/`` to read.
``python -m build`` builds the wheel from the sdist, as the publish workflow does, so a
build that loses the bundle anywhere on that path fails here, on the PR.

The build runs on a copy of ``sdks/python`` with no bundle and no build artifacts, next to
a copy of ``evals/``. A checkout that is already bundled (as CI's is, after the editable
install and ``make test``) would otherwise let a broken bundling step pass.

Each archive must hold every file ``generate_contracts.py --bundle`` plans, byte for byte,
and nothing else under the bundle root.

Usage (from ``sdks/python/``)::

    python scripts/check_package.py
"""

from __future__ import annotations

import importlib.util
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path
from types import ModuleType

_SDK_ROOT = Path(__file__).resolve().parent.parent
_REPO_ROOT = _SDK_ROOT.parent.parent

#: Never copied into the clean source tree: anything a previous build or install left
#: behind, and local environments and caches.
_ARTIFACTS = shutil.ignore_patterns(
    "build",
    "dist",
    "*.egg-info",
    ".venv",
    "venv",
    "__pycache__",
    ".*_cache",
    "htmlcov",
)


def _not_source(directory: str, names: list[str]) -> set[str]:
    """Build artifacts, and the contract bundle; other ``_generated`` trees are source."""
    ignored = set(_ARTIFACTS(directory, names))
    if Path(directory).name == "contracts":
        ignored.add("_generated")
    return ignored


def _clean_source(root: Path) -> Path:
    """A copy of sdks/python with no bundle, at the same path relative to a copy of evals/."""
    sdk = root / "sdks" / "python"
    shutil.copytree(_SDK_ROOT, sdk, ignore=_not_source)
    shutil.copytree(_REPO_ROOT / "evals", root / "evals", ignore=_ARTIFACTS)
    return sdk


def _load_generator() -> ModuleType:
    path = _SDK_ROOT / "scripts" / "generate_contracts.py"
    spec = importlib.util.spec_from_file_location("generate_contracts", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _expected() -> dict[str, bytes]:
    """Every bundled file, keyed by its path inside the package's top-level directory."""
    generator = _load_generator()
    src = generator._PACKAGE_ROOT.parent
    return {
        item.path.relative_to(src).as_posix(): item.content
        for item in generator.plan_all(generator.discover_contracts())
        if item.bundled
    }


def _wheel_files(wheel: Path, prefix: str) -> dict[str, bytes]:
    with zipfile.ZipFile(wheel) as archive:
        return {
            name: archive.read(name)
            for name in archive.namelist()
            if name.startswith(prefix) and not name.endswith("/")
        }


def _sdist_files(sdist: Path, prefix: str) -> dict[str, bytes]:
    files: dict[str, bytes] = {}
    with tarfile.open(sdist) as archive:
        for member in archive.getmembers():
            if not member.isfile():
                continue
            # <name>-<version>/src/<package path>
            _, _, inner = member.name.partition("/")
            _, _, inner = inner.partition("/")
            if inner.startswith(prefix):
                extracted = archive.extractfile(member)
                assert extracted is not None
                files[inner] = extracted.read()
    return files


def _compare(label: str, expected: dict[str, bytes], actual: dict[str, bytes]) -> list[str]:
    problems = [f"{label}: MISSING    {p}" for p in sorted(expected.keys() - actual.keys())]
    problems += [f"{label}: UNEXPECTED {p}" for p in sorted(actual.keys() - expected.keys())]
    problems += [
        f"{label}: DIFFERENT  {p}"
        for p in sorted(expected.keys() & actual.keys())
        if expected[p] != actual[p]
    ]
    return problems


def main() -> int:
    expected = _expected()
    if not expected:
        print("No bundled contracts planned; is evals/ present?", file=sys.stderr)
        return 1
    prefix = next(iter(expected)).split("/_generated/")[0] + "/_generated/"

    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "dist"
        source = _clean_source(Path(tmp) / "src")
        built = subprocess.run(
            [sys.executable, "-m", "build", "--outdir", str(out), str(source)],
            capture_output=True,
            text=True,
        )
        if built.returncode != 0:
            print(built.stdout + built.stderr, file=sys.stderr)
            return built.returncode
        (wheel,) = out.glob("*.whl")
        (sdist,) = out.glob("*.tar.gz")
        problems = _compare(wheel.name, expected, _wheel_files(wheel, prefix))
        problems += _compare(sdist.name, expected, _sdist_files(sdist, prefix))

    if problems:
        print("\n".join(problems))
        return 1
    contracts = sum(1 for p in expected if p.endswith("/config.json"))
    print(f"The sdist and wheel each carry all {contracts} bundled contracts.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
