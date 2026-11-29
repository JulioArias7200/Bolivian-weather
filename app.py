"""
Backend Web en Python / Flask para el Sistema de Series de Tiempo Climáticas
y Mapas Propios de Bolivia (desplegable en Render con Gunicorn + gevent).

Características:
- Lee exclusivamente nuestra cartografía propia (`data/geojson/`) y los resultados
  procesados en R (`data/procesado/`) sin dependencias externas en runtime.
- Muestreo espacial en vivo desde Open-Meteo en formato JSON columnar compacto.
- Compresión selectiva (zstd, br, gzip), ProxyFix y apagado limpio SIGTERM.
"""

import csv
import json
import logging
import os
import signal
import time
from pathlib import Path

from flask import Flask, jsonify, render_template, request
from flask_compress import Compress
from flask_limiter import Limiter
import httpx
from werkzeug.middleware.proxy_fix import ProxyFix


BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
GEOJSON_DIR = DATA_DIR / "geojson"
PROCESADO_DIR = DATA_DIR / "procesado"

app = Flask(__name__)
logging.basicConfig(level=logging.INFO)
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1, x_prefix=1)

app.config.update(
    COMPRESS_ALGORITHM=["zstd", "br", "gzip"],
    COMPRESS_LEVEL=5,
    COMPRESS_MIN_SIZE=1024,
    COMPRESS_MIMETYPES=[
        "text/html",
        "text/css",
        "application/javascript",
        "application/json",
        "application/geo+json",
    ],
)
Compress(app)

# Caché espacial: usa Render Key Value (Redis) si REDIS_URL existe; si no, fallback en memoria
REDIS_URL = os.getenv("REDIS_URL")
redis_client = None
if REDIS_URL:
    try:
        import redis
        redis_client = redis.from_url(REDIS_URL, decode_responses=True, socket_timeout=2.0)
        redis_client.ping()
    except Exception as exc:
        app.logger.warning("Redis no disponible (%s); usando caché en memoria.", exc)
        redis_client = None

_mem_cache: dict[str, tuple[float, str]] = {}


def cache_mget(keys: list[str]) -> list[str | None]:
    if redis_client is not None:
        return redis_client.mget(keys)
    ahora = time.time()
    out = []
    for k in keys:
        item = _mem_cache.get(k)
        if item and item[0] > ahora:
            out.append(item[1])
        else:
            _mem_cache.pop(k, None)
            out.append(None)
    return out


def cache_setex_many(items: list[tuple[str, int, str]]) -> None:
    if redis_client is not None:
        pipe = redis_client.pipeline()
        for k, ttl, val in items:
            pipe.setex(k, ttl, val)
        pipe.execute()
        return
    ahora = time.time()
    for k, ttl, val in items:
        _mem_cache[k] = (ahora + ttl, val)


def get_client_ip() -> str:
    return request.headers.get("CF-Connecting-IP") or request.remote_addr or "0.0.0.0"


limiter = Limiter(
    key_func=get_client_ip,
    app=app,
    storage_uri=REDIS_URL if redis_client is not None else "memory://",
    default_limits=["180 per minute"],
)

SHUTTING_DOWN = False
_prev_sigterm = signal.getsignal(signal.SIGTERM)


def _handle_sigterm(signum, frame):
    global SHUTTING_DOWN
    SHUTTING_DOWN = True
    if callable(_prev_sigterm):
        _prev_sigterm(signum, frame)


signal.signal(signal.SIGTERM, _handle_sigterm)

http_client = httpx.Client(
    timeout=httpx.Timeout(connect=2.0, read=5.0, write=2.0, pool=2.0),
    limits=httpx.Limits(max_connections=40, max_keepalive_connections=15),
)


@app.before_request
def log_cf_ray():
    cf_ray = request.headers.get("CF-Ray", "-")
    app.logger.info("req path=%s ip=%s cf_ray=%s", request.path, get_client_ip(), cf_ray)


def _leer_json(ruta: Path) -> dict | None:
    if not ruta.exists():
        return None
    with open(ruta, "r", encoding="utf-8") as f:
        return json.load(f)


def snap_cell(lat: float, lon: float, step: float = 0.05) -> tuple[float, float, str]:
    """Cuantiza coordenadas a una rejilla fija (~5,5 km) para maximizar cache hits."""
    slat = round(round(lat / step) * step, 4)
    slon = round(round(lon / step) * step, 4)
    return slat, slon, f"wx:v1:{slat}:{slon}"


@app.route("/healthz")
def healthz():
    return ("ok", 200)


@app.route("/")
def index():
    resumen = _leer_json(PROCESADO_DIR / "bolivia_resumen.json") or {
        "total_municipios_procesados": 0,
        "departamentos": [],
    }
    catalogo = _leer_json(GEOJSON_DIR / "catalogo_municipios.json") or {
        "total_departamentos": 9,
        "total_municipios": 343,
        "departamentos": [],
    }
    return render_template("index.html", resumen=resumen, catalogo=catalogo)


@app.route("/api/bolivia/resumen")
def api_bolivia_resumen():
    data = _leer_json(PROCESADO_DIR / "bolivia_resumen.json")
    if data is None:
        return jsonify({"error": "Resumen nacional aún no procesado por R."}), 404
    return jsonify(data)


@app.route("/api/departamento/<depto_slug>/resumen")
def api_depto_resumen(depto_slug: str):
    data = _leer_json(PROCESADO_DIR / depto_slug / "resumen_departamento.json")
    if data is None:
        return jsonify({"error": f"Departamento '{depto_slug}' sin datos procesados."}), 404
    return jsonify(data)


@app.route("/api/serie/<depto_slug>/<muni_slug>")
def api_serie_municipio(depto_slug: str, muni_slug: str):
    data = _leer_json(PROCESADO_DIR / depto_slug / f"{muni_slug}.json")
    if data is None:
        return jsonify({"error": f"Serie no encontrada para {depto_slug}/{muni_slug}."}), 404
    return jsonify(data)


@app.route("/api/serie/<depto_slug>/<muni_slug>/rango")
def api_serie_rango(depto_slug: str, muni_slug: str):
    """Lee únicamente los CSVs locales del municipio en el rango [inicio, fin]."""
    inicio = request.args.get("inicio", "2026-01-01")
    fin = request.args.get("fin", "2026-12-31")
    try:
        y_ini = int(inicio[:4])
        y_fin = int(fin[:4])
    except ValueError:
        return jsonify({"error": "Formato de fecha inválido (use YYYY-MM-DD)."}), 400

    muni_dir = DATA_DIR / "clima" / depto_slug / muni_slug
    registros = []
    if muni_dir.exists():
        for anio in range(y_ini, y_fin + 1):
            csv_path = muni_dir / f"{anio}.csv"
            if not csv_path.exists():
                continue
            with open(csv_path, "r", encoding="utf-8") as f:
                for row in csv.DictReader(f):
                    fec = row.get("fecha", "")
                    if inicio <= fec <= fin:
                        registros.append(row)

    registros.sort(key=lambda r: r.get("fecha", ""))

    def _f(val):
        try:
            return float(val) if val not in (None, "") else None
        except ValueError:
            return None

    return jsonify({
        "depto_slug": depto_slug,
        "muni_slug": muni_slug,
        "inicio": inicio,
        "fin": fin,
        "sin_datos": len(registros) == 0,
        "fechas": [r["fecha"] for r in registros],
        "t_max_c": [_f(r.get("t_max_c")) for r in registros],
        "t_min_c": [_f(r.get("t_min_c")) for r in registros],
        "precipitacion_mm": [_f(r.get("precipitacion_mm")) or 0.0 for r in registros],
        "humedad_relativa_pct": [_f(r.get("humedad_relativa_pct")) for r in registros],
        "viento_max_kmh": [_f(r.get("viento_max_kmh")) for r in registros],
    })


@app.route("/api/mapa/fecha")
def api_mapa_fecha():
    """Retorna el clima local de los 343 municipios para una fecha YYYY-MM-DD."""
    fecha = request.args.get("fecha", "").strip()
    if len(fecha) != 10 or not fecha[:4].isdigit():
        return jsonify({"error": "Parámetro fecha inválido (use YYYY-MM-DD)."}), 400

    cache_key = f"hist:fecha:{fecha}"
    cached = cache_mget([cache_key])[0]
    if cached:
        return app.response_class(cached, mimetype="application/json")

    anio = fecha[:4]
    catalogo = _leer_json(GEOJSON_DIR / "catalogo_municipios.json") or {"municipios": []}
    por_muni = {}

    def _f(val):
        try:
            return float(val) if val not in (None, "") else None
        except ValueError:
            return None

    for m in catalogo.get("municipios", []):
        key = f"{m['depto_slug']}/{m['muni_slug']}"
        csv_path = DATA_DIR / "clima" / m["depto_slug"] / m["muni_slug"] / f"{anio}.csv"
        encontrado = None
        if csv_path.exists():
            with open(csv_path, "r", encoding="utf-8") as f:
                for row in csv.DictReader(f):
                    if row.get("fecha") == fecha:
                        encontrado = {
                            "sin_datos": False,
                            "t_max": _f(row.get("t_max_c")),
                            "t_min": _f(row.get("t_min_c")),
                            "prec": _f(row.get("precipitacion_mm")) or 0.0,
                            "hum": _f(row.get("humedad_relativa_pct")),
                            "viento": _f(row.get("viento_max_kmh")),
                        }
                        break
        por_muni[key] = encontrado if encontrado is not None else {"sin_datos": True}

    payload = json.dumps({"fecha": fecha, "municipios": por_muni}, separators=(",", ":"))
    cache_setex_many([(cache_key, 3600, payload)])
    return app.response_class(payload, mimetype="application/json")


@app.route("/api/geojson/departamentos")
def api_geojson_departamentos():
    geo = _leer_json(GEOJSON_DIR / "bolivia_departamentos.geojson")
    if geo is None:
        return jsonify({"error": "Cartografía departamental no encontrada."}), 404

    resumen = _leer_json(PROCESADO_DIR / "bolivia_resumen.json") or {"departamentos": []}
    por_depto = {d["depto_slug"]: d for d in resumen.get("departamentos", [])}

    for feat in geo.get("features", []):
        slug = feat["properties"].get("depto_slug")
        info = por_depto.get(slug, {})
        feat["properties"].update({
            "municipios_procesados": info.get("municipios_procesados", 0),
            "t_max_promedio_actual": info.get("t_max_promedio_actual"),
            "t_min_promedio_actual": info.get("t_min_promedio_actual"),
            "t_max_pico": info.get("t_max_pico"),
            "alerta_predominante": info.get("alerta_predominante", "SIN_DATOS"),
        })

    resp = jsonify(geo)
    resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.route("/api/geojson/municipios")
def api_geojson_todos_municipios():
    geo = _leer_json(GEOJSON_DIR / "bolivia_municipios.geojson")
    if geo is None:
        return jsonify({"error": "Cartografía municipal no encontrada."}), 404

    resumen = _leer_json(PROCESADO_DIR / "bolivia_resumen.json") or {"departamentos": []}
    por_muni = {}
    for d in resumen.get("departamentos", []):
        d_res = _leer_json(PROCESADO_DIR / d["depto_slug"] / "resumen_departamento.json") or {}
        for m in d_res.get("municipios", []):
            por_muni[(m["depto_slug"], m["muni_slug"])] = m

    for feat in geo.get("features", []):
        p = feat["properties"]
        key = (p.get("depto_slug"), p.get("muni_slug"))
        info = por_muni.get(key, {})
        p.update({
            "procesado": key in por_muni,
            "t_max_actual": info.get("t_max_actual"),
            "t_min_actual": info.get("t_min_actual"),
            "alerta_actual": info.get("alerta_actual", "SIN_DATOS"),
            "mejor_modelo": info.get("mejor_modelo"),
        })

    resp = jsonify(geo)
    resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.route("/api/geojson/municipios/<depto_slug>")
def api_geojson_municipios_depto(depto_slug: str):
    geo = _leer_json(GEOJSON_DIR / "bolivia_municipios.geojson")
    if geo is None:
        return jsonify({"error": "Cartografía municipal no encontrada."}), 404

    resumen_depto = _leer_json(PROCESADO_DIR / depto_slug / "resumen_departamento.json") or {
        "municipios": []
    }
    por_muni = {m["muni_slug"]: m for m in resumen_depto.get("municipios", [])}

    features = []
    for feat in geo.get("features", []):
        if feat["properties"].get("depto_slug") != depto_slug:
            continue
        m_slug = feat["properties"].get("muni_slug")
        info = por_muni.get(m_slug, {})
        feat["properties"].update({
            "procesado": m_slug in por_muni,
            "t_max_actual": info.get("t_max_actual"),
            "t_min_actual": info.get("t_min_actual"),
            "alerta_actual": info.get("alerta_actual", "SIN_DATOS"),
            "mejor_modelo": info.get("mejor_modelo"),
        })
        features.append(feat)

    resp = jsonify({"type": "FeatureCollection", "features": features})
    resp.headers["Cache-Control"] = "public, max-age=300"
    return resp


@app.route("/api/animacion/semanal")
def api_animacion_semanal():
    data = _leer_json(DATA_DIR / "animacion" / "malla_semanal.json")
    if data is None:
        return jsonify({"error": "Malla semanal animada aún no descargada."}), 404
    resp = jsonify(data)
    resp.headers["Cache-Control"] = "public, max-age=900"
    return resp


@app.route("/partials/depto-panel/<depto_slug>")
def partial_depto_panel(depto_slug: str):
    resumen_depto = _leer_json(PROCESADO_DIR / depto_slug / "resumen_departamento.json")
    catalogo = _leer_json(GEOJSON_DIR / "catalogo_municipios.json") or {"departamentos": [], "municipios": []}
    munis_cat = [m for m in catalogo.get("municipios", []) if m["depto_slug"] == depto_slug]
    return render_template(
        "partials/depto_panel.html",
        depto_slug=depto_slug,
        departamentos=catalogo.get("departamentos", []),
        resumen_depto=resumen_depto,
        munis_catalogo=munis_cat,
    )


@app.route("/api/weather/grid")
@limiter.limit("30 per minute")
def weather_grid():
    """Muestreo espacial compacto (JSON columnar) en tiempo real desde Open-Meteo."""
    try:
        south = float(request.args["s"])
        west = float(request.args["w"])
        north = float(request.args["n"])
        east = float(request.args["e"])
    except (KeyError, ValueError):
        return jsonify({"error": "Parámetros bbox inválidos (s,w,n,e)"}), 400

    steps = 5
    dlat = max((north - south) / steps, 0.05)
    dlon = max((east - west) / steps, 0.05)

    cells = []
    seen = set()
    for i in range(steps + 1):
        for j in range(steps + 1):
            slat, slon, key = snap_cell(south + i * dlat, west + j * dlon)
            if key not in seen:
                seen.add(key)
                cells.append((slat, slon, key))

    keys = [c[2] for c in cells]
    cached_vals = cache_mget(keys)

    misses = []
    results = {}
    for (slat, slon, key), raw in zip(cells, cached_vals):
        if raw:
            results[key] = json.loads(raw)
        else:
            misses.append((slat, slon, key))

    if misses:
        lats = ",".join(str(m[0]) for m in misses)
        lons = ",".join(str(m[1]) for m in misses)
        url = (
            "https://api.open-meteo.com/v1/forecast"
            f"?latitude={lats}&longitude={lons}"
            "&current=temperature_2m,wind_speed_10m,wind_direction_10m,precipitation"
        )
        try:
            resp = http_client.get(url)
            resp.raise_for_status()
            payload = resp.json()
            items = payload if isinstance(payload, list) else [payload]

            to_cache = []
            for (slat, slon, key), item in zip(misses, items):
                cur = item.get("current", {})
                rec = {
                    "lat": slat,
                    "lon": slon,
                    "t": cur.get("temperature_2m"),
                    "w": cur.get("wind_speed_10m"),
                    "d": cur.get("wind_direction_10m"),
                    "p": cur.get("precipitation"),
                }
                results[key] = rec
                to_cache.append((key, 600, json.dumps(rec, separators=(",", ":"))))
            cache_setex_many(to_cache)
        except Exception as exc:
            app.logger.warning("Open-Meteo grid falló: %s", exc)

    out = {"ts": int(time.time()), "lat": [], "lon": [], "t": [], "w": [], "d": [], "p": []}
    for rec in results.values():
        out["lat"].append(rec["lat"])
        out["lon"].append(rec["lon"])
        out["t"].append(rec["t"])
        out["w"].append(rec["w"])
        out["d"].append(rec["d"])
        out["p"].append(rec["p"])

    response = jsonify(out)
    response.headers["Cache-Control"] = "public, max-age=120"
    return response


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5000"))
    app.run(host="0.0.0.0", port=port, debug=False)
