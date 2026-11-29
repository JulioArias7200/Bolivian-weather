# Bolivia Clima — Series de Tiempo y Mapas Interactivos

Sistema web ligero para el análisis, pronóstico semanal/mensual de **series de tiempo climáticas reales** y visualización geográfica sobre los **9 departamentos y 343 municipios de Bolivia**, combinando **Open-Meteo**, procesamiento estadístico en **R**, backend en **Python (Flask)** y despliegue en **Render**.

---

## Arquitectura del Sistema

1. **Cartografía propia local (`data/geojson/`)**: Límites oficiales en WGS84 (EPSG:4326) de los 9 departamentos y 343 municipios, almacenados localmente para no depender de servicios externos en tiempo de ejecución.
2. **Ingesta desde Open-Meteo (`data/`)**:
   - Históricos diarios por gestión (`2026` → `1940`) organizados en `data/clima/<departamento>/<municipio>/<gestion>.csv` con 11 variables (temperatura máx/mín, amplitud térmica, temperatura aparente, precipitación, humedad, viento máx/dirección, presión y nubosidad).
   - Malla semanal animada (`data/animacion/malla_semanal.json`) con 56 cuadros cada 3 horas (7 días) para los 343 municipios.
3. **Procesamiento de Series de Tiempo en R (`r_scripts/procesar_series_departamentos.R`)**:
   - Descomposición **STL** (`stl()`).
   - Comparación de modelos sobre partición temporal: **Regresión Lineal (`lm`)**, **Holt-Winters**, **ETS (`ets`)** y **SARIMA (`auto.arima`)** evaluados con **RMSE**, **MAE** y **MAPE**.
   - Detección de anomalías (umbrales de Tukey) y pronóstico semanal (`h = 7` días) y anual (`h = 12` meses) con intervalos al 80% y 95%.
   - Exportación a JSON en `data/procesado/<departamento>/<municipio>.json`, `resumen_departamento.json` y `bolivia_resumen.json`.
4. **Backend Flask + Frontend Ligero (`app.py`, `templates/`, `static/`)**:
   - Flask con `Gunicorn` (`gevent`), `ProxyFix`, `Flask-Compress` (`zstd`, `br`, `gzip`), manejo de `SIGTERM` y caché TTL (Render Key Value / Redis con fallback en memoria).
   - Interfaz **Jinja2 + HTMX + Alpine.js** con mapa **Leaflet** y gráficos **Plotly.js** (Meteograma semanal sincronizado, Pronóstico R, Histórico + Tukey, STL y Comparación de Modelos).

---

## Estructura del Proyecto

```text
proyecto/
├── app.py                                  # Servidor web Flask y API REST
├── requirements.txt                        # Dependencias Python
├── render.yaml                             # Blueprint de despliegue en Render
├── r_scripts/
│   └── procesar_series_departamentos.R     # Modelado de series de tiempo en R -> JSON
├── templates/
│   ├── index.html                          # Dashboard principal
│   └── partials/depto_panel.html           # Fragmento HTMX por departamento
├── static/
│   ├── css/styles.css                      # Estilos del visor y dashboard
│   └── js/
│       ├── map_dashboard.js                # Mapa Leaflet (9 deptos + 343 munis) y gráficos Plotly
│       └── animacion_clima.js              # Reproductor semanal, IDW, Streamlines, Isolíneas y Meteograma
└── data/
    ├── construir_cartografia_propia.py     # Genera los GeoJSON propios y catalogo_municipios.json
    ├── descargar_clima_lapaz.py            # Módulo base Open-Meteo (11 variables)
    ├── descargar_bolivia_municipios.py     # Descarga por lotes y gestión (descendente)
    ├── descargar_malla_animada.py          # Descarga pronóstico 7 días (56 cuadros x 343 munis)
    ├── geojson/                            # Cartografía propia (9 deptos + 343 munis)
    ├── procesado/                          # Resultados JSON generados por R
    └── animacion/                          # malla_semanal.json para animación en el mapa
```

---

## Instalación y Uso Local

### 1. Dependencias
```bash
pip install -r requirements.txt
```
En **R** (v4.x):
```r
install.packages(c("jsonlite", "forecast"))
```

### 2. Pipeline de Datos y Modelado
```bash
# 1. Construir cartografía propia (solo la primera vez)
python data/construir_cartografia_propia.py

# 2. Descargar históricos por gestión (ej. 2026 -> 2021) y malla semanal
python data/descargar_bolivia_municipios.py --min-year 2021
python data/descargar_malla_animada.py

# 3. Procesar series de tiempo en R
Rscript r_scripts/procesar_series_departamentos.R
```

### 3. Iniciar el Servidor Web
```bash
python app.py
```
Abrir `http://127.0.0.1:5000` en el navegador.

---

## Endpoints API Principales

| Endpoint | Descripción |
| :--- | :--- |
| `GET /` | Vista principal del mapa y dashboard |
| `GET /healthz` | Health check para Render (`200 OK`) |
| `GET /api/bolivia/resumen` | Resumen nacional de los 9 departamentos |
| `GET /api/departamento/<depto>/resumen` | Resumen y ranking municipal del departamento |
| `GET /api/serie/<depto>/<muni>` | Serie histórica, STL, métricas y pronósticos de R |
| `GET /api/geojson/departamentos` | GeoJSON real de los 9 departamentos |
| `GET /api/geojson/municipios` | GeoJSON real de los 343 municipios |
| `GET /api/animacion/semanal` | Malla horaria semanal (56 cuadros × 343 municipios) |
| `GET /api/weather/grid` | Muestreo espacial en vivo desde Open-Meteo (JSON columnar) |

---

## Despliegue en Render

El archivo `render.yaml` configura el servicio web con `gunicorn app:app --worker-class gevent --workers 1 --worker-connections 200 --preload --bind 0.0.0.0:$PORT`, `PYTHON_VERSION: "3.12"` y `healthCheckPath: /healthz`.
