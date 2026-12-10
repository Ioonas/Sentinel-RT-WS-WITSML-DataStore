"""El selector de permisos del panel debe ofrecer todos los tipos escribibles del servidor."""

import re
from pathlib import Path

from sentinel.xml_schema.objects import WRITABLE_TYPES

DASHBOARD = Path(__file__).resolve().parents[1] / "frontend" / "components" / "dashboard.tsx"


def _panel_object_types() -> set[str]:
    source = DASHBOARD.read_text(encoding="utf-8")
    match = re.search(r"const OBJECT_TYPES = \[(.*?)\] as const;", source)
    assert match, "No se encontró OBJECT_TYPES en dashboard.tsx"
    return set(re.findall(r'"([^"]+)"', match.group(1)))


def test_panel_permission_selector_offers_every_writable_type() -> None:
    offered = _panel_object_types()
    missing = set(WRITABLE_TYPES) - offered
    assert not missing, f"El panel no ofrece permisos para: {sorted(missing)}"
    assert "*" in offered
