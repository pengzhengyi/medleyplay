"""The core's layers, checked by the import-linter contracts in `pyproject.toml`; host_os,
which depends on nothing else of the core; and every module, importable on the system the
tests run on."""

import ast
import importlib
import pkgutil
import sys
from pathlib import Path

import pytest
from importlinter.cli import lint_imports

import medleyplay

# Another system's implementations, and the migration scripts Alembic loads by path.
_NOT_IMPORTED = (
    "medleyplay.host_os._posix" if sys.platform == "win32" else "medleyplay.host_os._windows",
    "medleyplay.persistence.migrations",
)


def _within(name: str, package: str) -> bool:
    return name == package or name.startswith(f"{package}.")


def _core_modules() -> list[str]:
    return sorted(
        module.name
        for module in pkgutil.walk_packages(medleyplay.__path__, "medleyplay.")
        if not any(_within(module.name, package) for package in _NOT_IMPORTED)
    )


def test_every_import_respects_the_layer_contracts() -> None:
    assert lint_imports(no_cache=True, no_logo=True) == 0


def _imported_by(source: Path) -> set[str]:
    tree = ast.parse(source.read_text(encoding="utf-8"))
    return {
        name
        for node in ast.walk(tree)
        for name in (
            [alias.name for alias in node.names]
            if isinstance(node, ast.Import)
            else [node.module or ""]
            if isinstance(node, ast.ImportFrom)
            else []
        )
    }


def test_host_os_imports_nothing_else_of_the_core() -> None:
    sources = Path(medleyplay.__file__).parent.joinpath("host_os").rglob("*.py")

    outside = {
        name
        for source in sources
        for name in _imported_by(source)
        if _within(name, "medleyplay") and not _within(name, "medleyplay.host_os")
    }

    assert sorted(outside) == []


@pytest.mark.parametrize("name", _core_modules())
def test_every_module_imports_on_this_system(name: str) -> None:
    importlib.import_module(name)
