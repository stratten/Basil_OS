"""The committed corpus must equal what the Python reference produces now, so a protocol change cannot ship without regenerating it."""

import json
from pathlib import Path

from .make_corpus import CONTENT_KEY, CONTENT_KEY_ID, build_corpus, render  # noqa: F401


class Contents:
    def key_for(self, key_id):
        return CONTENT_KEY if key_id == CONTENT_KEY_ID else None


FIXTURE = Path(__file__).parent / "fixtures" / "corpus.json"


def test_committed_corpus_equals_what_the_reference_produces_now():
    assert FIXTURE.read_text(encoding="utf-8") == render(build_corpus()), (
        "fixtures/corpus.json is stale. Regenerate it with: python -m substrate_tests.make_corpus fixtures/corpus.json "
        "from backend/src/tests/services, then copy it to the phone package (Companion 12)."
    )


def test_corpus_generation_is_deterministic():
    first = render(build_corpus())
    second = render(build_corpus())
    assert first == second


def test_every_corpus_case_has_a_stated_outcome_and_the_corpus_is_broad():
    corpus = build_corpus()
    assert len(corpus["read"]) >= 50 and len(corpus["canonical"]) >= 25 and len(corpus["layout"]) >= 25
    reasons = {case["expect"].get("reason") for case in corpus["read"] if not case["expect"]["ok"]}
    assert {"bad_signature", "rollback", "equivocation", "malformed", "schema_invalid", "decrypt_failed", "writer_mismatch", "unknown_key", "too_large", "bad_path"} <= reasons
    assert sum(1 for case in corpus["read"] if case["expect"]["ok"]) >= 14
