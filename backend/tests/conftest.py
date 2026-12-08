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
import tempfile
from pathlib import Path

_tmp = Path(tempfile.mkdtemp(prefix="citytest-"))
os.environ.setdefault("DATABASE_URL", f"sqlite:///{(_tmp / 'test.db').as_posix()}")
os.environ.setdefault("DATA_DIR", str(_tmp))
os.environ.setdefault("SECRET_KEY", "test-only-not-a-real-secret")
