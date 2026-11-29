// Motor de Animación Climática Semanal (7 días / 56 pasos de 3h) sobre 343 municipios:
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
  let activeLayer = "poligonos";
  let selectedMuni = { depto: "la_paz", muni: "nuestra_senora_de_la_paz" };
  let overlayCanvas = null;
  let overlayLayer = null;
  let windAnimId = null;
  let particles = [];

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

  function ensureCanvasOverlay(map) {
    if (overlayCanvas) return overlayCanvas;
    overlayCanvas = document.createElement("canvas");
    overlayCanvas.width = 480;
    overlayCanvas.height = 520;
    overlayCanvas.style.pointerEvents = "none";

    const CustomCanvas = L.Layer.extend({
      onAdd: function (m) {
        this._map = m;
        m.getPanes().overlayPane.appendChild(overlayCanvas);
        m.on("moveend zoomend", this._reset, this);
        this._reset();
      },
      onRemove: function (m) {
        if (overlayCanvas.parentNode) overlayCanvas.parentNode.removeChild(overlayCanvas);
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
      },
    });
    overlayLayer = new CustomCanvas();
    overlayLayer.addTo(map);
    return overlayCanvas;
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

  function renderHeatmap(ctx, w, h) {
    const pts = malla.municipios;
    const minLat = BOLIVIA_BOUNDS[0][0], maxLat = BOLIVIA_BOUNDS[1][0];
    const minLon = BOLIVIA_BOUNDS[0][1], maxLon = BOLIVIA_BOUNDS[1][1];
    const step = 8;
    ctx.clearRect(0, 0, w, h);
    for (let py = 0; py < h; py += step) {
      const lat = maxLat - (py / h) * (maxLat - minLat);
      for (let px = 0; px < w; px += step) {
        const lon = minLon + (px / w) * (maxLon - minLon);
        const val = idwValue(lat, lon, pts, "temp");
        if (val == null) continue;
        ctx.fillStyle = tempToColor(val);
        ctx.globalAlpha = 0.48;
        ctx.fillRect(px, py, step, step);
      }
    }
    ctx.globalAlpha = 1.0;
  }

  function renderIsolines(ctx, w, h) {
    const pts = malla.municipios;
    const minLat = BOLIVIA_BOUNDS[0][0], maxLat = BOLIVIA_BOUNDS[1][0];
    const minLon = BOLIVIA_BOUNDS[0][1], maxLon = BOLIVIA_BOUNDS[1][1];
    const nx = 32, ny = 32;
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

    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 1.4;
    const levels = [4, 8, 12, 16, 20, 24, 28, 32];
    const cw = w / nx, ch = h / ny;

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
          if ((mask & 8) !== (mask & 4)) ptsEdge.push([x + cw * 0.5, y]);
          if ((mask & 4) !== (mask & 2)) ptsEdge.push([x + cw, y + ch * 0.5]);
          if ((mask & 2) !== (mask & 1)) ptsEdge.push([x + cw * 0.5, y + ch]);
          if ((mask & 1) !== (mask & 8)) ptsEdge.push([x, y + ch * 0.5]);
          if (ptsEdge.length >= 2) {
            ctx.moveTo(ptsEdge[0][0], ptsEdge[0][1]);
            ctx.lineTo(ptsEdge[1][0], ptsEdge[1][1]);
          }
        }
      }
      ctx.stroke();
    });
  }

  function startStreamlines(ctx, w, h) {
    stopStreamlines();
    if (!particles.length) {
      for (let i = 0; i < 280; i++) {
        particles.push({
          x: Math.random() * w,
          y: Math.random() * h,
          age: Math.floor(Math.random() * 60),
        });
      }
    }
    const minLat = BOLIVIA_BOUNDS[0][0], maxLat = BOLIVIA_BOUNDS[1][0];
    const minLon = BOLIVIA_BOUNDS[0][1], maxLon = BOLIVIA_BOUNDS[1][1];
    const pts = malla.municipios;

    function tick() {
      if (activeLayer !== "streamlines") return;
      ctx.fillStyle = "rgba(15, 23, 42, 0.16)";
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = "source-over";
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 1.3;

      ctx.beginPath();
      for (const p of particles) {
        const lat = maxLat - (p.y / h) * (maxLat - minLat);
        const lon = minLon + (p.x / w) * (maxLon - minLon);
        const u = idwValue(lat, lon, pts, "u") ?? 0;
        const v = idwValue(lat, lon, pts, "v") ?? 0;
        const nx = p.x + u * 0.14;
        const ny = p.y - v * 0.14;
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(nx, ny);
        p.x = nx;
        p.y = ny;
        p.age += 1;
        if (p.age > 65 || p.x < 0 || p.x > w || p.y < 0 || p.y > h) {
          p.x = Math.random() * w;
          p.y = Math.random() * h;
          p.age = 0;
        }
      }
      ctx.stroke();
      windAnimId = requestAnimationFrame(tick);
    }
    tick();
  }

  function stopStreamlines() {
    if (windAnimId) {
      cancelAnimationFrame(windAnimId);
      windAnimId = null;
    }
  }

  function renderFrame() {
    if (!malla) return;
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
        const tVal = m.temp[frameIdx];
        const precVal = m.prec[frameIdx];
        if (activeLayer === "poligonos") {
          layer.setStyle({
            fillColor: tempToColor(tVal),
            fillOpacity: 0.62,
          });
        } else if (activeLayer === "lluvia") {
          layer.setStyle({
            fillColor: rainToColor(precVal, m.nubes[frameIdx]),
            fillOpacity: 0.65,
          });
        } else {
          layer.setStyle({ fillOpacity: 0.1 });
        }
      });
    }

    if (map) {
      const canvas = ensureCanvasOverlay(map);
      const ctx = canvas.getContext("2d");
      if (activeLayer === "heatmap") {
        stopStreamlines();
        renderHeatmap(ctx, canvas.width, canvas.height);
      } else if (activeLayer === "isolines") {
        stopStreamlines();
        renderIsolines(ctx, canvas.width, canvas.height);
      } else if (activeLayer === "streamlines") {
        startStreamlines(ctx, canvas.width, canvas.height);
      } else {
        stopStreamlines();
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }

    sincronizarCursorMeteograma(ts);
  }

  function sincronizarCursorMeteograma(ts) {
    const chartEl = document.getElementById("plotly-chart");
    if (!chartEl || !chartEl.data || window.getTabActual && window.getTabActual() !== "meteograma") return;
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

  window.seleccionarMunicipioAnimacion = (deptoSlug, muniSlug) => {
    selectedMuni = { depto: deptoSlug, muni: muniSlug };
    if (window.getTabActual && window.getTabActual() === "meteograma") {
      window.renderMeteogramaSemanal();
    }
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
    setTimeout(initAnimacion, 600);
  });
})();
