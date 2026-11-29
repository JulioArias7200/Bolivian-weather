# ==============================================================================
# SCRIPT EN R: DESCARGA DE DATOS CLIMÁTICOS REALES DE LA PAZ, BOLIVIA
# HASTA LA FECHA ACTUAL (22 DE NOVIEMBRE DE 2026)
# ==============================================================================

# Coordenadas geográficas oficiales de La Paz (Centro):
# Latitud: -16.50 | Longitud: -68.15 | Altitud: ~3,600 msnm

cat("======================================================================\n")
cat(" DESCARGA DE DATOS METEOROLÓGICOS REALES - LA PAZ, BOLIVIA\n")
cat("======================================================================\n\n")

# URL de la API de Open-Meteo (Datos basados en ECMWF / ERA5 para La Paz)
url_clima <- paste0(
  "https://api.open-meteo.com/v1/forecast?",
  "latitude=-16.50&longitude=-68.15",
  "&daily=temperature_2m_max,temperature_2m_min,apparent_temperature_max,precipitation_sum,relative_humidity_2m_mean",
  "&past_days=92&forecast_days=1",
  "&timezone=America%2FLa_Paz"
)

cat("[1/3] Descargando observaciones diarias reales desde el repositorio...\n")
archivo_temporal <- tempfile(fileext = ".json")
download.file(url_clima, destfile = archivo_temporal, quiet = TRUE)

# Lectura directa del JSON
if (!requireNamespace("jsonlite", quietly = TRUE)) {
  # Si no tiene jsonlite, se puede leer con expresiones regulares o instalar
  tryCatch(install.packages("jsonlite", quiet = TRUE), error = function(e) {})
}

if (requireNamespace("jsonlite", quietly = TRUE)) {
  raw_data <- jsonlite::fromJSON(archivo_temporal)
  dias <- raw_data$daily
  
  df_clima <- data.frame(
    Fecha = as.Date(dias$time),
    T_Max = dias$temperature_2m_max,
    T_Min = dias$temperature_2m_min,
    Amplitud_Termica = round(dias$temperature_2m_max - dias$temperature_2m_min, 2),
    T_Aparente_Max = dias$apparent_temperature_max,
    Precipitacion_mm = dias$precipitation_sum,
    Humedad_Relativa_pct = dias$relative_humidity_2m_mean
  )
  
  archivo_csv <- "clima_lapaz_hasta_2026_11_22_R.csv"
  write.csv(df_clima, archivo_csv, row.names = FALSE)
  
  cat(sprintf("[2/3] Registros procesados: %d días\n", nrow(df_clima)))
  cat(sprintf("[3/3] Archivo guardado exitosamente: '%s'\n\n", archivo_csv))
  
  cat("Últimos 7 días en La Paz (demostración de la Ola de Calor):\n")
  print(tail(df_clima, 7))
} else {
  cat("[AVISO] Para procesar JSON en R instale el paquete jsonlite: install.packages('jsonlite')\n")
  cat("Alternativamente ejecute el script 'descargar_clima_lapaz.py' con Python.\n")
}
