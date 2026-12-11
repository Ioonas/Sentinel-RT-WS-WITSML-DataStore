"""Consumo de recursos por servicio: medición en el proceso y lectura desde el panel."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from httpx import AsyncClient

from sentinel.bootstrap import metrics
from sentinel.bootstrap.container import Container
from sentinel.bootstrap.metrics import ProcessSampler


class _Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def test_sampler_reuses_sample_inside_interval_and_caps_history() -> None:
    clock = _Clock()
    sampler = ProcessSampler(every=10, history=3, clock=clock, wall=lambda: clock.now)
    first = sampler.snapshot()
    assert first is not None and first["available"] is True
    assert first["rss_bytes"] > 0 and first["threads"] >= 1
    assert first["host"]["cpu_count"] >= 1

    clock.now = 5
    assert sampler.snapshot() is first  # sin medir de nuevo

    for step in range(1, 6):
        clock.now = step * 10
        sample = sampler.snapshot()
    assert len(sample["history"]) == 3
    assert [point[0] for point in sample["history"]] == [30, 40, 50]


def test_sampler_without_psutil_reports_unavailable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(metrics, "psutil", None)
    sample = ProcessSampler().snapshot()
    assert sample == {"supervised": False, "available": False}


def test_supervised_flag_comes_from_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(metrics.SUPERVISED_ENV, "1")
    assert ProcessSampler().snapshot()["supervised"] is True


def _metrics(hostname: str, cpu: float, rss: int) -> dict:
    return {
        "supervised": True,
        "available": True,
        "cpu_percent": cpu,
        "rss_bytes": rss,
        "threads": 12,
        "handles": 300,
        "history": [[1_797_000_000.0, cpu, rss]],
        "host": {
            "hostname": hostname,
            "cpu_percent": 37.5,
            "cpu_count": 6,
            "memory_total": 32 * 2**30,
            "memory_used": 12 * 2**30,
            "disk_path": "C:\\",
            "disk_total": 500 * 2**30,
            "disk_used": 120 * 2**30,
        },
    }


async def _beat(container: Container, name: str, data: dict | None) -> None:
    async with container.request() as services:
        await services.services.heartbeat(
            name,
            pid=4321,
            state="running",
            in_flight=0,
            started_at=datetime.now(UTC),
            metrics=data,
        )


async def test_resources_endpoint_returns_services_host_and_database(
    admin_client: AsyncClient, container: Container
) -> None:
    await _beat(container, "witsml", _metrics("srv-sentinel", 4.5, 300 * 2**20))
    await _beat(container, "admin", _metrics("srv-sentinel", 1.2, 180 * 2**20))
    await _beat(container, "mail-worker", None)

    response = await admin_client.get("/admin-api/v1/server-config/resources")
    assert response.status_code == 200, response.text
    body = response.json()

    by_name = {row["name"]: row for row in body["services"]}
    witsml = by_name["witsml"]["resources"]
    assert witsml["cpu_percent"] == 4.5
    assert witsml["rss_bytes"] == 300 * 2**20
    assert witsml["supervised"] is True
    assert witsml["history"] == [[1_797_000_000.0, 4.5, 300 * 2**20]]

    # Dos procesos en el mismo equipo: un solo equipo con los dos servicios.
    assert len(body["hosts"]) == 1
    host = body["hosts"][0]
    assert host["hostname"] == "srv-sentinel"
    assert sorted(host["services"]) == ["admin", "witsml"]
    assert host["memory_total"] == 32 * 2**30

    database = body["database"]
    assert database["size_bytes"] > 0
    assert database["connections"] >= 1
    assert database["max_connections"] >= database["connections"]


async def test_heartbeat_without_metrics_keeps_last_measurement(
    admin_client: AsyncClient, container: Container
) -> None:
    await _beat(container, "witsml", _metrics("srv-sentinel", 9.0, 1))
    await _beat(container, "witsml", None)
    body = (await admin_client.get("/admin-api/v1/server-config/resources")).json()
    witsml = {row["name"]: row for row in body["services"]}["witsml"]
    assert witsml["resources"]["cpu_percent"] == 9.0


def test_supervisor_marks_children(monkeypatch: pytest.MonkeyPatch) -> None:
    from sentinel.bootstrap import supervisor

    seen: dict = {}

    def fake_popen(command, env=None):
        seen["env"] = env
        return SimpleNamespace(pid=1)

    monkeypatch.setattr(supervisor.subprocess, "Popen", fake_popen)
    supervisor._start(supervisor.Child(name="witsml"))
    assert seen["env"][metrics.SUPERVISED_ENV] == "1"


async def test_restart_refuses_unsupervised_service(
    admin_client: AsyncClient, csrf: str, container: Container
) -> None:
    await _beat(container, "witsml", {**_metrics("srv", 1.0, 1), "supervised": False})
    await _beat(container, "admin", _metrics("srv", 1.0, 1))

    single = await admin_client.post(
        "/admin-api/v1/server-config/restart",
        headers={"x-csrf-token": csrf},
        json={"service": "witsml"},
    )
    assert single.status_code == 409, single.text

    everything = await admin_client.post(
        "/admin-api/v1/server-config/restart",
        headers={"x-csrf-token": csrf},
        json={"service": "all"},
    )
    assert everything.status_code == 202, everything.text
    requested = {row["name"] for row in everything.json()}
    assert "witsml" not in requested
    assert "admin" in requested
