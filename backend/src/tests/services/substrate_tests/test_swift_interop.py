"""Documents built by the Swift package must verify in Python. Runs only when SUBSTRATE_SWIFT_OUT names the file the Swift test wrote."""

import base64
import json
import os

import pytest

from api.services.substrate.envelope import read_document

from .test_corpus_contract import Contents

SWIFT_OUT = os.environ.get("SUBSTRATE_SWIFT_OUT")


@pytest.mark.skipif(not SWIFT_OUT or not os.path.exists(SWIFT_OUT or ""), reason="SUBSTRATE_SWIFT_OUT is not set")
def test_documents_built_in_swift_verify_in_python():
    payload = json.load(open(SWIFT_OUT, encoding="utf-8"))

    class Directory:
        def public_key_b64(self, peer_id):
            return payload["public_keys"].get(peer_id)

    assert len(payload["documents"]) >= 3
    for item in payload["documents"]:
        outcome = read_document(item["path"], base64.b64decode(item["raw_b64"]), keys=Directory(), content_keys=Contents())
        assert outcome.ok, f"{item['name']}: {outcome.reason} {outcome.detail}"
    tricky = next(i for i in payload["documents"] if i["name"] == "tricky text")
    outcome = read_document(tricky["path"], base64.b64decode(tricky["raw_b64"]), keys=Directory())
    assert outcome.document.body["task"]["title"] == "e\u0301 \u00e9 \U0001f600 \u2028 \x7f \" \\ / \x01"
