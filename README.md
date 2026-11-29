# Blue Door Kitchen: site ranking

Ranks every CACFP at-risk afterschool site in the state file by how good a fit it is for
Blue Door Kitchen (BGCGTC) to serve. Higher Fit Score = better target.

## Files

| File | What it is |
|---|---|
| `score_sites.py` | The scoring script. **Settings are at the top**: weights, distance cutoffs, scoring tables. |
| `make_diagram.py` | Draws the criteria diagram (reads the same weights, so it can never disagree with the scoring). |
| `data/cacfp_2025_2026.xls` | The original state file, untouched. The script filters it itself. |
| `site/` | The website for Sasha (GitHub Pages). `ranker.js` = scoring, `app.js` = page + map. |
| `tests/compare.js` | Proves the website's scoring matches the Python script. |
| `.github/workflows/pages.yml` | Publishes `site/` to GitHub Pages on every push. |
| `output/ranked_sites.xlsx` | Results: Top picks, All ranked sites, Criteria & weights, Out of range. |
| `output/ranked_sites.csv` | Same ranked list as a plain CSV. |
| `output/criteria_diagram.png` | The criteria diagram, ready to drop into a slide. |
| `output/top10_meal_research.xlsx` | Notes and source links on whether each top-10 site serves hot or cold food. |

## One-time setup

You need Python 3.9 or newer. Then, in a terminal:

    pip install pandas numpy openpyxl matplotlib xlrd

(`xlrd` is what lets Python read old-style `.xls` files.)

## Run it

In a terminal, from this folder:

    python score_sites.py                       # uses data/cacfp_2025_2026.xls
    python score_sites.py path/to/new_year.xls  # or any year's raw file
    python make_diagram.py      # redraws output/criteria_diagram.png

## How a site's score is built

1. Every site gets a 0-100 score on each of 6 criteria (see `CRITERIA` in `score_sites.py`).
2. Each score is multiplied by that criterion's weight (the weights add up to 100).
3. Add them up: that is the Fit Score (0-100).

| # | Criterion | Weight |
|---|---|---|
| 1 | Meal volume (kids enrolled) | 32 |
| 2 | Delivery route fit (clusters and shared routes) | 21 |
| 3 | Distance from kitchen (soft floor, outer ring not zeroed) | 15 |
| 4 | Mission fit | 13 |
| 5 | Need (free / reduced share) | 13 |
| 6 | Sponsor type | 6 |

Switchability (hot vs cold) was removed because it was an assumption. Its 20 points were spread across the other criteria in proportion to the client-approved weights (mission fit and need kept equal). Hot vs cold is researched by hand for the top 10 instead: see `output/top10_meal_research.xlsx`.

The script takes the raw state file and keeps only sites whose `SiteAffiliation` is UNAFFILIATED and whose sponsor ID is not BGCGTC's (7125). BGCGTC's own sites are still read, to find where it already delivers for the route-fit score. Sites more than 80 estimated
road miles from the kitchen are listed on the "Out of range" sheet and not ranked.

## Changing the ranking

Open `score_sites.py` and edit the **SETTINGS** block at the top, for example:

- Change a `"weight"` number in `CRITERIA` (keep the total at 100, or the script stops and tells you).
- Change `DISTANCE_FULL_SCORE_MILES`, `DISTANCE_EDGE_MILES` and `DISTANCE_FLOOR_SCORE` to make distance more or less forgiving.
- Change the scores in `SWITCH_BY_METHOD`, `AFFILIATION_SCORES` or `SPONSOR_TYPE_SCORES`.

Save, run `python score_sites.py` again, and the whole list re-ranks. Run `python make_diagram.py`
afterwards so the diagram shows the new weights.

## Things to know

- The weights and scoring tables are the team's **judgment calls**, not facts. Review them with Sasha.
- "Kids enrolled" is enrollment, not daily attendance.
- Distance = straight-line miles x 1.25 (`ROAD_FACTOR`), an estimate of driving miles.
- The state file has no contract end dates or information on whether a site wants to switch providers.
- A few city names in the state file have typos; the script fixes the ones we found (see `load_data`).
- Columns named `flag_*` / "Shared Address", "Verify Enrollment" in the output mark rows worth a human look.

## The website (for Sasha)

Everything is in `site/` and runs entirely in the browser: no server, nothing uploaded.
Sasha opens the page, drops in the year's file (.xls, .xlsx or .csv), and gets the top 10
with scores and a map (orange numbered pins = recommended, blue dots = already served by BGCGTC).

### Publish it on GitHub Pages
1. Create a GitHub repo and push this whole folder to the `main` branch.
2. In the repo: **Settings > Pages > Build and deployment > Source: GitHub Actions**.
3. The workflow in `.github/workflows/pages.yml` publishes `site/`. The link appears under Settings > Pages (usually `https://<user>.github.io/<repo>/`).

(Without GitHub Actions: Source = "Deploy from a branch", then move the files in `site/` into a `/docs` folder and pick `/docs`.)

### Changing the ranking
Edit the `CONFIG` block at the top of `site/ranker.js` (and `score_sites.py` if you still use Python), then run
`python score_sites.py && node tests/compare.js` to confirm both still agree.

### Notes
- The page loads SheetJS (Excel reader), Leaflet (map) and map tiles from the internet. If the Excel reader is blocked, CSV still works; if the map is blocked, a plain plot is shown.
- If the state renames a column in a future year, the page says which one is missing.
