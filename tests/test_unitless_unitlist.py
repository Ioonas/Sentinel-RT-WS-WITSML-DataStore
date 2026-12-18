"""unitList con unidad vacía para curvas 'unitless' (certificación test30)."""

import pytest

from sentinel.witsml_application.domain.codes import WmlsCode
from sentinel.witsml_application.domain.errors import WitsmlError
from sentinel.witsml_application.service import WitsmlStoreService


def test_unidad_vacia_en_curva_unitless_se_acepta():
    WitsmlStoreService._check_unit_list(
        ["m", ""], ["Mdepth", "DXC"], {"Mdepth": "m", "DXC": "unitless"}
    )


def test_unidad_vacia_en_curva_con_unidad_se_rechaza():
    with pytest.raises(WitsmlError) as exc:
        WitsmlStoreService._check_unit_list(
            ["m", ""], ["Mdepth", "ROP"], {"Mdepth": "m", "ROP": "m/h"}
        )
    assert exc.value.wmls_code == int(WmlsCode.UNIT_LIST_NOT_MATCH)


def test_unidad_distinta_a_unitless_se_rechaza():
    with pytest.raises(WitsmlError) as exc:
        WitsmlStoreService._check_unit_list(
            ["m", "m"], ["Mdepth", "DXC"], {"Mdepth": "m", "DXC": "unitless"}
        )
    assert exc.value.wmls_code == int(WmlsCode.UNIT_LIST_NOT_MATCH)
