// Motor de Animación Climática Semanal (7 días / 56 pasos de 3h) sobre 343 municipios:
// 0. Vista Realista Combinada (Satélite + Nubes IDW + Halos Lluvia/Calor + Viento + Íconos)
// 1. Polígonos 343 Municipios animados
// 2. Heatmap Térmico temporal (Interpolación IDW sobre Canvas)
// 3. Streamlines de viento (Advección de partículas Euler sobre campo u, v)
// 4. Isolíneas dinámicas (Marching Squares para Isotermas / Isobaras)
// 5. Meteograma Semanal sincronizado con Plotly.relayout

(() => {
  let malla = null;
  let frameIdx = 0;
  let playing = false;
  let playTimer = null;
  let activeLayer = "realista";
  let selectedMuni = { depto: "la_paz", muni: "nuestra_senora_de_la_paz" };
  let overlayCanvas = null;
  let windCanvas = null;
  let overlayLayer = null;
  let windAnimId = null;
  let particles = [];
  let windGrid = null;
  let windGridFrame = -1;
  let iconMarkers = [];

  const CAPITALES = new Set([
    "la_paz/nuestra_senora_de_la_paz",
    "cochabamba/cochabamba",
    "santa_cruz/santa_cruz_de_la_sierra",
    "pando/cobija",
    "beni/trinidad",
    "tarija/tarija",
    "oruro/oruro",
    "potosi/potosi",
    "chuquisaca/sucre",
  ]);

  const BOLIVIA_BOUNDS = [
    [-23.2, -70.0],
    [-9.4, -57.2],
  ];

  function tempToColor(t) {
    if (t == null) return "#64748b";
    if (t <= 5) return "#3b82f6";
    if (t <= 12) return "#06b6d4";
    if (t <= 18) return "#22c55e";
    if (t <= 24) return "#eab308";
    if (t <= 30) return "#f97316";
    return "#ef4444";
  }

  function rainToColor(p, nub) {
    if (p > 2) return "#2563eb";
    if (p > 0.2) return "#38bdf8";
    if (nub > 70) return "#94a3b8";
    return "#1e293b";
  }

  function iconoClima(t, p, nub) {
    if (p != null && p >= 1.0) return "🌧️";
    if (t != null && t <= 2.0) return "❄️";
    if (t != null && t >= 30.0) return "🔥";
    if (nub != null && nub >= 65) return "⛅";
    return "☀️";
  }

  function ensureCanvases(map) {
    if (overlayCanvas && windCanvas) return { overlayCanvas, windCanvas };
    overlayCanvas = document.createElement("canvas");
    overlayCanvas.width = 480;
    overlayCanvas.height = 520;
    overlayCanvas.style.pointerEvents = "none";

    windCanvas = document.createElement("canvas");
    windCanvas.width = 480;
    windCanvas.height = 520;
    windCanvas.style.pointerEvents = "none";

    const CustomCanvas = L.Layer.extend({
      onAdd: function (m) {
        this._map = m;
        m.getPanes().overlayPane.appendChild(overlayCanvas);
        m.getPanes().overlayPane.appendChild(windCanvas);
        m.on("moveend zoomend", this._reset, this);
        this._reset();
      },
      onRemove: function (m) {
        if (overlayCanvas.parentNode) overlayCanvas.parentNode.removeChild(overlayCanvas);
        if (windCanvas.parentNode) windCanvas.parentNode.removeChild(windCanvas);
        m.off("moveend zoomend", this._reset, this);
      },
      _reset: function () {
        const nw = this._map.latLngToLayerPoint(BOLIVIA_BOUNDS[1]);
        const se = this._map.latLngToLayerPoint(BOLIVIA_BOUNDS[0]);
        const topLeft = L.point(Math.min(nw.x, se.x), Math.min(nw.y, se.y));
        const size = L.point(Math.abs(se.x - nw.x), Math.abs(se.y - nw.y));
        L.DomUtil.setPosition(overlayCanvas, topLeft);
        overlayCanvas.style.width = `${size.x}px`;
        overlayCanvas.style.height = `${size.y}px`;

        L.DomUtil.setPosition(windCanvas, topLeft);
        windCanvas.style.width = `${size.x}px`;
        windCanvas.style.height = `${size.y}px`;
        const targetW = Math.max(320, Math.min(1400, Math.round(size.x)));
        const targetH = Math.max(320, Math.min(1400, Math.round(size.y)));
        if (windCanvas.width !== targetW || windCanvas.height !== targetH) {
          windCanvas.width = targetW;
          windCanvas.height = targetH;
          particles = [];
        }
      },
    });
    overlayLayer = new CustomCanvas();
    overlayLayer.addTo(map);
    return { overlayCanvas, windCanvas };
  }

  function idwValue(lat, lon, points, key) {
    let num = 0;
    let den = 0;
    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      const val = pt[key][frameIdx];
      if (val == null) continue;
      const d2 = (lat - pt.lat) ** 2 + (lon - pt.lon) ** 2;
      if (d2 < 1e-6) return val;
      const w = 1 / d2;
      num += w * val;
      den += w;
    }
    return den > 0 ? num / den : null;
  }

  function renderAtmosferaRealista(ctx, w, h) {
    const pts = malla.municipios;
    const minLat = BOLIVIA_BOUNDS[0][0], maxLat = BOLIVIA_BOUNDS[1][0];
    const minLon = BOLIVIA_BOUNDS[0][1], maxLon = BOLIVIA_BOUNDS[1][1];

    overlayCanvas.style.filter = "blur(16px)";
    ctx.clearRect(0, 0, w, h);

    for (let i = 0; i < pts.length; i++) {
      const m = pts[i];
      const x = ((m.lon - minLon) / (maxLon - minLon)) * w;
      const y = ((maxLat - m.lat) / (maxLat - minLat)) * h;
      const nub = m.nubes[frameIdx];
      const prec = m.prec[frameIdx];
      const temp = m.temp[frameIdx];

      if (nub != null && nub > 30) {
        const rNub = 24 + (nub / 100) * 26;
        const alphaN = ((nub - 30) / 70) * 0.28;
        const grad = ctx.createRadialGradient(x, y, 2, x, y, rNub);
        grad.addColorStop(0, `rgba(255, 255, 255, ${alphaN.toFixed(2)})`);
        grad.addColorStop(1, "rgba(255, 255, 255, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x, y, rNub, 0, Math.PI * 2);
        ctx.fill();
      }

      if (prec != null && prec > 0.25) {
        const rPrec = prec > 2.0 ? 34 : 24;
        const color = prec > 2.0 ? "239, 68, 68" : "56, 189, 248";
        const grad = ctx.createRadialGradient(x, y, 2, x, y, rPrec);
        grad.addColorStop(0, `rgba(${color}, 0.42)`);
        grad.addColorStop(1, `rgba(${color}, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x, y, rPrec, 0, Math.PI * 2);
        ctx.fill();
      } else if (temp != null && temp <= 2.0) {
        const grad = ctx.createRadialGradient(x, y, 2, x, y, 26);
        grad.addColorStop(0, "rgba(59, 130, 246, 0.35)");
        grad.addColorStop(1, "rgba(59, 130, 246, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x, y, 26, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function renderHeatmap(ctx, w, h) {
    const pts = malla.municipios;
    const minLat = BOLIVIA_BOUNDS[0][0], maxLat = BOLIVIA_BOUNDS[1][0];
    const minLon = BOLIVIA_BOUNDS[0][1], maxLon = BOLIVIA_BOUNDS[1][1];
    overlayCanvas.style.filter = "blur(14px)";
    ctx.clearRect(0, 0, w, h);
    for (let i = 0; i < pts.length; i++) {
      const m = pts[i];
      const val = m.temp[frameIdx];
      if (val == null) continue;
      const x = ((m.lon - minLon) / (maxLon - minLon)) * w;
      const y = ((maxLat - m.lat) / (maxLat - minLat)) * h;
      ctx.fillStyle = tempToColor(val);
      ctx.globalAlpha = 0.28;
      ctx.beginPath();
      ctx.arc(x, y, 26, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1.0;
  }

  function renderIsolines(ctx, w, h) {
    const pts = malla.municipios;
    const minLat = BOLIVIA_BOUNDS[0][0], maxLat = BOLIVIA_BOUNDS[1][0];
    const minLon = BOLIVIA_BOUNDS[0][1], maxLon = BOLIVIA_BOUNDS[1][1];
    const nx = 44, ny = 44;
    const grid = [];
    for (let j = 0; j <= ny; j++) {
      const row = [];
      const lat = maxLat - (j / ny) * (maxLat - minLat);
      for (let i = 0; i <= nx; i++) {
        const lon = minLon + (i / nx) * (maxLon - minLon);
        row.push(idwValue(lat, lon, pts, "temp") ?? 15);
      }
      grid.push(row);
    }

    overlayCanvas.style.filter = "none";
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 1.6;
    const levels = [4, 8, 12, 16, 20, 24, 28, 32];
    const cw = w / nx, ch = h / ny;

    const interp = (a, b, lvl) => {
      const denom = b - a;
      if (Math.abs(denom) < 1e-5) return 0.5;
      return Math.max(0, Math.min(1, (lvl - a) / denom));
    };

    levels.forEach((lvl) => {
      ctx.strokeStyle = tempToColor(lvl);
      ctx.beginPath();
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const v0 = grid[j][i], v1 = grid[j][i + 1], v2 = grid[j + 1][i + 1], v3 = grid[j + 1][i];
          const mask = (v0 >= lvl ? 8 : 0) | (v1 >= lvl ? 4 : 0) | (v2 >= lvl ? 2 : 0) | (v3 >= lvl ? 1 : 0);
          if (mask === 0 || mask === 15) continue;
          const x = i * cw, y = j * ch;
          const ptsEdge = [];
          if ((mask & 8) !== (mask & 4)) ptsEdge.push([x + cw * interp(v0, v1, lvl), y]);
          if ((mask & 4) !== (mask & 2)) ptsEdge.push([x + cw, y + ch * interp(v1, v2, lvl)]);
          if ((mask & 2) !== (mask & 1)) ptsEdge.push([x + cw * interp(v3, v2, lvl), y + ch]);
          if ((mask & 1) !== (mask & 8)) ptsEdge.push([x, y + ch * interp(v0, v3, lvl)]);
          if (ptsEdge.length >= 2) {
            ctx.moveTo(ptsEdge[0][0], ptsEdge[0][1]);
            ctx.lineTo(ptsEdge[1][0], ptsEdge[1][1]);
          }
        }
      }
      ctx.stroke();
    });
  }

  function buildWindGrid() {
    if (!malla || windGridFrame === frameIdx && windGrid) return windGrid;
    const nx = 40, ny = 40;
    const minLat = BOLIVIA_BOUNDS[0][0], maxLat = BOLIVIA_BOUNDS[1][0];
    const minLon = BOLIVIA_BOUNDS[0][1], maxLon = BOLIVIA_BOUNDS[1][1];
    const pts = malla.municipios;
    const uGrid = new Float32Array((nx + 1) * (ny + 1));
    const vGrid = new Float32Array((nx + 1) * (ny + 1));
    for (let j = 0; j <= ny; j++) {
      const lat = maxLat - (j / ny) * (maxLat - minLat);
      for (let i = 0; i <= nx; i++) {
        const lon = minLon + (i / nx) * (maxLon - minLon);
        const idx = j * (nx + 1) + i;
        uGrid[idx] = idwValue(lat, lon, pts, "u") ?? 0;
        vGrid[idx] = idwValue(lat, lon, pts, "v") ?? 0;
      }
    }
    windGrid = { nx, ny, uGrid, vGrid };
    windGridFrame = frameIdx;
    return windGrid;
  }

  function sampleWindGrid(px, py, w, h) {
    if (!windGrid) return [0, 0];
    const { nx, ny, uGrid, vGrid } = windGrid;
    const gx = Math.max(0, Math.min(nx - 0.001, (px / w) * nx));
    const gy = Math.max(0, Math.min(ny - 0.001, (py / h) * ny));
    const i = Math.floor(gx), j = Math.floor(gy);
    const fx = gx - i, fy = gy - j;
    const stride = nx + 1;
    const idx00 = j * stride + i;
    const idx10 = idx00 + 1;
    const idx01 = idx00 + stride;
    const idx11 = idx01 + 1;
    const u = (1 - fx) * (1 - fy) * uGrid[idx00] + fx * (1 - fy) * uGrid[idx10]
            + (1 - fx) * fy * uGrid[idx01] + fx * fy * uGrid[idx11];
    const v = (1 - fx) * (1 - fy) * vGrid[idx00] + fx * (1 - fy) * vGrid[idx10]
            + (1 - fx) * fy * vGrid[idx01] + fx * fy * vGrid[idx11];
    return [u, v];
  }

  function startStreamlines(ctx, w, h, colorStroke = "#38bdf8") {
    stopStreamlines(ctx, w, h);
    buildWindGrid();
    const numParticles = 550;

    function tick() {
      if (activeLayer !== "streamlines" && activeLayer !== "realista") return;
      const cw = windCanvas.width;
      const ch = windCanvas.height;
      if (particles.length !== numParticles) {
        particles = [];
        for (let i = 0; i < numParticles; i++) {
          particles.push({
            x: Math.random() * cw,
            y: Math.random() * ch,
            age: Math.floor(Math.random() * 75),
          });
        }
      }

      ctx.fillStyle = "rgba(0, 0, 0, 0.90)";
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillRect(0, 0, cw, ch);
      ctx.globalCompositeOperation = "source-over";
      ctx.strokeStyle = colorStroke;
      ctx.lineWidth = 1.8;
      ctx.lineCap = "round";

      ctx.beginPath();
      for (const p of particles) {
        const [u, v] = sampleWindGrid(p.x, p.y, cw, ch);
        const nx = p.x + u * 0.55;
        const ny = p.y - v * 0.55;
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(nx, ny);
        p.x = nx;
        p.y = ny;
        p.age += 1;
        if (p.age > 80 || p.x < 0 || p.x > cw || p.y < 0 || p.y > ch) {
          p.x = Math.random() * cw;
          p.y = Math.random() * ch;
          p.age = 0;
        }
      }
      ctx.stroke();
      windAnimId = requestAnimationFrame(tick);
    }
    tick();
  }

  function stopStreamlines(ctx, w, h) {
    if (windAnimId) {
      cancelAnimationFrame(windAnimId);
      windAnimId = null;
    }
    if (ctx) ctx.clearRect(0, 0, w, h);
  }

  function actualizarIconosCapitales(map) {
    iconMarkers.forEach((mk) => map.removeLayer(mk));
    iconMarkers = [];
    if (activeLayer !== "realista" || !malla) return;

    malla.municipios.forEach((m) => {
      if (!CAPITALES.has(`${m.depto_slug}/${m.muni_slug}`)) return;
      const t = m.temp[frameIdx];
      const p = m.prec[frameIdx];
      const nub = m.nubes[frameIdx];
      const ico = iconoClima(t, p, nub);
      const html = `<div class="wx-icon-badge"><span>${ico}</span><span>${t != null ? t + "°C" : ""}</span></div>`;
      const marker = L.marker([m.lat, m.lon], {
        interactive: false,
        icon: L.divIcon({
          className: "",
          html,
          iconSize: [72, 24],
          iconAnchor: [36, 12],
        }),
      }).addTo(map);
      iconMarkers.push(marker);
    });
  }

  function renderFrame() {
    if (!malla) return;
    if (window.esModoFechaHistorica && window.esModoFechaHistorica()) return;
    const ts = malla.timestamps[frameIdx] || "";
    document.getElementById("anim-time").textContent = ts.replace("T", " ");
    document.getElementById("anim-slider").value = frameIdx;

    const map = window.getMapaLeaflet && window.getMapaLeaflet();
    const capaMunis = window.getCapaMunicipios && window.getCapaMunicipios();
    const lookup = {};
    malla.municipios.forEach((m) => {
      lookup[`${m.depto_slug}/${m.muni_slug}`] = m;
    });

    if (capaMunis) {
      capaMunis.eachLayer((layer) => {
        const p = layer.feature.properties;
        const m = lookup[`${p.depto_slug}/${p.muni_slug}`];
        if (!m) return;

        const tFrame = m.temp[frameIdx];
        const precFrame = m.prec[frameIdx];
        const nubFrame = m.nubes[frameIdx];
        const windFrame = Number(Math.hypot(m.u[frameIdx] || 0, m.v[frameIdx] || 0).toFixed(1));
        const ico = iconoClima(tFrame, precFrame, nubFrame);

        if (!playing) {
          layer.setTooltipContent(
            `<strong>${p.municipio}</strong> (${p.departamento})<br/>${ico} ${ts.replace("T", " ")}: <b>${tFrame ?? "—"} °C</b> | Lluvia: ${precFrame ?? 0} mm`
          );
        }
        if (layer.isPopupOpen && layer.isPopupOpen()) {
          layer.setPopupContent(
            `<div style="min-width:220px;font-size:13px;line-height:1.45;">
              <strong style="font-size:14px;">${p.municipio}</strong> (${p.departamento})<br/>
              <span>Código INE: <code>${p.cod_ine || "—"}</code></span><br/>
              <hr style="margin:6px 0;border-color:#cbd5e1;"/>
              <span><b>Pronóstico (${ts.replace("T", " ")}):</b></span><br/>
              <span>${ico} Temp: <b>${tFrame ?? "—"} °C</b> | Lluvia: <b>${precFrame ?? 0} mm</b></span><br/>
              <span>Nubes: <b>${nubFrame ?? "—"}%</b> | Viento: <b>${windFrame} km/h</b></span><br/>
              <hr style="margin:6px 0;border-color:#cbd5e1;"/>
              <span>Histórico R: T.Máx <b>${p.t_max_actual ?? "—"} °C</b> · Modelo: <b>${p.mejor_modelo || "N/A"}</b></span><br/>
              <a href="#detalle-municipio" style="display:inline-block;margin-top:6px;color:#0284c7;font-weight:600;">Ver series de tiempo ↓</a>
            </div>`
          );
        }

        if (activeLayer === "realista") {
          layer.setStyle({
            color: "rgba(226, 232, 240, 0.45)",
            weight: 0.75,
            fillOpacity: 0.04,
          });
        } else if (activeLayer === "poligonos") {
          layer.setStyle({
            color: "#cbd5e1",
            weight: 1.0,
            fillColor: tempToColor(tFrame),
            fillOpacity: 0.62,
          });
        } else if (activeLayer === "lluvia") {
          layer.setStyle({
            color: "#cbd5e1",
            weight: 1.0,
            fillColor: rainToColor(precFrame, nubFrame),
            fillOpacity: 0.65,
          });
        } else {
          layer.setStyle({ fillOpacity: 0.08 });
        }
      });
    }

    const sel = lookup[`${selectedMuni.depto}/${selectedMuni.muni}`];
    if (sel && document.getElementById("kpi-tmax")) {
      const tSel = sel.temp[frameIdx];
      if (tSel != null) {
        document.getElementById("kpi-tmax").textContent = `${tSel} °C (${ts.slice(11, 16)})`;
      }
    }

    if (map) {
      const { overlayCanvas: cAtm, windCanvas: cWind } = ensureCanvases(map);
      const ctxAtm = cAtm.getContext("2d");
      const ctxWind = cWind.getContext("2d");

      if (activeLayer === "realista") {
        renderAtmosferaRealista(ctxAtm, cAtm.width, cAtm.height);
        buildWindGrid();
        if (!windAnimId) startStreamlines(ctxWind, cWind.width, cWind.height, "rgba(224, 242, 254, 0.85)");
      } else if (activeLayer === "heatmap") {
        stopStreamlines(ctxWind, cWind.width, cWind.height);
        renderHeatmap(ctxAtm, cAtm.width, cAtm.height);
      } else if (activeLayer === "isolines") {
        overlayCanvas.style.filter = "none";
        stopStreamlines(ctxWind, cWind.width, cWind.height);
        renderIsolines(ctxAtm, cAtm.width, cAtm.height);
      } else if (activeLayer === "streamlines") {
        ctxAtm.clearRect(0, 0, cAtm.width, cAtm.height);
        buildWindGrid();
        if (!windAnimId) startStreamlines(ctxWind, cWind.width, cWind.height, "#38bdf8");
      } else {
        stopStreamlines(ctxWind, cWind.width, cWind.height);
        ctxAtm.clearRect(0, 0, cAtm.width, cAtm.height);
      }
      actualizarIconosCapitales(map);
    }

    sincronizarCursorMeteograma(ts);
  }

  function sincronizarCursorMeteograma(ts) {
    const chartEl = document.getElementById("plotly-chart");
    if (!chartEl || !chartEl.data) return;
    Plotly.relayout(chartEl, {
      shapes: [
        {
          type: "line",
          x0: ts,
          x1: ts,
          y0: 0,
          y1: 1,
          yref: "paper",
          line: { color: "#f97316", width: 2, dash: "dot" },
        },
      ],
    });
  }

  window.renderMeteogramaSemanal = () => {
    if (!malla || !window.Plotly) return;
    const m = malla.municipios.find(
      (x) => x.depto_slug === selectedMuni.depto && x.muni_slug === selectedMuni.muni
    ) || malla.municipios[0];
    if (!m) return;

    const wind = m.u.map((uVal, i) => Number(Math.hypot(uVal, m.v[i]).toFixed(1)));
    const traces = [
      {
        x: malla.timestamps,
        y: m.temp,
        name: "Temp (°C)",
        type: "scatter",
        line: { color: "#f97316", width: 2.5 },
      },
      {
        x: malla.timestamps,
        y: m.prec,
        name: "Lluvia (mm)",
        type: "bar",
        yaxis: "y2",
        marker: { color: "rgba(56,189,248,0.55)" },
      },
      {
        x: malla.timestamps,
        y: wind,
        name: "Viento (km/h)",
        type: "scatter",
        line: { color: "#22c55e", dash: "dot" },
      },
    ];
    Plotly.newPlot(
      "plotly-chart",
      traces,
      {
        title: `Meteograma Semanal (7 días · 3h) — ${m.muni_slug.replaceAll("_", " ")}`,
        paper_bgcolor: "rgba(0,0,0,0)",
        plot_bgcolor: "rgba(15,23,42,0.5)",
        font: { color: "#e2e8f0" },
        margin: { t: 38, r: 45, b: 40, l: 45 },
        xaxis: { gridcolor: "#334155" },
        yaxis: { title: "°C / km/h", gridcolor: "#334155" },
        yaxis2: { title: "mm", overlaying: "y", side: "right", showgrid: false },
      },
      { responsive: true }
    );
    sincronizarCursorMeteograma(malla.timestamps[frameIdx]);
  };

  window.renderFrameAnimacion = renderFrame;

  window.seleccionarMunicipioAnimacion = (deptoSlug, muniSlug) => {
    selectedMuni = { depto: deptoSlug, muni: muniSlug };
    renderFrame();
    window.renderMeteogramaSemanal();
  };

  async function initAnimacion() {
    const resp = await fetch("/api/animacion/semanal");
    if (!resp.ok) {
      document.getElementById("anim-time").textContent = "Malla semanal pendiente";
      return;
    }
    malla = await resp.json();
    const slider = document.getElementById("anim-slider");
    slider.max = Math.max(0, (malla.timestamps || []).length - 1);
    slider.addEventListener("input", (e) => {
      frameIdx = Number(e.target.value);
      renderFrame();
    });

    document.getElementById("anim-layer").addEventListener("change", (e) => {
      activeLayer = e.target.value;
      renderFrame();
    });

    const btnPlay = document.getElementById("btn-anim-play");
    btnPlay.addEventListener("click", () => {
      playing = !playing;
      btnPlay.textContent = playing ? "⏸ Pausar" : "▶ Play Semanal";
      if (playing) {
        playTimer = setInterval(() => {
          frameIdx = (frameIdx + 1) % malla.timestamps.length;
          renderFrame();
        }, 1200);
      } else {
        clearInterval(playTimer);
      }
    });

    renderFrame();
    window.renderMeteogramaSemanal();
  }

  document.addEventListener("DOMContentLoaded", () => {
    setTimeout(initAnimacion, 700);
  });
})();
