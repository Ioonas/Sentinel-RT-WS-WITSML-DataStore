#!/usr/bin/env python3
"""Procedimiento de certificación que evita la intermitencia de test11, test68 y test15.

Aplica las dos decisiones del roadmap (sección "Decisión sobre la intermitencia"):

1. El store debe estar vacío antes de cargar el dataset estándar, para que el
   primer pozo sea ``Energistics-well-0001`` (completo: ``numGovt`` y ``numAPI``).
   Este script no purga el store; si no está vacío, se detiene y lo indica.
2. ``data_grower_script`` debe publicar durante toda la suite, sin huecos de una
   hora, porque los objetos ``objectGrowing`` expiran 3600 s después de la última
   escritura. El script lo arranca, lo vigila mientras corre la suite y lo detiene.

Orden de ejecución:

    comprobar store vacío -> load_data_set -s (-as) -> comprobar dataset
    -> arrancar publicador -> ejecutar suite -> detener publicador

El secreto de la cuenta ``wcat.certification`` se lee de la variable de entorno
indicada en ``--secret-env``. Nunca se imprime ni se guarda en disco.

Uso (Windows, desde la raíz del repositorio)::

    $env:SENTINEL_WCAT_SECRET = "<secreto>"
    python certification/procedimiento_intermitencia.py `
        --tool-home "D:\\Descargas-J\\Docs\\wPCTT1.1-t1.0-s1.0" `
        --server-url "http://localhost:8000/witsml" `
        --username "wcat.certification" `
        --py27 "$env:TEMP\\py27msi\\python.exe"

Use ``--solo-preparar`` para ejecutar solo las comprobaciones y la carga, sin suite.
"""

from __future__ import annotations

import argparse
import base64
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path
from xml.etree import ElementTree as ET

MESSAGE_NS = "http://www.witsml.org/message/120"
ACTION_NS = "http://www.witsml.org/action/120"
WITSML_NS = "http://www.witsml.org/schemas/1series"
SCHEMA_VERSION = "1.4.1.1"
SUCCESS = 1

DATASET_WELLS = ["Energistics-well-0001", "Energistics-well-0002", "Energistics-well-0003"]
FIRST_WELL = "Energistics-well-0001"
GROWING_LOG = "Energistics-w1-wb1-log-0001"
GROWING_TRAJECTORY = "Energistics-w1-wb1-trajectory-0001"
GROWER_EXE = "data_grower_script.exe"
LOADER_EXE = "load_data_set.exe"


class ProcedureError(RuntimeError):
    """Una comprobación falló; el procedimiento se detiene sin ejecutar la suite."""


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--tool-home", required=True, type=Path)
    parser.add_argument("--server-url", required=True)
    parser.add_argument("--username", default="wcat.certification")
    parser.add_argument("--secret-env", default="SENTINEL_WCAT_SECRET")
    parser.add_argument(
        "--py27", default="python", help="Python 2.7 de la herramienta para run_wpctt.py"
    )
    parser.add_argument("--solo-preparar", action="store_true", help="No ejecuta la suite")
    return parser.parse_args(argv)


def envelope(operation: str, parameters: dict[str, str]) -> bytes:
    from xml.sax.saxutils import escape

    body = "".join(f"<witsml:{k}>{escape(v)}</witsml:{k}>" for k, v in parameters.items())
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" '
        f'xmlns:witsml="{MESSAGE_NS}">'
        f"<soapenv:Body><witsml:{operation}>{body}</witsml:{operation}></soapenv:Body>"
        "</soapenv:Envelope>"
    )
    return xml.encode("utf-8")


class WitsmlClient:
    def __init__(self, url: str, username: str, secret: str) -> None:
        self.url = url
        self.auth = "Basic " + base64.b64encode(f"{username}:{secret}".encode()).decode()

    def call(self, operation: str, parameters: dict[str, str]) -> ET.Element:
        request = urllib.request.Request(
            self.url,
            data=envelope(operation, parameters),
            method="POST",
            headers={
                "Content-Type": "text/xml; charset=utf-8",
                "Authorization": self.auth,
                "SOAPAction": f'"{ACTION_NS}/Store.{operation}"',
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                payload = response.read()
        except urllib.error.HTTPError as error:
            payload = error.read()
        return ET.fromstring(payload)

    def result(self, root: ET.Element) -> int:
        element = root.find(f".//{{{MESSAGE_NS}}}Result")
        if element is None or element.text is None:
            raise ProcedureError("La respuesta SOAP no trae Result.")
        return int(element.text)

    def xml_out(self, root: ET.Element) -> str:
        element = root.find(f".//{{{MESSAGE_NS}}}XMLout")
        return element.text or "" if element is not None else ""

    def wells(self) -> list[str]:
        query = f'<wells xmlns="{WITSML_NS}" version="{SCHEMA_VERSION}"><well/></wells>'
        root = self.call(
            "WMLS_GetFromStore",
            {"WMLtypeIn": "well", "QueryIn": query, "OptionsIn": "returnElements=id-only"},
        )
        if self.result(root) != SUCCESS:
            raise ProcedureError(f"GetFromStore de pozos devolvió {self.result(root)}.")
        return re.findall(r'<well\s[^>]*?\buid="([^"]+)"', self.xml_out(root))

    def first_selected_well(self) -> tuple[str | None, bool, bool]:
        query = f'<wells xmlns="{WITSML_NS}" version="{SCHEMA_VERSION}"><well/></wells>'
        root = self.call(
            "WMLS_GetFromStore",
            {
                "WMLtypeIn": "well",
                "QueryIn": query,
                "OptionsIn": "requestObjectSelectionCapability=true",
            },
        )
        xml = self.xml_out(root)
        match = re.search(r'<well\s[^>]*?\buid="([^"]+)"', xml)
        return (match.group(1) if match else None, "numGovt" in xml, "numAPI" in xml)

    def growing_objects(self) -> tuple[bool, bool]:
        log_query = (
            f'<logs xmlns="{WITSML_NS}" version="{SCHEMA_VERSION}">'
            '<log uidWell="Energistics-well-0001" uidWellbore="Energistics-w1-wellbore-0001">'
            "<objectGrowing>true</objectGrowing></log></logs>"
        )
        traj_query = (
            f'<trajectorys xmlns="{WITSML_NS}" version="{SCHEMA_VERSION}">'
            '<trajectory uidWell="Energistics-well-0001"'
            ' uidWellbore="Energistics-w1-wellbore-0001">'
            "<objectGrowing>true</objectGrowing></trajectory></trajectorys>"
        )
        log_root = self.call(
            "WMLS_GetFromStore",
            {"WMLtypeIn": "log", "QueryIn": log_query, "OptionsIn": "returnElements=id-only"},
        )
        traj_root = self.call(
            "WMLS_GetFromStore",
            {
                "WMLtypeIn": "trajectory",
                "QueryIn": traj_query,
                "OptionsIn": "returnElements=id-only",
            },
        )
        return (
            GROWING_LOG in self.xml_out(log_root),
            GROWING_TRAJECTORY in self.xml_out(traj_root),
        )


def stamp(message: str) -> None:
    print(f"[{datetime.now().strftime('%H:%M:%S')}] {message}", flush=True)


def check_store_empty(client: WitsmlClient) -> None:
    wells = client.wells()
    if wells:
        raise ProcedureError(
            f"El store no está vacío ({len(wells)} pozos). Purgarlo antes de cargar el dataset; "
            "este script no purga."
        )
    stamp("Store vacío: listo para cargar el dataset.")


def load_dataset(tool_home: Path) -> None:
    stamp("Cargando dataset estándar (load_data_set -as)...")
    completed = subprocess.run([str(tool_home / LOADER_EXE), "-as"], cwd=tool_home, check=False)
    if completed.returncode != 0:
        raise ProcedureError(f"load_data_set terminó con código {completed.returncode}.")


def check_dataset(client: WitsmlClient) -> None:
    wells = client.wells()
    missing = [w for w in DATASET_WELLS if w not in wells]
    if missing:
        raise ProcedureError(f"Faltan pozos del dataset: {', '.join(missing)}.")
    first, has_govt, has_api = client.first_selected_well()
    if first != FIRST_WELL or not (has_govt and has_api):
        raise ProcedureError(
            f"El primer pozo seleccionable es {first} (numGovt={has_govt}, numAPI={has_api}); "
            f"se esperaba {FIRST_WELL} con ambos elementos."
        )
    stamp(f"Dataset correcto: {len(wells)} pozos, primer pozo {first} completo.")


def start_grower(tool_home: Path, log_path: Path) -> subprocess.Popen:
    stamp("Arrancando data_grower_script...")
    log = log_path.open("w", encoding="utf-8")
    process = subprocess.Popen(
        [str(tool_home / GROWER_EXE)], cwd=tool_home, stdout=log, stderr=subprocess.STDOUT
    )
    return process


def verify_growing(client: WitsmlClient, process: subprocess.Popen, attempts: int = 10) -> None:
    for _ in range(attempts):
        if process.poll() is not None:
            raise ProcedureError(f"El publicador terminó con código {process.returncode}.")
        log_ok, traj_ok = client.growing_objects()
        if log_ok and traj_ok:
            stamp("Publicador activo: log y trayectoria en crecimiento.")
            return
        time.sleep(2)
    raise ProcedureError("El publicador no dejó en crecimiento el log y la trayectoria.")


class GrowerWatch:
    """Vigila el publicador en segundo plano y registra si se detuvo antes de tiempo."""

    def __init__(self, process: subprocess.Popen) -> None:
        self.process = process
        self.stopped_early = False
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _run(self) -> None:
        while not self._stop.is_set():
            if self.process.poll() is not None:
                self.stopped_early = True
                stamp(f"ALERTA: el publicador se detuvo (código {self.process.returncode}).")
                return
            self._stop.wait(5)

    def __enter__(self) -> GrowerWatch:
        self._thread.start()
        return self

    def __exit__(self, *_: object) -> None:
        self._stop.set()
        self._thread.join(timeout=10)
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=30)
            except subprocess.TimeoutExpired:
                self.process.kill()


def run_suite(tool_home: Path, py27: str) -> int:
    runner = Path(__file__).resolve().parent / "run_wpctt.py"
    stamp("Ejecutando la suite wPCTT completa...")
    completed = subprocess.run(
        [py27, str(runner), str(tool_home), "testsuite"], cwd=tool_home, check=False
    )
    return completed.returncode


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    tool_home: Path = args.tool_home.resolve()
    secret = os.environ.get(args.secret_env, "")
    if not secret:
        print(f"Falta el secreto: define la variable de entorno {args.secret_env}.")
        return 2
    if not (tool_home / LOADER_EXE).is_file() or not (tool_home / GROWER_EXE).is_file():
        print(f"No se encontraron {LOADER_EXE} y {GROWER_EXE} en {tool_home}.")
        return 2

    client = WitsmlClient(args.server_url, args.username, secret)
    results = tool_home / "results"
    results.mkdir(exist_ok=True)
    grower_log = results / f"grower_{datetime.now().strftime('%Y%m%d_%H%M%S')}.log"

    try:
        check_store_empty(client)
        load_dataset(tool_home)
        check_dataset(client)
        process = start_grower(tool_home, grower_log)
        verify_growing(client, process)
        if args.solo_preparar:
            stamp("Preparación completa (sin suite). Detén el publicador cuando termines.")
            process.terminate()
            return 0
        with GrowerWatch(process) as watch:
            code = run_suite(tool_home, args.py27)
        if watch.stopped_early:
            stamp(
                "La suite terminó con el publicador detenido antes de tiempo: "
                "el resultado no es válido para el expediente."
            )
            return 4
        stamp(f"Suite terminada (código {code}). Publicador detenido.")
        return code
    except ProcedureError as error:
        stamp(f"DETENIDO: {error}")
        return 3


if __name__ == "__main__":
    sys.exit(main())
