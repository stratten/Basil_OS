import ast
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.testclient import TestClient

MAIN_PY = Path(__file__).resolve().parents[3] / "api" / "main.py"


def _extract_main_cors_allow_origins() -> list[str]:
    tree = ast.parse(MAIN_PY.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "add_middleware":
            if node.args and isinstance(node.args[0], ast.Name) and node.args[0].id == "CORSMiddleware":
                for kw in node.keywords:
                    if kw.arg == "allow_origins":
                        value = ast.literal_eval(kw.value)
                        assert isinstance(value, list)
                        return value
    raise AssertionError("CORSMiddleware allow_origins not found in backend/src/api/main.py")


def test_cors_allows_basil_app_file_and_null_and_rejects_untrusted_origins():
    allow_origins = _extract_main_cors_allow_origins()
    assert allow_origins == ["null", "file://", "basil-app://app"]

    test_app = FastAPI()
    test_app.add_middleware(
        CORSMiddleware,
        allow_origins=allow_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @test_app.get("/health")
    async def health() -> dict[str, bool]:
        return {"ok": True}

    client = TestClient(test_app)

    for allowed_origin in ("basil-app://app", "file://", "null"):
        response = client.options(
            "/health",
            headers={
                "Origin": allowed_origin,
                "Access-Control-Request-Method": "GET",
            },
        )
        assert response.headers.get("access-control-allow-origin") == allowed_origin

    for denied_origin in ("https://evil.example", "basil-app://other"):
        response = client.options(
            "/health",
            headers={
                "Origin": denied_origin,
                "Access-Control-Request-Method": "GET",
            },
        )
        assert response.headers.get("access-control-allow-origin") is None
