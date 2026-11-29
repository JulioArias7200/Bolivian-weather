# ==============================================================================
# Procesamiento de Series de Tiempo Climáticas de Bolivia por Departamento y Municipio
# Lee:  proyecto/data/clima/<departamento>/<municipio>/<gestion>.csv
#       proyecto/data/geojson/catalogo_municipios.json
# Genera:
#       proyecto/data/procesado/<departamento>/<municipio>.json
#       proyecto/data/procesado/<departamento>/resumen_departamento.json
#       proyecto/data/procesado/bolivia_resumen.json
# ==============================================================================

suppressPackageStartupMessages({
  if (!requireNamespace("jsonlite", quietly = TRUE)) {
    stop("El paquete 'jsonlite' es requerido. Instale con: install.packages('jsonlite')")
  }
  if (!requireNamespace("forecast", quietly = TRUE)) {
    stop("El paquete 'forecast' es requerido. Instale con: install.packages('forecast')")
  }
})

library(jsonlite)
library(forecast)

args <- commandArgs(trailingOnly = TRUE)
filtro_depto <- if (length(args) >= 1 && nzchar(args[1])) args[1] else NULL

ruta_base <- normalizePath("proyecto/data", mustWork = TRUE)
ruta_clima <- file.path(ruta_base, "clima")
ruta_catalogo <- file.path(ruta_base, "geojson", "catalogo_municipios.json")
ruta_procesado <- file.path(ruta_base, "procesado")
dir.create(ruta_procesado, recursive = TRUE, showWarnings = FALSE)

catalogo <- fromJSON(ruta_catalogo, simplifyVector = FALSE)

rmse_fn <- function(actual, pred) sqrt(mean((actual - pred)^2, na.rm = TRUE))
mae_fn <- function(actual, pred) mean(abs(actual - pred), na.rm = TRUE)
mape_fn <- function(actual, pred) {
  valid <- abs(actual) > 0.5
  if (!any(valid)) {
    return(NA_real_)
  }
  mean(abs((actual[valid] - pred[valid]) / actual[valid]) * 100, na.rm = TRUE)
}

clasificar_alerta <- function(tmax_actual, umbral_leve, umbral_extremo) {
  if (is.na(tmax_actual)) {
    return("NORMAL")
  }
  if (tmax_actual >= umbral_extremo) {
    return("ROJA")
  }
  if (tmax_actual >= umbral_leve) {
    return("NARANJA")
  }
  if (tmax_actual >= (umbral_leve - 1.5)) {
    return("AMARILLA")
  }
  return("NORMAL")
}

cargar_csvs_municipio <- function(muni_dir) {
  archivos <- sort(list.files(muni_dir, pattern = "^[0-9]{4}\\.csv$", full.names = TRUE))
  if (length(archivos) == 0) {
    return(NULL)
  }
  lista <- lapply(archivos, function(f) {
    tryCatch(read.csv(f, stringsAsFactors = FALSE), error = function(e) NULL)
  })
  lista <- Filter(Negate(is.null), lista)
  if (length(lista) == 0) {
    return(NULL)
  }
  todas_cols <- unique(unlist(lapply(lista, names)))
  lista <- lapply(lista, function(d) {
    faltantes <- setdiff(todas_cols, names(d))
    for (col in faltantes) d[[col]] <- NA
    d[, todas_cols, drop = FALSE]
  })
  df <- do.call(rbind, lista)
  df <- df[!is.na(df$fecha) & !is.na(df$t_max_c) & !is.na(df$t_min_c), ]
  df <- df[order(df$fecha), ]
  df <- df[!duplicated(df$fecha), ]
  df$fecha_date <- as.Date(df$fecha)
  df
}

procesar_municipio <- function(muni_info) {
  depto_slug <- muni_info$depto_slug
  muni_slug <- muni_info$muni_slug
  out_dir <- file.path(ruta_procesado, depto_slug)
  out_json <- file.path(out_dir, paste0(muni_slug, ".json"))

  if (file.exists(out_json) && file.info(out_json)$size > 1000) {
    ex <- tryCatch(fromJSON(out_json, simplifyVector = TRUE), error = function(e) NULL)
    if (!is.null(ex) && !is.null(ex$pronostico_semanal) &&
        (isTRUE(ex$metadata$total_meses < 24) || !is.null(ex$comparacion_test))) {
      return(list(
        depto_slug = depto_slug,
        departamento = ex$metadata$departamento,
        muni_slug = muni_slug,
        municipio = ex$metadata$municipio,
        lat = ex$metadata$lat,
        lon = ex$metadata$lon,
        t_max_actual = ex$kpis$t_max_actual,
        t_min_actual = ex$kpis$t_min_actual,
        t_max_promedio = ex$kpis$t_max_promedio,
        alerta_actual = ex$kpis$alerta_actual,
        mejor_modelo = ex$metadata$mejor_modelo,
        total_dias = ex$metadata$total_registros_diarios
      ))
    }
  }

  muni_dir <- file.path(ruta_clima, depto_slug, muni_slug)
  if (!dir.exists(muni_dir)) {
    return(NULL)
  }

  df <- cargar_csvs_municipio(muni_dir)
  if (is.null(df) || nrow(df) < 10) {
    return(NULL)
  }

  # KPIs y umbrales de Tukey
  ultimo <- df[nrow(df), ]
  q1 <- as.numeric(quantile(df$t_max_c, 0.25, na.rm = TRUE))
  q3 <- as.numeric(quantile(df$t_max_c, 0.75, na.rm = TRUE))
  iqr_val <- q3 - q1
  umbral_leve <- round(q3 + 1.5 * iqr_val, 2)
  umbral_extremo <- round(q3 + 3.0 * iqr_val, 2)
  alerta <- clasificar_alerta(ultimo$t_max_c, umbral_leve, umbral_extremo)

  # Agregación mensual para modelado estacional (frequency = 12)
  df$ym <- format(df$fecha_date, "%Y-%m")
  mensual <- aggregate(
    cbind(t_max_c, t_min_c, precipitacion_mm) ~ ym,
    data = df,
    FUN = function(x) round(mean(x, na.rm = TRUE), 2)
  )
  mensual <- mensual[order(mensual$ym), ]

  start_ym <- as.numeric(strsplit(mensual$ym[1], "-")[[1]])
  ts_mensual <- ts(mensual$t_max_c, start = c(start_ym[1], start_ym[2]), frequency = 12)

  # Descomposición STL (si hay >= 24 meses)
  stl_out <- NULL
  if (length(ts_mensual) >= 24) {
    fit_stl <- stl(ts_mensual, s.window = "periodic")
    stl_out <- list(
      fechas = mensual$ym,
      observado = round(as.numeric(ts_mensual), 2),
      tendencia = round(as.numeric(fit_stl$time.series[, "trend"]), 2),
      estacional = round(as.numeric(fit_stl$time.series[, "seasonal"]), 2),
      residuo = round(as.numeric(fit_stl$time.series[, "remainder"]), 2)
    )
  }

  # Comparación de modelos (Regresión Lineal, Holt-Winters, ETS, SARIMA)
  n_m <- length(ts_mensual)
  metricas_lista <- list()
  pronostico_12m <- list()
  comparacion_test <- NULL
  mejor_modelo <- "ETS"

  if (n_m >= 24) {
    h_test <- if (n_m >= 36) 12 else max(3, floor(n_m * 0.2))
    n_train <- n_m - h_test
    train_ts <- ts(as.numeric(ts_mensual)[1:n_train], start = start(ts_mensual), frequency = 12)
    test_vals <- as.numeric(ts_mensual)[(n_train + 1):n_m]

    # 1. Regresión Lineal
    t_idx <- seq_len(n_train)
    lm_fit <- lm(as.numeric(train_ts) ~ t_idx)
    lm_pred <- as.numeric(predict(lm_fit, newdata = data.frame(t_idx = (n_train + 1):n_m)))

    # 2. Holt-Winters
    hw_pred <- tryCatch(
      {
        hw_fit <- HoltWinters(train_ts)
        as.numeric(forecast(hw_fit, h = h_test)$mean)
      },
      error = function(e) rep(mean(train_ts), h_test)
    )

    # 3. ETS
    ets_pred <- tryCatch(
      {
        ets_fit <- ets(train_ts)
        as.numeric(forecast(ets_fit, h = h_test)$mean)
      },
      error = function(e) rep(mean(train_ts), h_test)
    )

    # 4. SARIMA (auto.arima)
    arima_pred <- tryCatch(
      {
        ar_fit <- auto.arima(train_ts, seasonal = TRUE)
        as.numeric(forecast(ar_fit, h = h_test)$mean)
      },
      error = function(e) rep(mean(train_ts), h_test)
    )

    modelos_df <- data.frame(
      modelo = c("Regresión Lineal", "Holt-Winters", "ETS", "SARIMA"),
      rmse = round(c(
        rmse_fn(test_vals, lm_pred),
        rmse_fn(test_vals, hw_pred),
        rmse_fn(test_vals, ets_pred),
        rmse_fn(test_vals, arima_pred)
      ), 3),
      mae = round(c(
        mae_fn(test_vals, lm_pred),
        mae_fn(test_vals, hw_pred),
        mae_fn(test_vals, ets_pred),
        mae_fn(test_vals, arima_pred)
      ), 3),
      mape = round(c(
        mape_fn(test_vals, lm_pred),
        mape_fn(test_vals, hw_pred),
        mape_fn(test_vals, ets_pred),
        mape_fn(test_vals, arima_pred)
      ), 2),
      stringsAsFactors = FALSE
    )
    mejor_modelo <- modelos_df$modelo[which.min(modelos_df$rmse)]
    metricas_lista <- lapply(seq_len(nrow(modelos_df)), function(i) as.list(modelos_df[i, ]))
    comparacion_test <- list(
      fechas = mensual$ym[(n_train + 1):n_m],
      real = round(test_vals, 2),
      lm = round(lm_pred, 2),
      hw = round(hw_pred, 2),
      ets = round(ets_pred, 2),
      arima = round(arima_pred, 2)
    )

    # Pronóstico final a 12 meses sobre la serie completa
    fit_full <- if (mejor_modelo == "SARIMA") {
      tryCatch(auto.arima(ts_mensual, seasonal = TRUE, stepwise = TRUE, approximation = TRUE), error = function(e) ets(ts_mensual))
    } else if (mejor_modelo == "Holt-Winters") {
      tryCatch(HoltWinters(ts_mensual), error = function(e) ets(ts_mensual))
    } else {
      ets(ts_mensual)
    }
    fc_12 <- forecast(fit_full, h = 12, level = c(80, 95))
    ultima_fecha_m <- as.Date(paste0(mensual$ym[n_m], "-01"))
    fechas_fc_m <- format(seq(ultima_fecha_m, by = "month", length.out = 13)[-1], "%Y-%m")
    pronostico_12m <- lapply(seq_len(12), function(i) {
      list(
        fecha = fechas_fc_m[i],
        estimada = round(as.numeric(fc_12$mean[i]), 2),
        inf_80 = round(as.numeric(fc_12$lower[i, 1]), 2),
        sup_80 = round(as.numeric(fc_12$upper[i, 1]), 2),
        inf_95 = round(as.numeric(fc_12$lower[i, 2]), 2),
        sup_95 = round(as.numeric(fc_12$upper[i, 2]), 2)
      )
    })
  }

  # Pronóstico semanal multivariado (h = 7 días) sobre últimos 365 días
  df_rec <- tail(df, min(nrow(df), 365))
  pronosticar_7d <- function(vec, piso = -Inf) {
    vec_num <- suppressWarnings(as.numeric(vec))
    if (all(is.na(vec_num))) {
      return(NULL)
    }
    vec_num[is.na(vec_num)] <- median(vec_num, na.rm = TRUE)
    ts_v <- ts(vec_num, frequency = 7)
    fc <- tryCatch(
      forecast(ets(ts_v), h = 7, level = c(80, 95)),
      error = function(e) forecast(HoltWinters(ts_v), h = 7, level = c(80, 95))
    )
    list(
      est = pmax(round(as.numeric(fc$mean), 2), piso),
      inf80 = pmax(round(as.numeric(fc$lower[, 1]), 2), piso),
      sup80 = pmax(round(as.numeric(fc$upper[, 1]), 2), piso),
      inf95 = pmax(round(as.numeric(fc$lower[, 2]), 2), piso),
      sup95 = pmax(round(as.numeric(fc$upper[, 2]), 2), piso)
    )
  }

  fc_tmax <- pronosticar_7d(df_rec$t_max_c)
  fc_tmin <- pronosticar_7d(df_rec$t_min_c)
  fc_prec <- pronosticar_7d(df_rec$precipitacion_mm, piso = 0)
  fc_hum <- pronosticar_7d(df_rec$humedad_relativa_pct, piso = 0)
  fc_vien <- if ("viento_max_kmh" %in% names(df_rec)) pronosticar_7d(df_rec$viento_max_kmh, piso = 0) else NULL
  fc_pres <- if ("presion_hpa" %in% names(df_rec)) pronosticar_7d(df_rec$presion_hpa, piso = 400) else NULL

  fechas_fc_d <- format(seq(max(df$fecha_date) + 1, by = "day", length.out = 7), "%Y-%m-%d")
  pronostico_semanal <- lapply(seq_len(7), function(i) {
    list(
      fecha = fechas_fc_d[i],
      estimada = fc_tmax$est[i],
      inf_80 = fc_tmax$inf80[i],
      sup_80 = fc_tmax$sup80[i],
      inf_95 = fc_tmax$inf95[i],
      sup_95 = fc_tmax$sup95[i],
      t_min = if (!is.null(fc_tmin)) fc_tmin$est[i] else NA_real_,
      precipitacion_mm = if (!is.null(fc_prec)) fc_prec$est[i] else 0,
      humedad_pct = if (!is.null(fc_hum)) min(100, fc_hum$est[i]) else NA_real_,
      viento_kmh = if (!is.null(fc_vien)) fc_vien$est[i] else NA_real_,
      presion_hpa = if (!is.null(fc_pres)) fc_pres$est[i] else NA_real_
    )
  })

  # Serie diaria reciente (últimos 180 días para visualización ligera)
  df_180 <- tail(df, min(nrow(df), 180))

  resultado <- list(
    metadata = list(
      depto_slug = depto_slug,
      departamento = muni_info$departamento,
      muni_slug = muni_slug,
      municipio = muni_info$municipio,
      cod_ine = muni_info$cod_ine,
      lat = muni_info$lat,
      lon = muni_info$lon,
      total_registros_diarios = nrow(df),
      total_meses = n_m,
      fecha_inicio = as.character(min(df$fecha_date)),
      fecha_fin = as.character(max(df$fecha_date)),
      mejor_modelo = mejor_modelo
    ),
    kpis = list(
      t_max_actual = round(ultimo$t_max_c, 2),
      t_min_actual = round(ultimo$t_min_c, 2),
      amplitud_actual = round(ultimo$amplitud_termica_c, 2),
      humedad_actual = ultimo$humedad_relativa_pct,
      fecha_actual = ultimo$fecha,
      alerta_actual = alerta,
      t_max_historica = round(max(df$t_max_c, na.rm = TRUE), 2),
      t_min_historica = round(min(df$t_min_c, na.rm = TRUE), 2),
      t_max_promedio = round(mean(df$t_max_c, na.rm = TRUE), 2)
    ),
    umbrales_tukey = list(
      q1 = round(q1, 2),
      q3 = round(q3, 2),
      iqr = round(iqr_val, 2),
      umbral_leve = umbral_leve,
      umbral_extremo = umbral_extremo
    ),
    metricas_modelos = metricas_lista,
    serie_mensual = list(
      fechas = mensual$ym,
      t_max_c = mensual$t_max_c,
      t_min_c = mensual$t_min_c,
      precipitacion_mm = mensual$precipitacion_mm
    ),
    serie_diaria_reciente = list(
      fechas = df_180$fecha,
      t_max_c = df_180$t_max_c,
      t_min_c = df_180$t_min_c
    ),
    stl = stl_out,
    comparacion_test = comparacion_test,
    pronostico_semanal = pronostico_semanal,
    pronostico_14_dias = pronostico_semanal,
    pronostico_12_meses = pronostico_12m
  )

  out_dir <- file.path(ruta_procesado, depto_slug)
  dir.create(out_dir, recursive = TRUE, showWarnings = FALSE)
  write_json(resultado, file.path(out_dir, paste0(muni_slug, ".json")), auto_unbox = TRUE, pretty = TRUE)

  return(list(
    depto_slug = depto_slug,
    departamento = muni_info$departamento,
    muni_slug = muni_slug,
    municipio = muni_info$municipio,
    lat = muni_info$lat,
    lon = muni_info$lon,
    t_max_actual = resultado$kpis$t_max_actual,
    t_min_actual = resultado$kpis$t_min_actual,
    t_max_promedio = resultado$kpis$t_max_promedio,
    alerta_actual = alerta,
    mejor_modelo = mejor_modelo,
    total_dias = nrow(df)
  ))
}

municipios <- catalogo$municipios
if (!is.null(filtro_depto)) {
  municipios <- Filter(function(m) m$depto_slug == filtro_depto, municipios)
}

cat(sprintf("Procesando series de tiempo en R (%d municipios en catálogo)...\n", length(municipios)))

resumenes <- list()
for (m in municipios) {
  res <- tryCatch(procesar_municipio(m), error = function(e) {
    cat(sprintf("[WARN] Error en %s/%s: %s\n", m$depto_slug, m$muni_slug, e$message))
    NULL
  })
  if (!is.null(res)) {
    resumenes[[length(resumenes) + 1]] <- res
  }
}

# Generar resumen por departamento y resumen nacional
deptos_unicos <- unique(sapply(resumenes, function(x) x$depto_slug))
resumen_nacional <- list()

for (d_slug in deptos_unicos) {
  munis_d <- Filter(function(x) x$depto_slug == d_slug, resumenes)
  tmax_vec <- sapply(munis_d, function(x) x$t_max_actual)
  tmin_vec <- sapply(munis_d, function(x) x$t_min_actual)
  depto_res <- list(
    depto_slug = d_slug,
    departamento = munis_d[[1]]$departamento,
    municipios_procesados = length(munis_d),
    t_max_promedio_actual = round(mean(tmax_vec, na.rm = TRUE), 2),
    t_min_promedio_actual = round(mean(tmin_vec, na.rm = TRUE), 2),
    t_max_pico = round(max(tmax_vec, na.rm = TRUE), 2),
    alerta_predominante = names(sort(table(sapply(munis_d, function(x) x$alerta_actual)), decreasing = TRUE))[1],
    municipios = munis_d
  )
  write_json(
    depto_res,
    file.path(ruta_procesado, d_slug, "resumen_departamento.json"),
    auto_unbox = TRUE,
    pretty = TRUE
  )
  resumen_nacional[[length(resumen_nacional) + 1]] <- list(
    depto_slug = d_slug,
    departamento = depto_res$departamento,
    municipios_procesados = depto_res$municipios_procesados,
    t_max_promedio_actual = depto_res$t_max_promedio_actual,
    t_min_promedio_actual = depto_res$t_min_promedio_actual,
    t_max_pico = depto_res$t_max_pico,
    alerta_predominante = depto_res$alerta_predominante
  )
}

write_json(
  list(
    generado_en = format(Sys.time(), "%Y-%m-%dT%H:%M:%S"),
    total_municipios_procesados = length(resumenes),
    departamentos = resumen_nacional
  ),
  file.path(ruta_procesado, "bolivia_resumen.json"),
  auto_unbox = TRUE,
  pretty = TRUE
)

cat(sprintf("[OK] Procesados %d municipios en %d departamentos.\n", length(resumenes), length(deptos_unicos)))
