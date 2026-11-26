import re
from pathlib import Path

from api.core.runtime import native_thread_policy as policy

START_BACKEND_SCRIPT = Path(__file__).resolve().parents[4] / "build" / "scripts" / "start_backend.sh"


def test_policy_sets_every_missing_variable():
    environment = {}
    applied = policy.apply_packaged_thread_policy(environment)
    assert applied == policy.PACKAGED_THREAD_ENVIRONMENT
    assert environment == policy.PACKAGED_THREAD_ENVIRONMENT


def test_policy_leaves_existing_values_alone():
    environment = {"OPENBLAS_NUM_THREADS": "4"}
    applied = policy.apply_packaged_thread_policy(environment)
    assert environment["OPENBLAS_NUM_THREADS"] == "4"
    assert "OPENBLAS_NUM_THREADS" not in applied
    assert environment["OMP_NUM_THREADS"] == "1"


def test_policy_can_be_disabled():
    environment = {policy.DISABLE_ENVIRONMENT_VARIABLE: "1"}
    assert policy.apply_packaged_thread_policy(environment) == {}
    assert "OMP_NUM_THREADS" not in environment


def test_policy_matches_the_packaged_launcher_exports():
    exports = dict(re.findall(r"^export ((?:OMP|MKL|OPENBLAS)_NUM_THREADS)=(\d+)$", START_BACKEND_SCRIPT.read_text(), re.MULTILINE))
    assert exports == policy.PACKAGED_THREAD_ENVIRONMENT


def test_importing_the_api_package_applies_the_policy_before_numpy_loads():
    import subprocess
    import sys

    source_root = Path(__file__).resolve().parents[2]
    program = (
        "import os, sys\n"
        "for name in ('OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'OPENBLAS_NUM_THREADS'):\n"
        "    os.environ.pop(name, None)\n"
        "os.environ.pop('BASIL_DISABLE_NATIVE_THREAD_POLICY', None)\n"
        "import api\n"
        "assert 'numpy' not in sys.modules\n"
        "print(os.environ['OPENBLAS_NUM_THREADS'], os.environ['OMP_NUM_THREADS'], os.environ['MKL_NUM_THREADS'])\n"
    )
    completed = subprocess.run([sys.executable, "-c", program], cwd=source_root, env={"PATH": "/usr/bin:/bin", "PYTHONPATH": str(source_root)}, capture_output=True, text=True, timeout=60)
    assert completed.returncode == 0, completed.stderr
    assert completed.stdout.split() == ["1", "1", "1"]
