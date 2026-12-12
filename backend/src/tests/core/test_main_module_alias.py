"""The bundled backend runs `api/main.py` as `__main__`; late `from api.main import app` imports must find that same module.

The bundled launcher starts the backend with `python -m api.main`. Without an alias, `api.main` is not in `sys.modules`, so every late `from api.main import app` imports the file a second time and gets a second `app` that is never served: routes registered on it, such as `/whisper-live/initialize`, answer 404 on the served app. These tests pin the alias and show the mechanism with a throwaway package, because importing the real module as `__main__` would start the backend.
"""

from __future__ import annotations

import subprocess
import sys
import textwrap
from pathlib import Path

MAIN_SOURCE = (Path(__file__).resolve().parents[2] / "api" / "main.py").read_text()


def test_main_registers_itself_under_its_package_name_before_any_relative_import() -> None:
    alias = 'sys.modules.setdefault("api.main", sys.modules["__main__"])'
    guard = 'if __name__ == "__main__":\n    ' + alias
    assert guard in MAIN_SOURCE
    assert MAIN_SOURCE.index(guard) < MAIN_SOURCE.index("from .core.runtime import startup_progress")
    assert MAIN_SOURCE.index("import sys") < MAIN_SOURCE.index(guard)


def test_alias_makes_a_late_package_import_return_the_running_module(tmp_path: Path) -> None:
    package = tmp_path / "aliaspkg"
    package.mkdir()
    (package / "__init__.py").write_text("")
    (package / "late.py").write_text("def get_app():\n    from aliaspkg.main import app\n    return app\n")
    (package / "main.py").write_text(textwrap.dedent(
        """
        import sys
        if __name__ == "__main__" and len(sys.argv) > 1:
            sys.modules.setdefault("aliaspkg.main", sys.modules["__main__"])
        app = object()
        if __name__ == "__main__":
            from aliaspkg.late import get_app
            print(get_app() is app)
        """
    ))

    def run(*extra: str) -> str:
        completed = subprocess.run(
            [sys.executable, "-m", "aliaspkg.main", *extra],
            cwd=tmp_path, capture_output=True, text=True, check=True,
        )
        return completed.stdout.strip()

    assert run() == "False"
    assert run("alias") == "True"
