"""
Extrae estadísticas reales de los 343 municipios procesados en `proyecto/data/procesado/`
y genera 3 figuras de alta resolución (300 DPI) para el informe técnico UMSA.
"""

import json
from collections import Counter
from pathlib import Path

import matplotlib.pyplot as plt


ROOT = Path(__file__).resolve().parents[1]
PROCESADO_DIR = ROOT / "data" / "procesado"
FIG_DIR = Path(__file__).resolve().parent / "figuras_nacional"
FIG_DIR.mkdir(parents=True, exist_ok=True)

CAPITALES = [
    ("la_paz", "nuestra_senora_de_la_paz", "La Paz"),
    ("oruro", "oruro", "Oruro"),
    ("potosi", "potosi", "Potosí"),
    ("cochabamba", "cochabamba", "Cochabamba"),
    ("chuquisaca", "sucre", "Sucre"),
    ("tarija", "tarija", "Tarija"),
    ("santa_cruz", "santa_cruz_de_la_sierra", "Santa Cruz"),
    ("beni", "trinidad", "Trinidad"),
    ("pando", "cobija", "Cobija"),
]


def main():
    resumen = json.loads((PROCESADO_DIR / "bolivia_resumen.json").read_text(encoding="utf-8"))
    deptos = resumen["departamentos"]

    print("=== RESUMEN DEPARTAMENTAL (9 DEPARTAMENTOS, 343 MUNICIPIOS) ===")
    for d in deptos:
        print(
            f"{d['departamento']:<20} | munis={d['municipios_procesados']:>3} "
            f"| tmax_prom={d['t_max_promedio_actual']:>5.2f} "
            f"| tmin_prom={d['t_min_promedio_actual']:>5.2f} "
            f"| tmax_pico={d['t_max_pico']:>5.2f} "
            f"| alerta={d['alerta_predominante']}"
        )

    # Recolectar estadísticas de los 343 municipios
    modelos_343 = Counter()
    alertas_343 = Counter()
    for d in deptos:
        d_res = json.loads((PROCESADO_DIR / d["depto_slug"] / "resumen_departamento.json").read_text(encoding="utf-8"))
        for m in d_res["municipios"]:
            modelos_343[m.get("mejor_modelo", "ETS")] += 1
            alertas_343[m.get("alerta_actual", "NORMAL")] += 1

    print("\n=== DISTRIBUCIÓN EN LOS 343 MUNICIPIOS ===")
    print("Modelos ganadores:", dict(modelos_343))
    print("Alertas:", dict(alertas_343))

    # Métricas de las 9 capitales
    print("\n=== MÉTRICAS DE MODELOS EN LAS 9 CAPITALES ===")
    cap_metricas = {}
    for d_slug, m_slug, label in CAPITALES:
        p_json = PROCESADO_DIR / d_slug / f"{m_slug}.json"
        if not p_json.exists():
            continue
        data = json.loads(p_json.read_text(encoding="utf-8"))
        cap_metricas[label] = data.get("metricas_modelos", [])
        k = data["kpis"]
        meta = data["metadata"]
        fila = {x["modelo"]: x["rmse"] for x in cap_metricas[label]}
        print(
            f"{label:<12} | días={meta['total_registros_diarios']:>4} "
            f"| Tmax={k['t_max_actual']:>4.1f} Tmin={k['t_min_actual']:>4.1f} "
            f"| Ganador={meta['mejor_modelo']:<16} | RMSE={fila}"
        )

    plt.rcParams.update({"font.size": 9, "axes.edgecolor": "#475569"})

    # Figura 1: Perfil térmico por departamento
    deptos_ord = sorted(deptos, key=lambda x: x["t_max_promedio_actual"])
    nombres = [d["departamento"].replace(" (Sucre)", "") for d in deptos_ord]
    tmax_p = [d["t_max_promedio_actual"] for d in deptos_ord]
    tmin_p = [d["t_min_promedio_actual"] for d in deptos_ord]
    tpico = [d["t_max_pico"] for d in deptos_ord]

    fig, ax = plt.subplots(figsize=(8.2, 4.4), dpi=300)
    y_pos = range(len(nombres))
    ax.barh([y + 0.2 for y in y_pos], tmax_p, height=0.35, color="#f97316", label="T. Máx. Promedio (°C)")
    ax.barh([y - 0.2 for y in y_pos], tmin_p, height=0.35, color="#38bdf8", label="T. Mín. Promedio (°C)")
    ax.scatter(tpico, y_pos, color="#dc2626", zorder=5, label="Pico Máximo Municipal (°C)")
    ax.set_yticks(list(y_pos))
    ax.set_yticklabels(nombres)
    ax.set_xlabel("Temperatura (°C)")
    ax.set_title("Perfil Térmico Departamental en Bolivia (343 Municipios Procesados)")
    ax.grid(axis="x", linestyle="--", alpha=0.4)
    ax.legend(loc="lower right", frameon=True)
    plt.tight_layout()
    plt.savefig(FIG_DIR / "01_perfil_termico_departamentos.png", dpi=300)
    plt.close()

    # Figura 2: Comparación de RMSE por modelo en las 9 capitales
    labels_cap = [c[2] for c in CAPITALES if c[2] in cap_metricas]
    modelos_nom = ["Regresión Lineal", "Holt-Winters", "ETS", "SARIMA"]
    colores_m = ["#64748b", "#22c55e", "#0284c7", "#f97316"]

    fig, ax = plt.subplots(figsize=(8.5, 4.3), dpi=300)
    x = list(range(len(labels_cap)))
    width = 0.19
    for idx_m, m_nom in enumerate(modelos_nom):
        vals = []
        for c_nom in labels_cap:
            match = [r["rmse"] for r in cap_metricas[c_nom] if r["modelo"] == m_nom]
            vals.append(match[0] if match else 0.0)
        offset = (idx_m - 1.5) * width
        ax.bar([xi + offset for xi in x], vals, width=width, color=colores_m[idx_m], label=m_nom)

    ax.set_xticks(x)
    ax.set_xticklabels(labels_cap, rotation=20, ha="right")
    ax.set_ylabel("RMSE (°C)")
    ax.set_title("Comparación de Error (RMSE) entre Modelos en las 9 Capitales Departamentales")
    ax.grid(axis="y", linestyle="--", alpha=0.4)
    ax.legend(ncol=4, loc="upper right", frameon=True, fontsize=8)
    plt.tight_layout()
    plt.savefig(FIG_DIR / "02_comparacion_modelos_rmse.png", dpi=300)
    plt.close()

    # Figura 3: Distribución de modelos ganadores y alertas en 343 municipios
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(8.4, 3.6), dpi=300)
    m_keys = list(modelos_343.keys())
    m_vals = [modelos_343[k] for k in m_keys]
    ax1.bar(m_keys, m_vals, color=["#0284c7", "#f97316", "#22c55e", "#64748b"][: len(m_keys)])
    ax1.set_title("Modelo Seleccionado (343 Municipios)")
    ax1.set_ylabel("Cantidad de Municipios")
    ax1.tick_params(axis="x", rotation=15)
    ax1.grid(axis="y", linestyle="--", alpha=0.4)

    a_keys = list(alertas_343.keys())
    a_vals = [alertas_343[k] for k in a_keys]
    color_al = {"NORMAL": "#22c55e", "AMARILLA": "#eab308", "NARANJA": "#f97316", "ROJA": "#ef4444"}
    ax2.bar(a_keys, a_vals, color=[color_al.get(k, "#64748b") for k in a_keys])
    ax2.set_title("Alertas Térmicas Tukey (343 Municipios)")
    ax2.set_ylabel("Cantidad de Municipios")
    ax2.grid(axis="y", linestyle="--", alpha=0.4)

    plt.tight_layout()
    plt.savefig(FIG_DIR / "03_distribucion_modelos_343.png", dpi=300)
    plt.close()
    print(f"\n[OK] 3 figuras guardadas en {FIG_DIR}")


if __name__ == "__main__":
    main()
