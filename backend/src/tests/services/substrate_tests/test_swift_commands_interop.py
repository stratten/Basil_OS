"""Commands built by the Swift client must verify in Python. Runs only when SUBSTRATE_SWIFT_COMMANDS names the file the Swift test wrote."""

import base64
import json
import os

import pytest

from api.services.substrate.envelope import read_document

SWIFT_COMMANDS = os.environ.get("SUBSTRATE_SWIFT_COMMANDS")


@pytest.mark.skipif(not SWIFT_COMMANDS or not os.path.exists(SWIFT_COMMANDS or ""), reason="SUBSTRATE_SWIFT_COMMANDS is not set")
def test_commands_built_in_swift_verify_in_python():
    payload = json.load(open(SWIFT_COMMANDS, encoding="utf-8"))

    class Directory:
        def public_key_b64(self, peer_id):
            return payload["public_key"] if peer_id == payload["peer_id"] else None

    assert len(payload["commands"]) >= 4
    for item in payload["commands"]:
        outcome = read_document(item["path"], base64.b64decode(item["raw_b64"]), keys=Directory())
        assert outcome.ok, f"{item['type']}: {outcome.reason} {outcome.detail}"
        assert outcome.document.doc_type == "command"
        assert outcome.document.body["type"] == item["type"]
        assert outcome.document.body["issuer_peer_id"] == payload["peer_id"]
