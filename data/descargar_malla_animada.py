"""
Descarga el pronóstico horario semanal (7 días = 168 horas, muestreado cada 3 horas = 56 cuadros)
para los 343 municipios reales de Bolivia desde Open-Meteo Forecast API en lotes de 50 coordenadas.

Calcula las componentes vectoriales del viento:
  u = -V * sin(theta * pi / 180)
  v = -V * cos(theta * pi / 180)

Exporta `proyecto/data/animacion/malla_semanal.json` en formato compacto para animar:
- Los 343 polígonos municipales cuadro por cuadro
- Heatmaps temporales (IDW)
- Streamlines de viento (u, v)
- Isolíneas (Isotermas e Isobaras)
- Meteograma semanal sincronizado
"""

import json
import math
import time
import urllib.request
from pathlib import Path


BASE_DIR = Path(__file__).resolve().parent
CATALOGO_PATH = BASE_DIR / "geojson" / "catalogo_municipios.json"
OUT_PATH = BASE_DIR / "animacion" / "malla_semanal.json"

HOURLY_VARS = (
    "temperature_2m,relative_humidity_2m,precipitation,"
    "surface_pressure,cloud_cover,wind_speed_10m,wind_direction_10m"
)


def _fetch_batch(lats: list[float], lons: list[float]) -> list[dict]:
    lat_str = ",".join(str(x) for x in lats)
    lon_str = ",".join(str(x) for x in lons)
    url = (
        "https://api.open-meteo.com/v1/forecast?"
        f"latitude={lat_str}&longitude={lon_str}"
        f"&hourly={HOURLY_VARS}"
        "&forecast_days=7"
        "&timezone=America%2FLa_Paz"
    )
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=45) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    return payload if isinstance(payload, list) else [payload]


def descargar_malla_semanal(batch_size: int = 50, step_horas: int = 3) -> None:
    with open(CATALOGO_PATH, "r", encoding="utf-8") as f:
        catalogo = json.load(f)

    municipios = catalogo["municipios"]
    total = len(municipios)
    print(f"Descargando pronóstico semanal (7 días, cada {step_horas}h) para {total} municipios...")

    timestamps = None
    muni_entries = []

    for start in range(0, total, batch_size):
        lote = municipios[start : start + batch_size]
        lats = [m["lat"] for m in lote]
        lons = [m["lon"] for m in lote]
        resp_items = _fetch_batch(lats, lons)

        for m, item in zip(lote, resp_items):
            h = item.get("hourly", {})
            times = h.get("time", [])
            if timestamps is None and times:
                timestamps = times[::step_horas]

            temp_raw = h.get("temperature_2m", [])[::step_horas]
            hum_raw = h.get("relative_humidity_2m", [])[::step_horas]
            prec_raw = h.get("precipitation", [])[::step_horas]
            pres_raw = h.get("surface_pressure", [])[::step_horas]
            nub_raw = h.get("cloud_cover", [])[::step_horas]
            wspd_raw = h.get("wind_speed_10m", [])[::step_horas]
            wdir_raw = h.get("wind_direction_10m", [])[::step_horas]

            u_list = []
            v_list = []
            for spd, deg in zip(wspd_raw, wdir_raw):
                if spd is None or deg is None:
                    u_list.append(0.0)
                    v_list.append(0.0)
                else:
                    rad = math.radians(float(deg))
                    u_list.append(round(-float(spd) * math.sin(rad), 2))
                    v_list.append(round(-float(spd) * math.cos(rad), 2))

            muni_entries.append({
                "depto_slug": m["depto_slug"],
                "muni_slug": m["muni_slug"],
                "lat": m["lat"],
                "lon": m["lon"],
                "temp": [round(x, 1) if x is not None else None for x in temp_raw],
                "hum": [round(x, 0) if x is not None else None for x in hum_raw],
                "prec": [round(x, 2) if x is not None else 0.0 for x in prec_raw],
                "pres": [round(x, 1) if x is not None else None for x in pres_raw],
                "nubes": [round(x, 0) if x is not None else None for x in nub_raw],
                "u": u_list,
                "v": v_list,
            })

        print(f"  Lote {start + 1}..{min(start + batch_size, total)}/{total} completado.")
        time.sleep(0.3)

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(
            {
                "total_municipios": len(muni_entries),
                "step_horas": step_horas,
                "timestamps": timestamps or [],
                "municipios": muni_entries,
            },
            f,
            ensure_ascii=False,
            separators=(",", ":"),
        )
    print(f"[OK] Malla semanal guardada en {OUT_PATH} ({len(timestamps or [])} cuadros, {len(muni_entries)} municipios).")


if __name__ == "__main__":
    descargar_malla_semanal()
