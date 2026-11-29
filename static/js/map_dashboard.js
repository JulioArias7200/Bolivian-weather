// Mapa Leaflet (cartografía propia local) + Gráficos Plotly (JSON procesado en R)
(() => {
  let map;
  let capaDeptos = null;
  let capaMunis = null;
  let layerMuniSeleccionado = null;
  let capaGrid = null;
  let gridActivo = false;
  let gridAbort = null;
  let serieActual = null;
  let tabActual = "meteograma";
  let unidadActual = "C";
  let modoFechaHist = false;
  let datosFechaHist = null;

  window.getMapaLeaflet = () => map;
  window.getCapaMunicipios = () => capaMunis;
  window.getTabActual = () => tabActual;
  window.esModoFechaHistorica = () => modoFechaHist;

  const COLORES_ALERTA = {
    NORMAL: "#22c55e",
    AMARILLA: "#eab308",
    NARANJA: "#f97316",
    ROJA: "#ef4444",
    SIN_DATOS: "#64748b",
  };

  function convertirTemp(valC) {
    if (valC === null || valC === undefined || Number.isNaN(valC)) return null;
    return unidadActual === "F" ? Number(((valC * 9) / 5 + 32).toFixed(2)) : Number(valC);
  }

  function sufijoTemp() {
    return unidadActual === "F" ? "°F" : "°C";
  }

  function colorPorAlerta(alerta) {
    return COLORES_ALERTA[alerta] || COLORES_ALERTA.SIN_DATOS;
  }

  async function inicializarMapa() {
    map = L.map("map", { minZoom: 4, maxZoom: 13 }).setView([-16.5, -64.5], 5);

    // Mapa base satelital realista (Esri World Imagery, gratuito y sin API key)
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      attribution: "Tiles &copy; Esri &mdash; World Imagery",
      maxZoom: 18,
    }).addTo(map);

    await cargarDepartamentos();
    await cargarTodosMunicipios();

    // Muestreo Open-Meteo en vivo al mover el mapa si está activado
    let timer = null;
    map.on("moveend", () => {
      if (!gridActivo) return;
      clearTimeout(timer);
      timer = setTimeout(cargarMallaEnVivo, 350);
    });

    // Cargar La Paz por defecto al iniciar
    cargarSerieMunicipio("la_paz", "nuestra_senora_de_la_paz").catch(() => {
      cargarSerieMunicipio("la_paz", "la_paz").catch(() => {});
    });
  }

  async function cargarDepartamentos() {
    const resp = await fetch("/api/geojson/departamentos");
    if (!resp.ok) return;
    const geo = await resp.json();

    if (capaDeptos) map.removeLayer(capaDeptos);
    capaDeptos = L.geoJSON(geo, {
      style: () => ({
        color: "#f8fafc",
        weight: 2.2,
        fillOpacity: 0.04,
      }),
      onEachFeature: (feat, layer) => {
        const p = feat.properties;
        layer.on("click", async () => {
          if (!capaMunis) {
            document.getElementById("map-breadcrumb").textContent = `${p.departamento} (Municipios)`;
            if (window.htmx) {
              htmx.ajax("GET", `/partials/depto-panel/${p.depto_slug}`, "#depto-panel");
            }
            await cargarMunicipiosDepto(p.depto_slug, layer.getBounds());
          }
        });
      },
    }).addTo(map);
  }

  async function cargarTodosMunicipios() {
    const resp = await fetch("/api/geojson/municipios");
    if (!resp.ok) {
      document.getElementById("map-breadcrumb").textContent = `Error ${resp.status} cargando municipios (reinicia app.py)`;
      return;
    }
    const geo = await resp.json();

    if (capaMunis) map.removeLayer(capaMunis);
    layerMuniSeleccionado = null;
    capaMunis = L.geoJSON(geo, {
      style: (feat) => ({
        color: "#cbd5e1",
        weight: 1.0,
        opacity: 0.85,
        fillColor: colorPorAlerta(feat.properties.alerta_actual),
        fillOpacity: feat.properties.procesado ? 0.58 : 0.18,
      }),
      onEachFeature: (feat, layer) => {
        const p = feat.properties;
        const tmax = p.t_max_actual != null ? `${convertirTemp(p.t_max_actual)} ${sufijoTemp()}` : "Sin procesar en R";
        const tmin = p.t_min_actual != null ? `${convertirTemp(p.t_min_actual)} ${sufijoTemp()}` : "—";
        layer.bindTooltip(`<strong>${p.municipio}</strong> (${p.departamento})<br/>T. Máx: ${tmax}`);
        layer.bindPopup(`
          <div style="min-width:200px;font-size:13px;line-height:1.45;">
            <strong style="font-size:14px;">${p.municipio}</strong><br/>
            <span>Departamento: <b>${p.departamento}</b></span><br/>
            <span>Código INE: <code>${p.cod_ine || "—"}</code></span><br/>
            <span>Coordenadas: ${p.lat}, ${p.lon}</span><br/>
            <hr style="margin:6px 0;border-color:#cbd5e1;"/>
            ${p.procesado
              ? `<span>T. Máx actual: <b>${tmax}</b> | T. Mín: <b>${tmin}</b></span><br/>
                 <span>Alerta: <b>${p.alerta_actual}</b> | Modelo: <b>${p.mejor_modelo || "N/A"}</b></span><br/>
                 <a href="#detalle-municipio" style="display:inline-block;margin-top:6px;color:#0284c7;font-weight:600;">Ver series de tiempo ↓</a>`
              : `<span style="color:#64748b;">Estado: Pendiente de descarga/procesamiento en R</span>`
            }
          </div>
        `);
        layer.on("mouseover", () => {
          if (layer !== layerMuniSeleccionado) {
            layer.setStyle({ weight: 2.2, color: "#f8fafc" });
          }
        });
        layer.on("mouseout", () => {
          if (layer !== layerMuniSeleccionado) {
            layer.setStyle({ weight: 1.0, color: "#cbd5e1" });
          }
        });
        layer.on("click", () => {
          if (layerMuniSeleccionado && layerMuniSeleccionado !== layer) {
            layerMuniSeleccionado.setStyle({ weight: 1.0, color: "#cbd5e1", fillOpacity: 0.58 });
          }
          layerMuniSeleccionado = layer;
          layer.setStyle({ weight: 3.5, color: "#38bdf8", opacity: 1, fillOpacity: 0.78 });
          layer.bringToFront();

          document.getElementById("map-breadcrumb").textContent = `${p.departamento} → ${p.municipio}`;
          if (window.htmx) {
            htmx.ajax("GET", `/partials/depto-panel/${p.depto_slug}`, "#depto-panel");
          }
          if (window.seleccionarMunicipioAnimacion) {
            window.seleccionarMunicipioAnimacion(p.depto_slug, p.muni_slug);
          }
          if (p.procesado) {
            cargarSerieMunicipio(p.depto_slug, p.muni_slug);
          } else {
            document.getElementById("kpi-muni").textContent = `${p.municipio} (${p.departamento})`;
            document.getElementById("kpi-tmax").textContent = "Sin datos";
            document.getElementById("kpi-tmin").textContent = "Sin datos";
            document.getElementById("kpi-modelo").textContent = "Pendiente";
            document.getElementById("kpi-alerta").textContent = "SIN DATOS";
          }
        });
      },
    }).addTo(map);

    if (capaMunis) capaMunis.bringToFront();
    document.getElementById("map-breadcrumb").textContent = "Bolivia (9 Deptos · 343 Municipios)";
  }

  window.toggleTodosMunicipios = async () => {
    const btn = document.getElementById("btn-toggle-munis");
    if (capaMunis) {
      map.removeLayer(capaMunis);
      capaMunis = null;
      btn.classList.remove("btn-active");
      document.getElementById("map-breadcrumb").textContent = "Bolivia (Solo 9 Departamentos)";
    } else {
      btn.classList.add("btn-active");
      await cargarTodosMunicipios();
    }
  };

  async function cargarMunicipiosDepto(deptoSlug, bounds) {
    const resp = await fetch(`/api/geojson/municipios/${deptoSlug}`);
    if (!resp.ok) return;
    const geo = await resp.json();

    if (capaMunis) map.removeLayer(capaMunis);
    capaMunis = L.geoJSON(geo, {
      style: (feat) => ({
        color: "#38bdf8",
        weight: 1,
        fillColor: colorPorAlerta(feat.properties.alerta_actual),
        fillOpacity: feat.properties.procesado ? 0.65 : 0.15,
      }),
      onEachFeature: (feat, layer) => {
        const p = feat.properties;
        const tmax = p.t_max_actual != null ? `${convertirTemp(p.t_max_actual)} ${sufijoTemp()}` : "Pendiente";
        layer.bindPopup(`
          <strong>${p.municipio}</strong> (${p.departamento})<br/>
          Cód. INE: ${p.cod_ine}<br/>
          T. Máx: ${tmax}<br/>
          Modelo: ${p.mejor_modelo || "N/A"}
        `);
        layer.on("click", () => {
          if (p.procesado) {
            cargarSerieMunicipio(p.depto_slug, p.muni_slug);
          }
        });
      },
    }).addTo(map);

    if (bounds) map.fitBounds(bounds, { padding: [20, 20] });
  }

  window.volverVistaNacional = () => {
    if (capaMunis) {
      map.removeLayer(capaMunis);
      capaMunis = null;
    }
    if (capaDeptos) {
      map.fitBounds(capaDeptos.getBounds(), { padding: [20, 20] });
    }
    document.getElementById("map-breadcrumb").textContent = "Bolivia (9 Departamentos)";
  };

  window.seleccionarDesdeSelector = (deptoSlug, muniSlug) => {
    if (!muniSlug) return;
    document.getElementById("map-breadcrumb").textContent = `${deptoSlug.replaceAll("_", " ")} → ${muniSlug.replaceAll("_", " ")}`;
    if (window.seleccionarMunicipioAnimacion) {
      window.seleccionarMunicipioAnimacion(deptoSlug, muniSlug);
    }
    window.cargarSerieMunicipio(deptoSlug, muniSlug);
  };

  window.cargarSerieMunicipio = async (deptoSlug, muniSlug) => {
    const resp = await fetch(`/api/serie/${deptoSlug}/${muniSlug}`);
    if (!resp.ok) return;
    serieActual = await resp.json();
    actualizarKPIs();
    if (window.cargarBloque1Municipio) {
      window.cargarBloque1Municipio(deptoSlug, muniSlug, serieActual);
    }
  };

  function colorTempHist(t) {
    if (t == null) return "#64748b";
    if (t <= 8) return "#3b82f6";
    if (t <= 15) return "#06b6d4";
    if (t <= 22) return "#22c55e";
    if (t <= 28) return "#eab308";
    if (t <= 33) return "#f97316";
    return "#ef4444";
  }

  window.aplicarFechaHistorica = async () => {
    const fecha = document.getElementById("hist-date-input")?.value;
    if (!fecha) return;
    const resp = await fetch(`/api/mapa/fecha?fecha=${fecha}`);
    if (!resp.ok) return;
    datosFechaHist = await resp.json();
    modoFechaHist = true;
    document.getElementById("map-breadcrumb").textContent = `Histórico Local: ${fecha}`;

    if (!capaMunis) return;
    capaMunis.eachLayer((layer) => {
      const p = layer.feature.properties;
      const d = datosFechaHist.municipios[`${p.depto_slug}/${p.muni_slug}`];
      if (!d || d.sin_datos) {
        layer.setStyle({ fillColor: "#475569", fillOpacity: 0.45, color: "#94a3b8", weight: 0.8 });
        layer.setTooltipContent(`<strong>${p.municipio}</strong> (${p.departamento})<br/><span style="color:#ef4444;font-weight:700;">Sin datos para esta fecha</span>`);
        layer.setPopupContent(`
          <div style="min-width:210px;font-size:13px;line-height:1.45;">
            <strong style="font-size:14px;">${p.municipio}</strong> (${p.departamento})<br/>
            <span>Fecha consultada: <b>${fecha}</b></span><br/>
            <hr style="margin:6px 0;border-color:#cbd5e1;"/>
            <span style="color:#ef4444;font-weight:700;">Sin datos para esta fecha</span>
          </div>
        `);
      } else {
        layer.setStyle({ fillColor: colorTempHist(d.t_max), fillOpacity: 0.7, color: "#f8fafc", weight: 1.0 });
        layer.setTooltipContent(`<strong>${p.municipio}</strong> (${fecha})<br/>T. Máx: <b>${d.t_max} °C</b> | T. Mín: ${d.t_min} °C`);
        layer.setPopupContent(`
          <div style="min-width:210px;font-size:13px;line-height:1.45;">
            <strong style="font-size:14px;">${p.municipio}</strong> (${p.departamento})<br/>
            <span>Fecha histórica: <b>${fecha}</b></span><br/>
            <hr style="margin:6px 0;border-color:#cbd5e1;"/>
            <span>T. Máx: <b>${d.t_max ?? "—"} °C</b> | T. Mín: <b>${d.t_min ?? "—"} °C</b></span><br/>
            <span>Lluvia: <b>${d.prec ?? 0} mm</b> | Humedad: <b>${d.hum ?? "—"}%</b></span><br/>
            <span>Viento máx: <b>${d.viento ?? "—"} km/h</b></span>
          </div>
        `);
      }
    });
  };

  window.limpiarFechaHistorica = () => {
    modoFechaHist = false;
    datosFechaHist = null;
    document.getElementById("map-breadcrumb").textContent = "Bolivia (Simulación 7 días)";
    if (window.renderFrameAnimacion) window.renderFrameAnimacion();
  };

  function actualizarKPIs() {
    if (!serieActual) return;
    const m = serieActual.metadata;
    const k = serieActual.kpis;
    document.getElementById("kpi-muni").textContent = `${m.municipio} (${m.departamento})`;
    document.getElementById("kpi-tmax").textContent = `${convertirTemp(k.t_max_actual)} ${sufijoTemp()}`;
    document.getElementById("kpi-tmin").textContent = `${convertirTemp(k.t_min_actual)} ${sufijoTemp()}`;
    document.getElementById("kpi-modelo").textContent = m.mejor_modelo || "—";
    document.getElementById("kpi-alerta").textContent = k.alerta_actual || "—";

    const tbody = document.querySelector("#metrics-table tbody");
    tbody.innerHTML = "";
    (serieActual.metricas_modelos || []).forEach((row) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td>${row.modelo}</td><td>${row.rmse}</td><td>${row.mae}</td><td>${row.mape ?? "—"}</td>`;
      tbody.appendChild(tr);
    });
  }

  window.redibujarGrafico = (tab) => {
    tabActual = tab;
    if (tab === "meteograma") {
      if (window.renderMeteogramaSemanal) window.renderMeteogramaSemanal();
      return;
    }
    if (!serieActual || !window.Plotly) return;
    const layoutBase = {
      paper_bgcolor: "rgba(0,0,0,0)",
      plot_bgcolor: "rgba(15,23,42,0.5)",
      font: { color: "#e2e8f0" },
      margin: { t: 35, r: 20, b: 40, l: 50 },
      xaxis: { gridcolor: "#334155" },
      yaxis: { title: `Temperatura (${sufijoTemp()})`, gridcolor: "#334155" },
    };

    if (tab === "pronostico") {
      const rec = serieActual.serie_diaria_reciente;
      const fc = serieActual.pronostico_14_dias;
      const traces = [
        {
          x: rec.fechas.slice(-60),
          y: rec.t_max_c.slice(-60).map(convertirTemp),
          name: "Observado (60d)",
          type: "scatter",
          line: { color: "#38bdf8" },
        },
        {
          x: fc.map((d) => d.fecha),
          y: fc.map((d) => convertirTemp(d.sup_95)),
          name: "IC 95% Sup",
          type: "scatter",
          line: { width: 0 },
          showlegend: false,
        },
        {
          x: fc.map((d) => d.fecha),
          y: fc.map((d) => convertirTemp(d.inf_95)),
          name: "IC 95%",
          type: "scatter",
          fill: "tonexty",
          fillcolor: "rgba(56,189,248,0.18)",
          line: { width: 0 },
        },
        {
          x: fc.map((d) => d.fecha),
          y: fc.map((d) => convertirTemp(d.estimada)),
          name: "Pronóstico 14d",
          type: "scatter",
          line: { color: "#f97316", width: 2.5 },
        },
      ];
      Plotly.newPlot("plotly-chart", traces, { ...layoutBase, title: "Pronóstico T. Máxima (14 días)" }, { responsive: true });
    } else if (tab === "historico") {
      const sm = serieActual.serie_mensual;
      const tukey = serieActual.umbrales_tukey;
      const traces = [
        {
          x: sm.fechas,
          y: sm.t_max_c.map(convertirTemp),
          name: "T. Máx Mensual",
          type: "scatter",
          line: { color: "#38bdf8" },
        },
        {
          x: [sm.fechas[0], sm.fechas[sm.fechas.length - 1]],
          y: [convertirTemp(tukey.umbral_leve), convertirTemp(tukey.umbral_leve)],
          name: "Umbral Leve (Tukey)",
          type: "scatter",
          line: { color: "#eab308", dash: "dash" },
        },
      ];
      Plotly.newPlot("plotly-chart", traces, { ...layoutBase, title: "Serie Mensual Histórica y Umbral Tukey" }, { responsive: true });
    } else if (tab === "stl" && serieActual.stl) {
      const stl = serieActual.stl;
      const traces = [
        { x: stl.fechas, y: stl.observado.map(convertirTemp), name: "Observado", type: "scatter" },
        { x: stl.fechas, y: stl.tendencia.map(convertirTemp), name: "Tendencia", type: "scatter", line: { color: "#f97316", width: 2.5 } },
        { x: stl.fechas, y: stl.estacional, name: "Estacionalidad", type: "scatter", line: { color: "#22c55e" } },
      ];
      Plotly.newPlot("plotly-chart", traces, { ...layoutBase, title: "Descomposición STL" }, { responsive: true });
    } else if (tab === "modelos") {
      const met = serieActual.metricas_modelos || [];
      const traces = [
        { x: met.map((m) => m.modelo), y: met.map((m) => m.rmse), name: "RMSE", type: "bar" },
        { x: met.map((m) => m.modelo), y: met.map((m) => m.mae), name: "MAE", type: "bar" },
      ];
      Plotly.newPlot("plotly-chart", traces, { ...layoutBase, barmode: "group", title: "Comparación de Error (Test)", yaxis: { title: "Error (°C)", gridcolor: "#334155" } }, { responsive: true });
    }
  };

  window.actualizarUnidad = (u) => {
    unidadActual = u;
    actualizarKPIs();
    window.redibujarGrafico(tabActual);
  };

  window.toggleMallaEnVivo = async (activo) => {
    gridActivo = activo;
    if (!activo && capaGrid) {
      map.removeLayer(capaGrid);
      capaGrid = null;
      return;
    }
    if (activo) await cargarMallaEnVivo();
  };

  async function cargarMallaEnVivo() {
    if (gridAbort) gridAbort.abort();
    gridAbort = new AbortController();
    const b = map.getBounds();
    const url = `/api/weather/grid?s=${b.getSouth().toFixed(3)}&w=${b.getWest().toFixed(3)}&n=${b.getNorth().toFixed(3)}&e=${b.getEast().toFixed(3)}`;
    try {
      const resp = await fetch(url, { signal: gridAbort.signal });
      if (!resp.ok) return;
      const col = await resp.json();
      if (capaGrid) map.removeLayer(capaGrid);
      const markers = [];
      for (let i = 0; i < col.lat.length; i++) {
        const m = L.circleMarker([col.lat[i], col.lon[i]], {
          radius: 5,
          color: "#38bdf8",
          fillColor: "#0284c7",
          fillOpacity: 0.7,
        }).bindTooltip(`En vivo: ${convertirTemp(col.t[i])} ${sufijoTemp()} | Viento: ${col.w[i]} km/h`);
        markers.push(m);
      }
      capaGrid = L.layerGroup(markers).addTo(map);
    } catch (_) {}
  }

  document.addEventListener("DOMContentLoaded", inicializarMapa);
})();
