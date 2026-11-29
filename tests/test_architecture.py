"""The core's layers, checked by the import-linter contracts in `pyproject.toml`, and its
modules, each importable on the system the tests run on."""

import importlib
import pkgutil
import sys

import pytest
from importlinter.cli import lint_imports

import medleyplay

# Another system's implementations, the entry point that runs the server, and the
# migration scripts Alembic loads by path.
_ELSEWHERE = "._posix" if sys.platform == "win32" else "._windows"
_NOT_IMPORTED = (_ELSEWHERE, "medleyplay.__main__", "medleyplay.persistence.migrations")


def _core_modules() -> list[str]:
    return sorted(
        module.name
        for module in pkgutil.walk_packages(medleyplay.__path__, "medleyplay.")
        if not any(part in module.name for part in _NOT_IMPORTED)
    )


def test_every_import_respects_the_layer_contracts() -> None:
    assert lint_imports(no_cache=True, no_logo=True) == 0


@pytest.mark.parametrize("name", _core_modules())
def test_every_module_imports_on_this_system(name: str) -> None:
    importlib.import_module(name)
