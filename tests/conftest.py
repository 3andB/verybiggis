import pytest


@pytest.fixture(autouse=True)
def _isolate_subq_events(tmp_path, monkeypatch):
    """Tests must never write to the live SubQ event log that the public story reads."""
    import subq_client
    monkeypatch.setattr(subq_client, "EVENTS", tmp_path / "subq-events.ndjson")
