"""
make_diagram.py
===============
Draws the "how we rank sites" diagram from the CRITERIA list in score_sites.py.
Because it reads the same list, the diagram can never disagree with the scoring.

RUN:  python make_diagram.py        ->  output/criteria_diagram.png
"""

from pathlib import Path

import matplotlib
matplotlib.use("Agg")  # draw to a file, not a window
import matplotlib.pyplot as plt
from matplotlib.patches import Circle, Rectangle

from score_sites import CRITERIA

OUT = Path(__file__).parent / "output" / "criteria_diagram.png"

# One color per group (checked for color-blind safety). The group name is also
# printed on every row, so color is never the only clue.
GROUP_COLORS = {
    "Operational feasibility": "#2a78d6",   # blue
    "Financial viability":     "#eb6834",   # orange
    "Competitive opportunity": "#6250d6",   # violet
    "Mission & need":          "#1baf7a",   # green
}
INK = "#14213d"        # main text
MUTED = "#5b6577"      # secondary text
FAINT = "#e6e9ef"      # light grid / track

W, H = 13.333, 7.5     # slide size in inches (16:9)
LEFT = 0.6
BAR_X = 8.75           # where the bars start
BAR_PER_POINT = 0.135  # inches of bar per weight point
MAXW = max(c["weight"] for c in CRITERIA)  # full track = the largest weight


def main():
    fig = plt.figure(figsize=(W, H), dpi=200)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, W)
    ax.set_ylim(0, H)
    ax.axis("off")
    fig.patch.set_facecolor("white")

    # ---- Title block --------------------------------------------------------
    ax.text(LEFT, 6.95, "How we rank sites: 6 criteria, ranked by importance", fontsize=25,
            fontweight="bold", color=INK, va="center")
    ax.text(LEFT, 6.48, "Fit Score (0-100)  =  sum of  [ criterion score (0-100)  x  weight ]   "
            "|   every site is scored the same way", fontsize=12.5, color=MUTED, va="center")

    # column headers
    ax.text(LEFT, 5.98, "#   CRITERION  -  what it measures", fontsize=9.5, color=MUTED,
            fontweight="bold", va="center")
    ax.text(BAR_X, 5.98, "WEIGHT (% of total score)", fontsize=9.5, color=MUTED,
            fontweight="bold", va="center")

    # ---- One row per criterion (already sorted most -> least important) -----
    y0, step = 5.45, 0.60
    for i, c in enumerate(CRITERIA):
        y = y0 - i * step
        color = GROUP_COLORS[c["group"]]

        # rank badge
        ax.add_patch(Circle((LEFT + 0.17, y), 0.17, color=INK, zorder=3))
        ax.text(LEFT + 0.17, y - 0.005, str(i + 1), color="white", fontsize=11,
                fontweight="bold", ha="center", va="center", zorder=4)

        # name + one-line explanation
        ax.text(LEFT + 0.55, y + 0.12, c["name"], fontsize=14.5, fontweight="bold",
                color=INK, va="center")
        ax.text(LEFT + 0.55, y - 0.14, c["what"].replace("->", "→"), fontsize=9.8,
                color=MUTED, va="center")

        # bar track + bar + value
        ax.add_patch(Rectangle((BAR_X, y - 0.13), MAXW * BAR_PER_POINT, 0.26, color=FAINT, zorder=1))
        ax.add_patch(Rectangle((BAR_X, y - 0.13), c["weight"] * BAR_PER_POINT, 0.26,
                               color=color, zorder=2))
        ax.text(BAR_X + MAXW * BAR_PER_POINT + 0.15, y + 0.01, f"{c['weight']}%", fontsize=14,
                fontweight="bold", color=INK, va="center")
        ax.text(BAR_X, y + 0.27, c["group"], fontsize=8.3, color=MUTED, va="center")

    # ---- Legend with group totals ------------------------------------------
    totals = {}
    for c in CRITERIA:
        totals[c["group"]] = totals.get(c["group"], 0) + c["weight"]
    x = LEFT
    ly = 0.62
    ax.text(x, ly, "GROUPS (total weight):", fontsize=9.5, fontweight="bold", color=MUTED, va="center")
    x += 2.0
    for g, col in GROUP_COLORS.items():
        ax.add_patch(Rectangle((x, ly - 0.09), 0.18, 0.18, color=col))
        label = f"{g}  {totals[g]}%"
        ax.text(x + 0.27, ly, label, fontsize=10.5, color=INK, va="center")
        x += 0.27 + 0.082 * len(label) + 0.35

    OUT.parent.mkdir(exist_ok=True)
    fig.savefig(OUT, dpi=200, facecolor="white")
    print("Saved", OUT)


if __name__ == "__main__":
    main()
