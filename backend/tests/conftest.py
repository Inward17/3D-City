"""
Keep the test suite off the real database.

`settings` is created once, by whichever test module imports the app first, and
the database engine is built from it at import time. Each module sets its own
throwaway DATABASE_URL before importing - but only the first one to import
counts, so a single module that forgets points the entire suite at the default,
backend/data/city.db, and the scenario tests write their fixtures into it.

That happened once. pytest imports this file before any test module, so the
default here is always a throwaway directory, whatever order the modules run
in and whether or not each remembers.
"""

import os
import re
import tempfile
from pathlib import Path

import pytest

_tmp = Path(tempfile.mkdtemp(prefix="citytest-"))
os.environ.setdefault("DATABASE_URL", f"sqlite:///{(_tmp / 'test.db').as_posix()}")
os.environ.setdefault("DATA_DIR", str(_tmp))


@pytest.fixture(autouse=True)
def _ask_the_map_again():
    """Answers are kept between imports; one test's must not reach the next."""
    from app.services.osm import overpass

    overpass._kept.clear()


def pytest_collection_modifyitems(config, items):
    """
    Tests marked `network` use public services that are slow, shared and
    sometimes down, so they run only when asked for: pytest -m network
    """
    if re.search(r"(?<!not )\bnetwork\b", config.option.markexpr):
        return
    skip = pytest.mark.skip(reason="needs the network; run with -m network")
    for item in items:
        if "network" in item.keywords:
            item.add_marker(skip)
