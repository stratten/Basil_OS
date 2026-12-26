# Deferred benchmark tools

Code in this folder is kept working but is out of scope for current work. Nothing outside it imports it, and the backend test suite does not collect it.

## agent_initiative_judge

A model judge that decides whether each decision card should have been raised, plus a hand-labeling sheet and CSV importer to grade the judge against the owner's own verdicts. It was built for the agent-initiative workstream and put out of scope by the owner at that workstream's decision D15, because a judge model adds complexity that is not worth it at the scale of the current changes. It may be revisited later. Its rubric fingerprint is computed from the rubric text, so cached verdicts stay valid only for the same rubric.

Run the tests with `cd backend && PYTHONPATH=src ../.venv/bin/python -m pytest ../scripts/benchmarks/deferred/agent_initiative_judge/test_judge_and_labels.py -c pytest.ini --rootdir=..`. The commands are in the docstring of `agent_initiative_judge/cli.py`. A live judge run needs the owner's same-day spend authorization.
