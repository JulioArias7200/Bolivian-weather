"""
Descargador climático nacional por lotes para los 343 municipios de Bolivia
organizados en carpetas `<departamento>/<municipio>/<gestion>.csv`.

Estrategia optimizada:
- Empieza desde la gestión actual (ej. 2026) hacia atrás hasta `min_year` (ej. 2016 o 1940).
- Agrupa hasta `batch_size` municipios por petición HTTP a Open-Meteo (50x más rápido).
- Checkpointing automático: omite gestiones ya completas con las 11 variables.
"""

import argparse
import csv
import datetime
import json
import time
import urllib.error
from pathlib import Path

from descargar_clima_lapaz import CSV_HEADER, DAILY_VARS, _fetch_json, _parse_daily_json


BASE_DIR = Path(__file__).resolve().parent
CATALOGO_PATH = BASE_DIR / "geojson" / "catalogo_municipios.json"
CLIMA_DIR = BASE_DIR / "clima"


def csv_tiene_variables_completas(ruta: Path) -> bool:
    if not ruta.exists():
        return False
    with open(ruta, "r", encoding="utf-8") as f:
        header = f.readline().strip()
        if "viento_max_kmh" not in header or "presion_hpa" not in header:
            return False
        filas = sum(1 for _ in f)
    return filas >= 360


def escribir_csv_municipio(ruta: Path, registros: list[dict]) -> None:
    ruta.parent.mkdir(parents=True, exist_ok=True)
    with open(ruta, mode="w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(CSV_HEADER)
        for r in registros:
            writer.writerow([r[col] for col in CSV_HEADER])


def descargar_lote_gestion(
    lote: list[dict],
    gestion: int,
    hoy: datetime.date,
    refresh_vars: bool = False,
) -> tuple[int, int]:
    anio_actual = hoy.year
    es_actual = gestion == anio_actual
    f_ini = f"{gestion}-01-01"
    f_fin = hoy.isoformat() if es_actual else f"{gestion}-12-31"

    pendientes = []
    omitidas = 0
    for m in lote:
        ruta_csv = CLIMA_DIR / m["depto_slug"] / m["muni_slug"] / f"{gestion}.csv"
        if es_actual:
            if ruta_csv.exists() and sum(1 for _ in open(ruta_csv, encoding="utf-8")) >= 200:
                omitidas += 1
                continue
        else:
            ya_ok = (
                csv_tiene_variables_completas(ruta_csv)
                if refresh_vars
                else (ruta_csv.exists() and sum(1 for _ in open(ruta_csv, encoding="utf-8")) > 360)
            )
            if ya_ok:
                omitidas += 1
                continue
        pendientes.append((m, ruta_csv))

    if not pendientes:
        return 0, omitidas

    lats = ",".join(str(m["lat"]) for m, _ in pendientes)
    lons = ",".join(str(m["lon"]) for m, _ in pendientes)
    url_arch = (
        "https://archive-api.open-meteo.com/v1/archive?"
        f"latitude={lats}&longitude={lons}"
        f"&start_date={f_ini}&end_date={f_fin}"
        f"&daily={DAILY_VARS}"
        "&timezone=America%2FLa_Paz"
    )

    arch_items = []
    try:
        payload = _fetch_json(url_arch, timeout=60)
        arch_items = payload if isinstance(payload, list) else [payload]
    except urllib.error.HTTPError as e:
        if e.code != 400:
            raise

    rec_items = []
    if es_actual:
        url_rec = (
            "https://api.open-meteo.com/v1/forecast?"
            f"latitude={lats}&longitude={lons}"
            f"&daily={DAILY_VARS}"
            "&past_days=14&forecast_days=1"
            "&timezone=America%2FLa_Paz"
        )
        try:
            p_rec = _fetch_json(url_rec, timeout=30)
            rec_items = p_rec if isinstance(p_rec, list) else [p_rec]
        except Exception:
            rec_items = []

    descargadas = 0
    for idx, (m, ruta_csv) in enumerate(pendientes):
        reg_map: dict[str, dict] = {}
        if idx < len(arch_items):
            for r in _parse_daily_json(arch_items[idx], fecha_max=f_fin):
                reg_map[r["fecha"]] = r
        if es_actual and idx < len(rec_items):
            for r in _parse_daily_json(rec_items[idx], fecha_max=hoy.isoformat()):
                if r["fecha"] >= f_ini:
                    reg_map[r["fecha"]] = r
        if reg_map:
            registros = [reg_map[k] for k in sorted(reg_map.keys())]
            escribir_csv_municipio(ruta_csv, registros)
            descargadas += 1

    return descargadas, omitidas


def main():
    parser = argparse.ArgumentParser(
        description="Descarga climática por lotes y gestión (descendente) para los 343 municipios."
    )
    parser.add_argument("--depto", type=str, default=None, help="Filtrar un departamento.")
    parser.add_argument("--min-year", type=int, default=2016, help="Año mínimo hacia atrás (hasta 1940).")
    parser.add_argument("--batch-size", type=int, default=25, help="Municipios por petición HTTP.")
    parser.add_argument("--pausa", type=float, default=0.35, help="Pausa entre lotes (seg).")
    parser.add_argument("--refresh-vars", action="store_true", help="Actualizar CSVs sin las 11 variables.")
    parser.add_argument("--capitales", action="store_true", help="Solo las 9 capitales.")
    args = parser.parse_args()

    with open(CATALOGO_PATH, "r", encoding="utf-8") as f:
        catalogo = json.load(f)

    municipios = catalogo["municipios"]
    if args.capitales:
        caps = {
            ("la_paz", "nuestra_senora_de_la_paz"), ("cochabamba", "cochabamba"),
            ("santa_cruz", "santa_cruz_de_la_sierra"), ("pando", "cobija"),
            ("beni", "trinidad"), ("tarija", "tarija"),
            ("oruro", "oruro"), ("potosi", "potosi"), ("chuquisaca", "sucre"),
        }
        municipios = [m for m in municipios if (m["depto_slug"], m["muni_slug"]) in caps]
    if args.depto:
        municipios = [m for m in municipios if m["depto_slug"] == args.depto]

    hoy = datetime.date.today()
    anio_actual = hoy.year
    print(f"Descarga por lotes ({anio_actual} -> {args.min_year}) para {len(municipios)} municipios...")

    for gestion in range(anio_actual, args.min_year - 1, -1):
        tot_desc = 0
        tot_omit = 0
        for i in range(0, len(municipios), args.batch_size):
            lote = municipios[i : i + args.batch_size]
            d, o = descargar_lote_gestion(lote, gestion, hoy, refresh_vars=args.refresh_vars)
            tot_desc += d
            tot_omit += o
            if d > 0:
                time.sleep(args.pausa)
        print(f"  Gestión {gestion}: descargados={tot_desc}, omitidos={tot_omit}")


if __name__ == "__main__":
    main()
