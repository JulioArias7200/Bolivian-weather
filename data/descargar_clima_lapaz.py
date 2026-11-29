"""
Módulo base para descargar series climáticas históricas reales desde Open-Meteo
(Archive API ERA5 / ERA5-Land + Operational Forecast API).

Mantiene compatibilidad con `descargar_clima_la_paz` y expone
`descargar_clima_rango` para reutilización por municipio y gestión.
"""

import csv
import datetime
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path


HEADERS = {"User-Agent": "Mozilla/5.0"}
DAILY_VARS = (
    "temperature_2m_max,temperature_2m_min,"
    "apparent_temperature_max,precipitation_sum,relative_humidity_2m_mean,"
    "wind_speed_10m_max,wind_direction_10m_dominant,surface_pressure_mean,cloud_cover_mean"
)
CSV_HEADER = [
    "fecha", "t_max_c", "t_min_c", "amplitud_termica_c",
    "t_aparente_max_c", "precipitacion_mm", "humedad_relativa_pct",
    "viento_max_kmh", "viento_dir_deg", "presion_hpa", "nubosidad_pct",
]


def _fetch_json(url: str, timeout: int = 45, reintentos: int = 3) -> dict:
    """Descarga JSON con reintentos exponenciales simples ante errores transitorios."""
    for intento in range(reintentos):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 400:
                raise
            if e.code == 429 or e.code >= 500:
                time.sleep(2 ** (intento + 1))
                continue
            raise
        except Exception:
            if intento == reintentos - 1:
                raise
            time.sleep(1.5 * (intento + 1))
    return {}


def _parse_daily_json(payload: dict, fecha_max: str | None = None) -> list[dict]:
    daily = payload.get("daily", {})
    fechas = daily.get("time", [])
    tmax_l = daily.get("temperature_2m_max", [])
    tmin_l = daily.get("temperature_2m_min", [])
    tap_l = daily.get("apparent_temperature_max", [])
    prec_l = daily.get("precipitation_sum", [])
    hum_l = daily.get("relative_humidity_2m_mean", [])
    vmax_l = daily.get("wind_speed_10m_max", [])
    vdir_l = daily.get("wind_direction_10m_dominant", [])
    pres_l = daily.get("surface_pressure_mean", [])
    nub_l = daily.get("cloud_cover_mean", [])

    def _opt_float(arr, i, ndigits=2):
        if i < len(arr) and arr[i] is not None:
            return round(float(arr[i]), ndigits)
        return ""

    registros = []
    for idx, f in enumerate(fechas):
        if fecha_max and f > fecha_max:
            continue
        t1 = tmax_l[idx] if idx < len(tmax_l) else None
        t0 = tmin_l[idx] if idx < len(tmin_l) else None
        if t1 is None or t0 is None:
            continue
        registros.append({
            "fecha": f,
            "t_max_c": round(float(t1), 2),
            "t_min_c": round(float(t0), 2),
            "amplitud_termica_c": round(float(t1) - float(t0), 2),
            "t_aparente_max_c": _opt_float(tap_l, idx, 2),
            "precipitacion_mm": _opt_float(prec_l, idx, 2) if _opt_float(prec_l, idx, 2) != "" else 0.0,
            "humedad_relativa_pct": _opt_float(hum_l, idx, 1),
            "viento_max_kmh": _opt_float(vmax_l, idx, 1),
            "viento_dir_deg": _opt_float(vdir_l, idx, 0),
            "presion_hpa": _opt_float(pres_l, idx, 1),
            "nubosidad_pct": _opt_float(nub_l, idx, 0),
        })
    return registros


def descargar_clima_rango(
    lat: float,
    lon: float,
    fecha_inicio: str,
    fecha_fin: str,
    ruta_csv: str | Path,
    incluir_reciente: bool = False,
) -> int:
    """
    Descarga una ventana de fechas [fecha_inicio, fecha_fin] para (lat, lon)
    y la guarda en `ruta_csv`. Retorna la cantidad de registros válidos escritos.
    """
    hoy = datetime.date.today().isoformat()
    fin_archivo = min(fecha_fin, hoy)

    url_archive = (
        "https://archive-api.open-meteo.com/v1/archive?"
        f"latitude={lat}&longitude={lon}"
        f"&start_date={fecha_inicio}&end_date={fin_archivo}"
        f"&daily={DAILY_VARS}"
        "&timezone=America%2FLa_Paz"
    )

    registros_map: dict[str, dict] = {}
    try:
        data_arch = _fetch_json(url_archive, timeout=45)
        for rec in _parse_daily_json(data_arch, fecha_max=fin_archivo):
            registros_map[rec["fecha"]] = rec
    except urllib.error.HTTPError as e:
        if e.code == 400 and not incluir_reciente:
            return 0
        if e.code != 400:
            raise

    if incluir_reciente:
        url_rec = (
            "https://api.open-meteo.com/v1/forecast?"
            f"latitude={lat}&longitude={lon}"
            f"&daily={DAILY_VARS}"
            "&past_days=14&forecast_days=1"
            "&timezone=America%2FLa_Paz"
        )
        try:
            data_rec = _fetch_json(url_rec, timeout=20)
            for rec in _parse_daily_json(data_rec, fecha_max=hoy):
                if rec["fecha"] >= fecha_inicio:
                    registros_map[rec["fecha"]] = rec
        except Exception:
            pass

    if not registros_map:
        return 0

    registros = [registros_map[k] for k in sorted(registros_map.keys())]
    ruta = Path(ruta_csv)
    ruta.parent.mkdir(parents=True, exist_ok=True)
    with open(ruta, mode="w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(CSV_HEADER)
        for r in registros:
            writer.writerow([r[col] for col in CSV_HEADER])
    return len(registros)


def descargar_clima_la_paz(fecha_inicio: str = "2015-01-01", fecha_fin: str | None = None):
    """Función original para La Paz actualizada hasta la fecha actual."""
    if fecha_fin is None:
        fecha_fin = datetime.date.today().isoformat()
    archivo_csv = f"clima_lapaz_historico_{fecha_inicio[:4]}_{fecha_fin[:4]}.csv"
    total = descargar_clima_rango(
        lat=-16.50,
        lon=-68.15,
        fecha_inicio=fecha_inicio,
        fecha_fin=fecha_fin,
        ruta_csv=archivo_csv,
        incluir_reciente=True,
    )
    print(f"[EXITOSO] {archivo_csv}: {total} días descargados ({fecha_inicio} -> {fecha_fin}).")


if __name__ == "__main__":
    inicio = sys.argv[1] if len(sys.argv) > 1 else "2015-01-01"
    descargar_clima_la_paz(fecha_inicio=inicio)
