"""The audio processor's logger level is set at import, so each case runs in a fresh interpreter."""

import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

SOURCE_ROOT = Path(__file__).resolve().parents[2]


def audio_processor_logger_level(verbose: str | None) -> int:
    environment = {**os.environ, "PYTHONPATH": str(SOURCE_ROOT)}
    environment.pop("BASIL_VERBOSE_CHATTER", None)
    if verbose is not None:
        environment["BASIL_VERBOSE_CHATTER"] = verbose
    program = (
        "import logging\n"
        "import api.services.whisper_live_core.audio_processor as module\n"
        "print('AUDIO_PROCESSOR_LEVEL=' + str(module.logger.level))\n"
    )
    completed = subprocess.run([sys.executable, "-c", program], cwd=SOURCE_ROOT, env=environment, capture_output=True, text=True, timeout=180)
    assert completed.returncode == 0, completed.stderr[-2000:]
    return int(re.search(r"AUDIO_PROCESSOR_LEVEL=(\d+)", completed.stdout).group(1))


@pytest.mark.parametrize("verbose,expected", [(None, 20), ("0", 20), ("1", 10)])
def test_per_pass_debug_lines_need_the_verbose_chatter_switch(verbose, expected) -> None:
    assert audio_processor_logger_level(verbose) == expected
