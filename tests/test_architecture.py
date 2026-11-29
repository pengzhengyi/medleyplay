"""The core's layers, checked by the import-linter contracts in `pyproject.toml`; host_os,
which depends on nothing else of the core; and every module, importable on the system the
tests run on."""

import importlib
import pkgutil
import sys

import grimp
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


def test_host_os_imports_nothing_else_of_the_core() -> None:
    graph = grimp.build_graph("medleyplay")
    host_os = {"medleyplay.host_os", *graph.find_descendants("medleyplay.host_os")}

    imported = {
        imported
        for module in host_os
        for imported in graph.find_modules_directly_imported_by(module)
    }

    assert sorted(imported - host_os) == []


@pytest.mark.parametrize("name", _core_modules())
def test_every_module_imports_on_this_system(name: str) -> None:
    importlib.import_module(name)
