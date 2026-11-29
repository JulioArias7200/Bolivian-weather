"""
Construye una versión propia, local e independiente de la cartografía oficial de Bolivia
(9 departamentos y 343 municipios/TIOCs en WGS84 EPSG:4326).

Realiza una única extracción inicial (snapshot) desde:
- departamentos_bolivia.geojson
- municipios_bolivia_2024.geojson

Una vez generados los archivos en `proyecto/data/geojson/`, la aplicación web
nunca depende de servicios externos para renderizar los límites territoriales.
"""

import argparse
import json
import os
import re
import unicodedata
import urllib.request
from pathlib import Path

from shapely.geometry import mapping, shape
from shapely.validation import make_valid


BASE_DIR = Path(__file__).resolve().parent
GEOJSON_DIR = BASE_DIR / "geojson"

URLS_FUENTE = {
    "departamentos": (
        "https://raw.githubusercontent.com/lab-tecnosocial/municipios-bolivia-2024/main/"
        "departamentos_bolivia.geojson"
    ),
    "municipios": (
        "https://raw.githubusercontent.com/lab-tecnosocial/municipios-bolivia-2024/main/"
        "municipios_bolivia_2024.geojson"
    ),
}

SLUGS_DEPARTAMENTO = {
    "la paz": "la_paz",
    "cochabamba": "cochabamba",
    "santa cruz": "santa_cruz",
    "pando": "pando",
    "beni": "beni",
    "tarija": "tarija",
    "oruro": "oruro",
    "potosi": "potosi",
    "chuquisaca": "chuquisaca",
}

NOMBRES_DEPARTAMENTO = {
    "la_paz": "La Paz",
    "cochabamba": "Cochabamba",
    "santa_cruz": "Santa Cruz",
    "pando": "Pando",
    "beni": "Beni",
    "tarija": "Tarija",
    "oruro": "Oruro",
    "potosi": "Potosí",
    "chuquisaca": "Chuquisaca (Sucre)",
}


def slugify(texto: str) -> str:
    """Convierte un nombre con tildes/espacios a identificador limpio ASCII."""
    norm = unicodedata.normalize("NFKD", str(texto)).encode("ascii", "ignore").decode("ascii")
    norm = norm.lower().strip()
    norm = re.sub(r"[^a-z0-9]+", "_", norm)
    return norm.strip("_")


def redondear_coords(geom_dict: dict, decimales: int = 5) -> dict:
    """Reduce la precisión de coordenadas para optimizar el tamaño en web (~1 m a 5 decimales)."""
    def _round(obj):
        if isinstance(obj, list):
            if obj and isinstance(obj[0], (int, float)):
                return [round(obj[0], decimales), round(obj[1], decimales)]
            return [_round(item) for item in obj]
        return obj

    out = dict(geom_dict)
    if "coordinates" in out:
        out["coordinates"] = _round(out["coordinates"])
    elif "geometries" in out:
        out["geometries"] = [redondear_coords(g, decimales) for g in out["geometries"]]
    return out


def descargar_json(url: str, destino_cache: Path, force: bool = False) -> dict:
    """Descarga un GeoJSON o reutiliza la copia local si ya existe."""
    if destino_cache.exists() and not force:
        with open(destino_cache, "r", encoding="utf-8") as f:
            return json.load(f)

    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw = resp.read().decode("utf-8")
    data = json.loads(raw)
    destino_cache.parent.mkdir(parents=True, exist_ok=True)
    with open(destino_cache, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    return data


def extraer_propiedad(props: dict, candidatas: list[str], default: str = "") -> str:
    """Obtiene la primera propiedad no vacía según una lista de claves posibles."""
    lower_map = {k.lower(): v for k, v in props.items()}
    for cand in candidatas:
        val = lower_map.get(cand.lower())
        if val is not None and str(val).strip() != "":
            return str(val).strip()
    return default


def normalizar_depto_slug(nombre_depto: str) -> str:
    limpio = slugify(nombre_depto).replace("_", " ")
    if limpio in SLUGS_DEPARTAMENTO:
        return SLUGS_DEPARTAMENTO[limpio]
    return slugify(nombre_depto)


def construir_cartografia(force: bool = False) -> None:
    GEOJSON_DIR.mkdir(parents=True, exist_ok=True)
    raw_dir = GEOJSON_DIR / "_raw"
    raw_dir.mkdir(parents=True, exist_ok=True)

    print("[1/4] Obteniendo capas geográficas base...")
    deptos_raw = descargar_json(
        URLS_FUENTE["departamentos"], raw_dir / "departamentos_raw.geojson", force=force
    )
    munis_raw = descargar_json(
        URLS_FUENTE["municipios"], raw_dir / "municipios_raw.geojson", force=force
    )

    print("[2/4] Procesando los 9 departamentos reales...")
    deptos_features = []
    for feat in deptos_raw.get("features", []):
        props = feat.get("properties", {})
        nombre_depto = extraer_propiedad(
            props, ["nombre_dep", "dep", "departamento", "nom_dep", "nombre", "name"], "Desconocido"
        )
        depto_slug = normalizar_depto_slug(nombre_depto)
        cod_dep = extraer_propiedad(props, ["idep", "cod_dep", "c_dep", "id_dep", "codigo"], "")

        geom = shape(feat["geometry"])
        if not geom.is_valid:
            geom = make_valid(geom)
        pt = geom.representative_point()

        depto_props = {
            "depto_slug": depto_slug,
            "departamento": NOMBRES_DEPARTAMENTO.get(depto_slug, nombre_depto),
            "cod_dep": cod_dep,
            "lat": round(pt.y, 4),
            "lon": round(pt.x, 4),
        }
        geom_clean = redondear_coords(mapping(geom), decimales=5)
        depto_feat = {"type": "Feature", "properties": depto_props, "geometry": geom_clean}
        deptos_features.append(depto_feat)

        depto_dir = GEOJSON_DIR / depto_slug
        depto_dir.mkdir(parents=True, exist_ok=True)
        with open(depto_dir / "departamento.geojson", "w", encoding="utf-8") as f:
            json.dump({"type": "FeatureCollection", "features": [depto_feat]}, f, ensure_ascii=False)

    with open(GEOJSON_DIR / "bolivia_departamentos.geojson", "w", encoding="utf-8") as f:
        json.dump({"type": "FeatureCollection", "features": deptos_features}, f, ensure_ascii=False)
    print(f"      -> {len(deptos_features)} departamentos guardados.")

    print("[3/4] Procesando los 343 municipios y calculando centroides...")
    munis_features = []
    catalogo = []
    usados_por_depto: dict[str, set[str]] = {}

    for feat in munis_raw.get("features", []):
        props = feat.get("properties", {})
        nombre_depto = extraer_propiedad(
            props, ["dep", "departamento", "nom_dep", "nombre_dep"], "Desconocido"
        )
        depto_slug = normalizar_depto_slug(nombre_depto)
        nombre_muni = extraer_propiedad(
            props, ["nombre_mun", "mun", "municipio", "nom_mun", "nombre", "name"], "Municipio"
        )
        cod_ine = extraer_propiedad(
            props, ["cod_mun", "c_mun", "cod_ine", "codigo", "id_mun", "cod_ut"], ""
        )
        if not cod_ine and "idep" in props and "imun" in props:
            cod_ine = f"{props.get('idep','')}{props.get('iprov','')}{props.get('imun','')}"

        muni_slug = slugify(nombre_muni)
        usados = usados_por_depto.setdefault(depto_slug, set())
        if muni_slug in usados:
            muni_slug = f"{muni_slug}_{slugify(cod_ine) or len(usados) + 1}"
        usados.add(muni_slug)

        geom = shape(feat["geometry"])
        if not geom.is_valid:
            geom = make_valid(geom)
        pt = geom.representative_point()
        lat = round(pt.y, 4)
        lon = round(pt.x, 4)

        muni_props = {
            "depto_slug": depto_slug,
            "departamento": NOMBRES_DEPARTAMENTO.get(depto_slug, nombre_depto),
            "muni_slug": muni_slug,
            "municipio": nombre_muni,
            "cod_ine": cod_ine,
            "lat": lat,
            "lon": lon,
        }
        geom_clean = redondear_coords(mapping(geom), decimales=5)
        muni_feat = {"type": "Feature", "properties": muni_props, "geometry": geom_clean}
        munis_features.append(muni_feat)
        catalogo.append(muni_props)

        depto_dir = GEOJSON_DIR / depto_slug
        depto_dir.mkdir(parents=True, exist_ok=True)
        with open(depto_dir / f"{muni_slug}.geojson", "w", encoding="utf-8") as f:
            json.dump({"type": "FeatureCollection", "features": [muni_feat]}, f, ensure_ascii=False)

    with open(GEOJSON_DIR / "bolivia_municipios.geojson", "w", encoding="utf-8") as f:
        json.dump({"type": "FeatureCollection", "features": munis_features}, f, ensure_ascii=False)

    catalogo.sort(key=lambda x: (x["depto_slug"], x["municipio"]))
    with open(GEOJSON_DIR / "catalogo_municipios.json", "w", encoding="utf-8") as f:
        json.dump(
            {
                "total_departamentos": len(deptos_features),
                "total_municipios": len(catalogo),
                "departamentos": [d["properties"] for d in deptos_features],
                "municipios": catalogo,
            },
            f,
            ensure_ascii=False,
            indent=2,
        )

    print(f"[4/4] Cartografía propia lista: {len(deptos_features)} departamentos, {len(catalogo)} municipios.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Construir cartografía propia local de Bolivia.")
    parser.add_argument("--force", action="store_true", help="Forzar re-descarga de fuentes base.")
    args = parser.parse_args()
    construir_cartografia(force=args.force)
