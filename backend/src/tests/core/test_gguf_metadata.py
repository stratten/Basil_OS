"""The GGUF metadata reader returns the header values the load plan needs without materializing the tokenizer, caches per file version, and rejects files that are not readable GGUF."""

from __future__ import annotations

import struct
import sys
import time
from pathlib import Path

import pytest

BACKEND_SRC = Path(__file__).resolve().parents[2]
if str(BACKEND_SRC) not in sys.path:
    sys.path.insert(0, str(BACKEND_SRC))

from api.core.runtime import gguf_metadata  # noqa: E402
from api.core.runtime.gguf_metadata import (  # noqa: E402
    MAX_NUMERIC_ARRAY_ITEMS,
    GgufMetadataError,
    first_number,
    number_list,
    read_gguf_metadata,
)


def _write_gguf(path: Path, *, tokens: int = 0, head_counts_kv: list | None = None, context_length: int = 32768) -> None:
    from gguf import GGUFWriter

    writer = GGUFWriter(str(path), "llama")
    writer.add_uint32("llama.context_length", context_length)
    writer.add_uint32("llama.block_count", 28)
    writer.add_float32("llama.rope.freq_base", 500000.0)
    writer.add_bool("llama.use_flag", True)
    writer.add_string("general.name", "Fixture \u00e9")
    if head_counts_kv is not None:
        writer.add_array("llama.attention.head_count_kv", head_counts_kv)
    if tokens:
        writer.add_array("tokenizer.ggml.tokens", [f"token-{index}" for index in range(tokens)])
        writer.add_array("tokenizer.ggml.token_type", [1] * tokens)
    writer.write_header_to_file()
    writer.write_kv_data_to_file()
    writer.write_tensors_to_file()
    writer.close()


def test_scalars_strings_and_short_numeric_arrays_are_returned(tmp_path):
    model = tmp_path / "small.gguf"
    _write_gguf(model, head_counts_kv=[8, 8, 0, 8])

    metadata = read_gguf_metadata(model)

    assert metadata["general.architecture"] == "llama"
    assert metadata["general.name"] == "Fixture \u00e9"
    assert metadata["llama.context_length"] == 32768
    assert metadata["llama.block_count"] == 28
    assert metadata["llama.rope.freq_base"] == pytest.approx(500000.0)
    assert metadata["llama.use_flag"] is True
    assert metadata["llama.attention.head_count_kv"] == [8, 8, 0, 8]


def test_the_values_match_what_gguf_reader_reports(tmp_path):
    from gguf import GGUFReader

    model = tmp_path / "compare.gguf"
    _write_gguf(model, tokens=50, head_counts_kv=[4, 4])
    reader = GGUFReader(str(model))

    metadata = read_gguf_metadata(model)

    context_field = reader.fields["llama.context_length"]
    architecture_field = reader.fields["general.architecture"]
    assert metadata["llama.context_length"] == int(context_field.parts[context_field.data[0]][0])
    assert metadata["general.architecture"] == bytes(architecture_field.parts[architecture_field.data[0]]).decode("utf-8")
    file_order = [name for name in reader.fields if not name.startswith("GGUF.")]
    assert [name for name in file_order if name in metadata] == list(metadata)


def test_string_arrays_and_long_numeric_arrays_are_skipped_without_losing_later_keys(tmp_path):
    model = tmp_path / "tokenizer.gguf"
    _write_gguf(model, tokens=MAX_NUMERIC_ARRAY_ITEMS + 10)

    metadata = read_gguf_metadata(model)

    assert "tokenizer.ggml.tokens" not in metadata
    assert "tokenizer.ggml.token_type" not in metadata
    assert metadata["llama.context_length"] == 32768


def test_a_large_tokenizer_is_read_quickly(tmp_path):
    model = tmp_path / "large.gguf"
    _write_gguf(model, tokens=200_000)

    started = time.perf_counter()
    metadata = read_gguf_metadata(model)
    elapsed = time.perf_counter() - started

    assert metadata["llama.block_count"] == 28
    assert elapsed < 2.0


def test_the_header_is_parsed_once_per_file_version(tmp_path, monkeypatch):
    model = tmp_path / "cached.gguf"
    _write_gguf(model)
    parses = []
    real_parse = gguf_metadata._parse
    monkeypatch.setattr(gguf_metadata, "_parse", lambda path: parses.append(path) or real_parse(path))

    first = read_gguf_metadata(model)
    first["llama.context_length"] = 1
    second = read_gguf_metadata(model)

    assert len(parses) == 1
    assert second["llama.context_length"] == 32768


def test_a_changed_file_is_parsed_again(tmp_path, monkeypatch):
    model = tmp_path / "changed.gguf"
    _write_gguf(model, context_length=4096)
    assert read_gguf_metadata(model)["llama.context_length"] == 4096

    _write_gguf(model, context_length=65536, head_counts_kv=[1, 2, 3])

    assert read_gguf_metadata(model)["llama.context_length"] == 65536


def test_a_file_that_is_not_gguf_is_rejected(tmp_path):
    garbage = tmp_path / "garbage.gguf"
    garbage.write_bytes(b"not a gguf file at all, just some text that is long enough")

    with pytest.raises(GgufMetadataError):
        read_gguf_metadata(garbage)


def test_a_file_too_small_for_a_header_is_rejected(tmp_path):
    tiny = tmp_path / "tiny.gguf"
    tiny.write_bytes(b"GGUF")

    with pytest.raises(GgufMetadataError):
        read_gguf_metadata(tiny)


def test_an_unsupported_version_is_rejected(tmp_path):
    old = tmp_path / "v1.gguf"
    old.write_bytes(b"GGUF" + struct.pack("<IQQ", 1, 0, 0))

    with pytest.raises(GgufMetadataError, match="version"):
        read_gguf_metadata(old)


def test_a_truncated_header_is_rejected(tmp_path):
    model = tmp_path / "whole.gguf"
    _write_gguf(model, tokens=10)
    truncated = tmp_path / "truncated.gguf"
    truncated.write_bytes(model.read_bytes()[:90])

    with pytest.raises(GgufMetadataError):
        read_gguf_metadata(truncated)


def test_a_missing_file_raises_os_error(tmp_path):
    with pytest.raises(OSError):
        read_gguf_metadata(tmp_path / "missing.gguf")


def test_first_number_accepts_numbers_and_lists_and_rejects_everything_else():
    assert first_number(4096) == 4096
    assert first_number(4096.0) == 4096
    assert first_number([8192, 1]) == 8192
    assert first_number([]) is None
    assert first_number(True) is None
    assert first_number("4096") is None


def test_number_list_accepts_numbers_and_numeric_lists_only():
    assert number_list(8) == [8]
    assert number_list([8, 0, 8]) == [8, 0, 8]
    assert number_list([8, "x"]) is None
    assert number_list(True) is None
    assert number_list("8") is None
    assert number_list(None) is None
