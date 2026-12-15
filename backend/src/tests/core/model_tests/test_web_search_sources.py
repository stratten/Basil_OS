from api.core.models.reasoning.claude_model import ClaudeModel
from api.core.models.reasoning.web_search_sources import (
    MAX_SOURCES,
    SOURCES_HEADING,
    format_sources_section,
    web_source_link,
)


def test_no_sources_adds_nothing():
    assert format_sources_section([]) == ""
    assert format_sources_section(["", ""]) == ""


def test_sources_render_as_one_bullet_each_under_the_heading():
    assert format_sources_section(["one", "two"]) == f"\n\n{SOURCES_HEADING}\n• one\n• two\n"


def test_repeats_collapse_and_order_is_kept():
    assert format_sources_section(["b", "a", "b"]) == f"\n\n{SOURCES_HEADING}\n• b\n• a\n"


def test_the_list_is_capped():
    rendered = format_sources_section([f"s{n}" for n in range(MAX_SOURCES + 3)])
    assert rendered.count("• ") == MAX_SOURCES
    assert f"s{MAX_SOURCES}" not in rendered


def test_link_titles_cannot_end_the_link_early():
    assert web_source_link("Title [1]", "https://a.example") == "[Title (1)](https://a.example)"


def test_claude_search_answers_use_the_shared_block():
    rendered = ClaudeModel._format_web_search_response(
        None,
        "The answer.",
        ["Searching for weather."],
        ["https://a.example", "https://a.example", "https://b.example"],
    )
    assert rendered.endswith(f"The answer.\n\n{SOURCES_HEADING}\n• https://a.example\n• https://b.example\n")


def test_claude_answers_without_sources_have_no_block():
    rendered = ClaudeModel._format_web_search_response(None, "The answer.", ["Searching for weather."], [])
    assert SOURCES_HEADING not in rendered
