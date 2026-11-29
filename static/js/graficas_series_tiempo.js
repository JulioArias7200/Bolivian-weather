// Bloque 1: Gráfica en Vivo por Rango de Fechas + 4 Gráficas de series_tiempo.pdf
(() => {
  let serieR = null;
  let rangoData = null;
  let tabB1 = "rango";
  let rangoAnimTimer = null;
  let rangoPlaying = false;
  let deptoActivo = "la_paz";
  let muniActivo = "nuestra_senora_de_la_paz";

  window.cargarBloque1Municipio = async (deptoSlug, muniSlug, dataR) => {
    deptoActivo = deptoSlug;
    muniActivo = muniSlug;
    serieR = dataR;
    await window.consultarRangoFechas();
    window.redibujarBloque1(tabB1);
  };

  window.consultarRangoFechas = async () => {
    const ini = document.getElementById("rango-inicio")?.value || "2026-01-01";
    const fin = document.getElementById("rango-fin")?.value || "2026-11-29";
    const resp = await fetch(`/api/serie/${deptoActivo}/${muniActivo}/rango?inicio=${ini}&fin=${fin}`);
    if (!resp.ok) return;
    rangoData = await resp.json();
    if (tabB1 === "rango") window.redibujarBloque1("rango");
  };

  window.toggleReproducirRango = () => {
    const btn = document.getElementById("btn-play-rango");
    if (rangoPlaying) {
      clearInterval(rangoAnimTimer);
      rangoPlaying = false;
      if (btn) btn.textContent = "▶ Reproducir Rango";
      return;
    }
    if (!rangoData || rangoData.sin_datos || !rangoData.fechas.length) return;
    tabB1 = "rango";
    rangoPlaying = true;
    if (btn) btn.textContent = "⏸ Detener";

    let idx = Math.max(5, Math.floor(rangoData.fechas.length * 0.05));
    const step = Math.max(1, Math.floor(rangoData.fechas.length / 45));

    rangoAnimTimer = setInterval(() => {
      idx = Math.min(rangoData.fechas.length, idx + step);
      dibujarRangoHasta(idx);
      if (idx >= rangoData.fechas.length) {
        clearInterval(rangoAnimTimer);
        rangoPlaying = false;
        if (btn) btn.textContent = "▶ Reproducir Rango";
      }
    }, 120);
  };

  function dibujarRangoHasta(limite) {
    if (!window.Plotly || !rangoData) return;
    const el = document.getElementById("plotly-series");
    if (rangoData.sin_datos) {
      Plotly.newPlot(el, [], {
        title: "Sin datos para este rango de fechas",
        paper_bgcolor: "rgba(0,0,0,0)",
        plot_bgcolor: "rgba(15,23,42,0.5)",
        font: { color: "#ef4444" },
      });
      return;
    }
    const f = rangoData.fechas.slice(0, limite);
    const tmax = rangoData.t_max_c.slice(0, limite);
    const tmin = rangoData.t_min_c.slice(0, limite);
    const prec = rangoData.precipitacion_mm.slice(0, limite);

    Plotly.newPlot(
      el,
      [
        { x: f, y: tmax, name: "T. Máx (°C)", type: "scatter", line: { color: "#f97316", width: 2 } },
        { x: f, y: tmin, name: "T. Mín (°C)", type: "scatter", line: { color: "#38bdf8", width: 2 } },
        { x: f, y: prec, name: "Lluvia (mm)", type: "bar", yaxis: "y2", marker: { color: "rgba(56,189,248,0.45)" } },
      ],
      {
        title: `Comportamiento Climático (${rangoData.inicio} → ${rangoData.fin}) — ${muniActivo.replaceAll("_", " ")}`,
        paper_bgcolor: "rgba(0,0,0,0)",
        plot_bgcolor: "rgba(15,23,42,0.5)",
        font: { color: "#e2e8f0" },
        margin: { t: 38, r: 45, b: 40, l: 48 },
        xaxis: { gridcolor: "#334155" },
        yaxis: { title: "Temperatura (°C)", gridcolor: "#334155" },
        yaxis2: { title: "Lluvia (mm)", overlaying: "y", side: "right", showgrid: false },
      },
      { responsive: true }
    );
  }

  window.redibujarBloque1 = (tab) => {
    tabB1 = tab;
    if (!window.Plotly) return;
    const el = document.getElementById("plotly-series");
    const layoutBase = {
      paper_bgcolor: "rgba(0,0,0,0)",
      plot_bgcolor: "rgba(15,23,42,0.5)",
      font: { color: "#e2e8f0" },
      margin: { t: 38, r: 25, b: 40, l: 50 },
      xaxis: { gridcolor: "#334155" },
      yaxis: { title: "Temperatura (°C)", gridcolor: "#334155" },
    };

    if (tab === "rango") {
      if (rangoData) dibujarRangoHasta(rangoData.fechas.length);
      return;
    }
    if (!serieR) return;

    if (tab === "original") {
      const sm = serieR.serie_mensual;
      Plotly.newPlot(
        el,
        [
          { x: sm.fechas, y: sm.t_max_c, name: "T. Máx (°C)", type: "scatter", line: { color: "#38bdf8", width: 2 } },
          { x: sm.fechas, y: sm.t_min_c, name: "T. Mín (°C)", type: "scatter", line: { color: "#22c55e", width: 1.5 } },
        ],
        { ...layoutBase, title: `Serie Temporal Original — ${serieR.metadata.municipio}` },
        { responsive: true }
      );
    } else if (tab === "stl") {
      if (!serieR.stl) {
        Plotly.newPlot(el, [], { ...layoutBase, title: "STL requiere >= 24 meses de histórico local" });
        return;
      }
      const s = serieR.stl;
      Plotly.newPlot(
        el,
        [
          { x: s.fechas, y: s.observado, name: "Observado", yaxis: "y1", line: { color: "#38bdf8" } },
          { x: s.fechas, y: s.tendencia, name: "Tendencia", yaxis: "y2", line: { color: "#f97316" } },
          { x: s.fechas, y: s.estacional, name: "Estacionalidad", yaxis: "y3", line: { color: "#22c55e" } },
          { x: s.fechas, y: s.residuo, name: "Residuo", yaxis: "y4", type: "bar", marker: { color: "#94a3b8" } },
        ],
        {
          ...layoutBase,
          title: `Descomposición STL (4 paneles) — ${serieR.metadata.municipio}`,
          grid: { rows: 4, columns: 1, pattern: "coupled" },
          yaxis: { title: "Obs", gridcolor: "#334155" },
          yaxis2: { title: "Tend", gridcolor: "#334155" },
          yaxis3: { title: "Estac", gridcolor: "#334155" },
          yaxis4: { title: "Resid", gridcolor: "#334155" },
          margin: { t: 38, r: 20, b: 30, l: 55 },
        },
        { responsive: true }
      );
    } else if (tab === "holtwinters") {
      const sm = serieR.serie_mensual;
      const fc = (serieR.pronostico_12_meses && serieR.pronostico_12_meses.length)
        ? serieR.pronostico_12_meses
        : serieR.pronostico_semanal;
      const histX = (serieR.pronostico_12_meses && serieR.pronostico_12_meses.length)
        ? sm.fechas.slice(-36)
        : serieR.serie_diaria_reciente.fechas.slice(-45);
      const histY = (serieR.pronostico_12_meses && serieR.pronostico_12_meses.length)
        ? sm.t_max_c.slice(-36)
        : serieR.serie_diaria_reciente.t_max_c.slice(-45);

      Plotly.newPlot(
        el,
        [
          { x: histX, y: histY, name: "Histórico", line: { color: "#e2e8f0" } },
          { x: fc.map((d) => d.fecha), y: fc.map((d) => d.sup_95), showlegend: false, line: { width: 0 } },
          { x: fc.map((d) => d.fecha), y: fc.map((d) => d.inf_95), name: "IC 95%", fill: "tonexty", fillcolor: "rgba(56,189,248,0.18)", line: { width: 0 } },
          { x: fc.map((d) => d.fecha), y: fc.map((d) => d.estimada), name: "Pronóstico", line: { color: "#f97316", width: 2.5 } },
        ],
        { ...layoutBase, title: `Pronóstico de Serie Temporal — ${serieR.metadata.municipio}` },
        { responsive: true }
      );
    } else if (tab === "modelos") {
      const ct = serieR.comparacion_test;
      if (!ct) {
        const met = serieR.metricas_modelos || [];
        Plotly.newPlot(
          el,
          [
            { x: met.map((m) => m.modelo), y: met.map((m) => m.rmse), name: "RMSE", type: "bar" },
            { x: met.map((m) => m.modelo), y: met.map((m) => m.mae), name: "MAE", type: "bar" },
          ],
          { ...layoutBase, barmode: "group", title: "Comparación de Error (Test)" },
          { responsive: true }
        );
        return;
      }
      Plotly.newPlot(
        el,
        [
          { x: ct.fechas, y: ct.real, name: "Real (Test)", line: { color: "#f8fafc", width: 2.5 } },
          { x: ct.fechas, y: ct.hw, name: "Holt-Winters", line: { color: "#22c55e", width: 2 } },
          { x: ct.fechas, y: ct.arima, name: "SARIMA", line: { color: "#f97316", width: 2 } },
          { x: ct.fechas, y: ct.lm, name: "Regresión Lineal", line: { color: "#38bdf8", dash: "dash" } },
        ],
        { ...layoutBase, title: `Comparación de Modelos (serietiempo5.R) — ${serieR.metadata.municipio}` },
        { responsive: true }
      );
    }
  };
})();
