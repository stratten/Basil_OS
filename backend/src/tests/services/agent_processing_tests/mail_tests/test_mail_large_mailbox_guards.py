"""A 50,000-message mailbox must never make a Mail read hang: whole-mailbox queries are refused, scans stop at a time budget, and the model is told what happened and what to do."""

import shutil
import subprocess
from types import SimpleNamespace

import pytest

from api.services.agent_processing.tools.direct_application_interactions.email_integration import email_retrieval
from api.services.agent_processing.tools.direct_application_interactions.email_integration.email_client_service import (
    EmailClientService,
)
from api.services.agent_processing.tools.direct_application_interactions.email_integration.email_models import EmailSearchCriteria
from api.services.agent_processing.tools.direct_application_interactions.email_integration.mail_app.mail_app_service import (
    MailAppService,
)
from api.services.agent_processing.tools.direct_application_interactions.email_integration.mail_app.retrieval_scripts import (
    READ_TIME_BUDGET_SECONDS,
    SELECTIVE_SEARCH_MAX_MAILBOX_MESSAGES,
)

FILTERED = EmailSearchCriteria(sender="mark@example.com")


def test_a_filtered_full_read_refuses_a_mailbox_over_the_ceiling_before_running_the_query():
    script = MailAppService().get_emails_script("inbox", 10, FILTERED)
    guard = script.index(f"filterMailboxCount > {SELECTIVE_SEARCH_MAX_MAILBOX_MESSAGES}")
    query = script.index("whose")
    assert guard < query
    assert "coverage_reason=mailbox_too_large_for_filter" in script
    assert "coverage_complete=false" in script


def test_an_unfiltered_full_read_never_issues_a_whose_query_or_the_guard():
    script = MailAppService().get_emails_script("inbox", 10, None)
    assert "whose" not in script
    assert "filterMailboxCount" not in script


def test_the_metadata_scan_stops_at_the_time_budget_and_says_so():
    script = MailAppService().get_email_metadata_script("inbox", 50, None)
    assert f"set budgetEnd to (current date) + {READ_TIME_BUDGET_SECONDS}" in script
    assert "if (current date) > budgetEnd then" in script
    assert 'set coverageReason to "time_budget_reached"' in script
    assert "whose" not in script


def test_the_filter_ceiling_keeps_a_query_inside_the_time_budget():
    # Mail evaluates a predicate at about 3 ms per message.
    assert SELECTIVE_SEARCH_MAX_MAILBOX_MESSAGES * 0.003 < READ_TIME_BUDGET_SECONDS


def test_the_refusal_reaches_the_model_with_the_reason_and_what_to_do_instead():
    refusal = (
        "BASIL_MAIL_METADATA_COVERAGE: strategy=refused_filter; folder=inbox; limit=10; mailbox_count=51234; ceiling=5000; "
        "scanned=0; returned=0; coverage_complete=false; coverage_reason=mailbox_too_large_for_filter"
    )
    parsed = MailAppService().parse_emails_from_applescript(refusal, "Mail")
    assert list(parsed) == []
    assert parsed.coverage_metadata["coverage_complete"] == "false"
    assert parsed.coverage_metadata["mailbox_count"] == "51234"
    assert "get_email_metadata" in parsed.coverage_metadata["advice"]
    assert "own whole-mailbox Mail script" in parsed.coverage_metadata["advice"]


def test_a_partial_scan_tells_the_model_it_is_partial():
    partial = (
        "BASIL_MAIL_METADATA_COVERAGE: folder=inbox; limit=50; mailbox_count=51234; scanned=212; returned=3; skipped=0; "
        "coverage_complete=false; coverage_reason=time_budget_reached"
    )
    parsed = MailAppService().parse_emails_from_applescript(partial, "Mail")
    assert "only the newest messages it reached" in parsed.coverage_metadata["advice"]


def test_a_complete_scan_carries_no_advice():
    complete = "BASIL_MAIL_METADATA_COVERAGE: folder=inbox; limit=50; scanned=40; returned=40; coverage_complete=true; coverage_reason=checked_entire_mailbox"
    assert "advice" not in MailAppService().parse_emails_from_applescript(complete, "Mail").coverage_metadata


def test_the_read_timeout_is_short_and_a_timeout_error_tells_the_model_what_to_do():
    assert EmailClientService().email_read_applescript_timeout == 30

    class Reader(email_retrieval.EmailRetrievalMixin):
        def __init__(self):
            self.applescript_service = SimpleNamespace(timeout=30)
            self.email_read_applescript_timeout = 30

    async def hung():
        raise RuntimeError("AppleScript execution failed: Timeout after 30 seconds")

    import asyncio

    with pytest.raises(RuntimeError) as caught:
        asyncio.run(Reader()._run_with_email_read_timeout(hung))
    assert "Timeout after 30 seconds" in str(caught.value)
    assert "get_email_metadata" in str(caught.value)

    async def other():
        raise ValueError("unrelated")

    with pytest.raises(ValueError):
        asyncio.run(Reader()._run_with_email_read_timeout(other))


@pytest.mark.skipif(shutil.which("osacompile") is None, reason="osacompile is only available on macOS")
def test_the_guarded_scripts_still_compile(tmp_path):
    service = MailAppService()
    scripts = {
        "filtered": service.get_emails_script("inbox", 10, FILTERED),
        "unfiltered": service.get_emails_script("inbox", 10, None),
        "metadata": service.get_email_metadata_script("inbox", 50, None),
    }
    for name, script in scripts.items():
        source = tmp_path / f"{name}.applescript"
        source.write_text(script)
        completed = subprocess.run(
            ["osacompile", "-o", str(tmp_path / f"{name}.scpt"), str(source)], capture_output=True, text=True, timeout=60
        )
        assert completed.returncode == 0, completed.stderr
