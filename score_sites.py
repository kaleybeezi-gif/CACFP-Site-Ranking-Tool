"""
score_sites.py
==============
Ranks CACFP at-risk afterschool sites by how good a fit they are for
Blue Door Kitchen (Boys & Girls Clubs of Greater Tarrant County) to serve.

HOW TO RUN (from this folder):
    python score_sites.py                      # uses data/cacfp_2025_2026.xls
    python score_sites.py path/to/new_file.xls # or point it at any year's file

WHAT IT DOES, IN PLAIN ENGLISH:
    1. Loads the ORIGINAL, untouched CACFP spreadsheet from data.texas.gov.
    2. Throws out affiliated sites and every site BGCGTC already serves.
    3. Gives every remaining site a 0-100 score on each of 6 criteria.
    4. Multiplies each score by that criterion's weight (importance) and adds
       them up -> one "Fit Score" from 0 to 100.
    5. Sorts the sites and saves an Excel file + CSV in the /output folder.

TO CHANGE HOW SITES ARE RANKED:
    You almost never need to edit the code below the "SETTINGS" section.
    Change the weights or thresholds in SETTINGS, save, and re-run.
"""

import re
from pathlib import Path

import numpy as np
import pandas as pd

# =============================================================================
# SETTINGS  (edit these - this is the "control panel")
# =============================================================================

# The ORIGINAL state file, exactly as downloaded from data.texas.gov (.xls, .xlsx or .csv).
# The script does the filtering itself: it keeps only UNAFFILIATED sites and drops every
# site BGCGTC already serves. BGCGTC's sites are still used as delivery-route anchors.
DATA_FILE = Path(__file__).parent / "data" / "cacfp_2025_2026.xls"
OUTPUT_DIR = Path(__file__).parent / "output"

# Blue Door Kitchen / Martin Branch, 3123 Avenue G, Fort Worth (from the project brief)
KITCHEN_LAT, KITCHEN_LON = 32.730225, -97.280041

# BGCGTC's sponsor ID in the CACFP data. Its sites are removed from the ranking.
BGCGTC_SPONSOR_ID = 7125

# Straight-line distance understates real driving distance. Multiplying by 1.25
# gives a decent estimate of road miles (Fort Worth -> Mesquite comes out ~46 mi,
# which matches real life).
ROAD_FACTOR = 1.25

# ---- THE CRITERIA AND THEIR WEIGHTS ------------------------------------------
# Weights must add up to 100. Listed from MOST to LEAST important.
# "group" is only used to color the diagram.
CRITERIA = [
    {"key": "volume",       "name": "Meal volume",                  "weight": 32,
     "group": "Financial viability",
     "what": "Prioritize high-capacity sites that maximize daily reimbursements."},
    {"key": "route",        "name": "Delivery route fit",           "weight": 21,
     "group": "Operational feasibility",
     "what": "Cluster synergies and shared route efficiencies, rather than raw mileage."},
    {"key": "distance",     "name": "Distance from kitchen",        "weight": 15,
     "group": "Operational feasibility",
     "what": "Accounts for distance without penalizing viable outer-ring sites."},
    {"key": "mission",      "name": "Mission fit",                  "weight": 13,
     "group": "Mission & need",
     "what": "Eligible at-risk youth programs (ages 5-18)."},
    {"key": "need",         "name": "Need (free / reduced share)",  "weight": 13,
     "group": "Mission & need",
     "what": "Reward locations serving higher percentages of economically disadvantaged children."},
    {"key": "sponsor_type", "name": "Sponsor type",                 "weight": 6,
     "group": "Competitive opportunity",
     "what": "Meal-focused sponsors defend sites harder, which shapes our outreach strategy."},
]

# ---- Thresholds used to turn raw data into 0-100 scores ----------------------
DISTANCE_FULL_SCORE_MILES = 25    # at or under this -> 100 points
DISTANCE_EDGE_MILES = 80          # at this distance the score has fallen to DISTANCE_FLOOR_SCORE
DISTANCE_FLOOR_SCORE = 40         # outer-ring sites keep at least this many points (not 0),
                                  # so far-but-viable sites are not penalized out of the list
MAX_RANGE_MILES = 80              # sites farther than this are listed as "Out of range"

VOLUME_ZERO_AT = 20               # 20 kids or fewer  ->   0 points
VOLUME_FULL_AT = 150              # 150 kids or more  -> 100 points (log scale in between)
VOLUME_VERIFY_ABOVE = 300         # flag enrollments above this as "worth double-checking"

ROUTE_NEAR_BGC_FULL = 3           # within 3 road-miles of an existing BGCGTC site -> 100
ROUTE_NEAR_BGC_ZERO = 25          # 25+ road-miles from any BGCGTC site -> 0
ROUTE_CLUSTER_RADIUS = 5          # count other target sites within this many road-miles
ROUTE_CLUSTER_FULL_AT = 8         # 8+ neighbors -> 100

TARGET_AGE_MIN, TARGET_AGE_MAX = 5, 18   # ages BGCGTC programs serve


SPONSOR_TYPE_SCORES = {
    "Independent Center": 100,
    "Sponsor of Affiliated & Unaffiliated Sites": 70,
    "Sponsor of Affiliated Sites": 50,
    "Sponsor of Unaffiliated Sites": 40,
}

TOP_N = 10                         # how many sites to put on the "Top picks" sheet


# =============================================================================
# STEP 1: LOAD AND CLEAN
# =============================================================================

def read_any(path):
    """Read .xls, .xlsx or .csv."""
    path = Path(path)
    if path.suffix.lower() == ".csv":
        return pd.read_csv(path)
    return pd.read_excel(path)


def load_data(path):
    """Read the spreadsheet and add clean latitude / longitude columns."""
    df = read_any(path)

    # GeoLocation looks like "POINT (-96.69017 32.80683)"  (longitude first!)
    coords = df["GeoLocation"].str.extract(r"POINT \((-?[\d.]+) (-?[\d.]+)\)")
    df["lon"] = coords[0].astype(float)
    df["lat"] = coords[1].astype(float)
    df["coords_estimated"] = False

    # Tidy up city names ("DALLAS", "Ft Worth", "Grand Paririe" -> "Dallas", "Fort Worth", ...)
    city = df["SiteStreetAddressCity"].astype(str).str.strip().str.title()
    city = city.str.replace(r"^Ft\.? ", "Fort ", regex=True)
    city = city.str.replace(r" Tx$", "", regex=True)
    # Typos found in the state's data (add more here if you spot them)
    city = city.replace({"Grand Paririe": "Grand Prairie", "Grand Priaire": "Grand Prairie",
                         "Dalllals": "Dallas", "Carrolton": "Carrollton",
                         "Iving": "Irving", "Wataga": "Watauga"})
    df["SiteStreetAddressCity"] = city

    # A few sites have no coordinates. Estimate them from other sites with the same ZIP.
    df["zip5"] = df["SiteStreetAddressZipCode"].astype(str).str[:5]
    zip_centers = df.dropna(subset=["lat"]).groupby("zip5")[["lat", "lon"]].mean()
    missing = df["lat"].isna()
    for idx in df[missing].index:
        z = df.at[idx, "zip5"]
        if z in zip_centers.index:
            df.at[idx, "lat"] = zip_centers.at[z, "lat"]
            df.at[idx, "lon"] = zip_centers.at[z, "lon"]
            df.at[idx, "coords_estimated"] = True
    return df


def haversine_miles(lat1, lon1, lat2, lon2):
    """Straight-line distance in miles between two points on Earth (works on arrays)."""
    r = 3958.8  # Earth's radius in miles
    p1, p2 = np.radians(lat1), np.radians(lat2)
    dphi = p2 - p1
    dlam = np.radians(lon2) - np.radians(lon1)
    a = np.sin(dphi / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(dlam / 2) ** 2
    return 2 * r * np.arcsin(np.sqrt(a))


def road_miles_matrix(lats_a, lons_a, lats_b, lons_b):
    """Estimated road miles between every site in A and every site in B."""
    la1 = np.asarray(lats_a)[:, None]
    lo1 = np.asarray(lons_a)[:, None]
    la2 = np.asarray(lats_b)[None, :]
    lo2 = np.asarray(lons_b)[None, :]
    return haversine_miles(la1, lo1, la2, lo2) * ROAD_FACTOR


# =============================================================================
# STEP 2: ONE SMALL FUNCTION PER CRITERION  (each returns a 0-100 score)
# =============================================================================

def linear_score(value, full_at, zero_at):
    """100 when value <= full_at, 0 when value >= zero_at, straight line between.
    Works when 'full_at' < 'zero_at' (smaller is better), e.g. distance."""
    return (100 * (zero_at - value) / (zero_at - full_at)).clip(0, 100)


def score_distance(df):
    """100 up to 25 road-miles, then a gentle slope down to a floor of 40 at 80 miles."""
    slope = linear_score(df["miles_to_kitchen"], DISTANCE_FULL_SCORE_MILES, DISTANCE_EDGE_MILES)
    return DISTANCE_FLOOR_SCORE + slope * (100 - DISTANCE_FLOOR_SCORE) / 100


def score_volume(df):
    """Log scale: the jump from 20 -> 40 kids matters more than 120 -> 140."""
    n = df["TotalParticipantsEnrolled"].clip(lower=1)
    s = 100 * (np.log(n) - np.log(VOLUME_ZERO_AT)) / (np.log(VOLUME_FULL_AT) - np.log(VOLUME_ZERO_AT))
    return s.clip(0, 100)


def score_route(df, bgc_sites):
    """Average of two things:
       (a) how close is the nearest site BGCGTC already serves?   (shared delivery route)
       (b) how many other target sites are within a few miles?    (a cluster = efficient stops)"""
    # (a) nearest existing BGCGTC site
    d_bgc = road_miles_matrix(df["lat"], df["lon"], bgc_sites["lat"], bgc_sites["lon"])
    df["miles_to_nearest_bgc_site"] = d_bgc.min(axis=1)
    near_bgc = linear_score(df["miles_to_nearest_bgc_site"], ROUTE_NEAR_BGC_FULL, ROUTE_NEAR_BGC_ZERO)

    # (b) neighbors among the other candidate sites (only count sites within delivery range)
    d_self = road_miles_matrix(df["lat"], df["lon"], df["lat"], df["lon"])
    in_range = (df["miles_to_kitchen"] <= MAX_RANGE_MILES).to_numpy()
    neighbors = ((d_self <= ROUTE_CLUSTER_RADIUS) & in_range[None, :]).sum(axis=1) - 1  # minus itself
    df["nearby_target_sites"] = np.maximum(neighbors, 0)
    cluster = (100 * df["nearby_target_sites"] / ROUTE_CLUSTER_FULL_AT).clip(0, 100)

    return (near_bgc + cluster) / 2


def parse_age_range(text):
    """'5 Yrs 0 Mnths - 18 Yrs 0 Mnths' -> (5.0, 18.0)"""
    nums = re.findall(r"(\d+) Yrs (\d+) Mnths", str(text))
    if len(nums) != 2:
        return (np.nan, np.nan)
    (y1, m1), (y2, m2) = nums
    return (int(y1) + int(m1) / 12, int(y2) + int(m2) / 12)


def age_overlap_share(text):
    """What fraction of the site's age range falls inside our 5-18 target band?"""
    lo, hi = parse_age_range(text)
    if np.isnan(lo) or hi <= lo:
        return 0.5  # unknown -> neutral
    overlap = max(0, min(hi, TARGET_AGE_MAX) - max(lo, TARGET_AGE_MIN))
    return overlap / (hi - lo)


def score_mission(df):
    """Up to 100 points: 50 for an afterschool/at-risk program (vs daycare),
    25 for nonprofit/public status, 25 for age overlap with 5-18."""
    at_risk_only = np.where(df["AT-RiskOnly?"] == "Y", 50, 0)
    nonprofit = np.where(df["TaxStatus"].isin(["Non Profit", "Public"]), 25, 0)
    ages = df["AgeRangeOfParticipants"].apply(age_overlap_share) * 25
    return at_risk_only + nonprofit + ages


def score_sponsor_type(df):
    return df["TypeOfOrg"].map(SPONSOR_TYPE_SCORES).fillna(50)


def score_need(df):
    """Free + reduced share of enrolled kids. 50% -> 0 points, 100% -> 100 points
    (50% is the area-eligibility line for CACFP at-risk afterschool meals)."""
    share = (df["FreeEligibleEnrolled"] + df["ReducedPriceEligibleEnrolled"]) / df["TotalParticipantsEnrolled"]
    df["free_reduced_share"] = share
    return (100 * (share - 0.5) / 0.5).clip(0, 100)


# =============================================================================
# STEP 3: COMBINE INTO ONE FIT SCORE
# =============================================================================

def split_sites(df):
    """Split the full state file into (a) sites BGCGTC already serves and
    (b) the sites we are allowed to rank: UNAFFILIATED and not BGCGTC's."""
    is_bgc = df["CEID"] == BGCGTC_SPONSOR_ID
    unaffiliated = df["SiteAffiliation"].astype(str).str.strip().str.upper() == "UNAFFILIATED"
    return df[is_bgc].copy(), df[unaffiliated & ~is_bgc].copy()


def score_all_sites(df):
    assert sum(c["weight"] for c in CRITERIA) == 100, "Weights must add up to 100!"

    # Everything BGCGTC already serves (these become the route anchors; never ranked).
    bgc_all, targets = split_sites(df)
    bgc_sites = bgc_all[bgc_all["lat"].notna()]

    # Distance from kitchen
    has_coords = targets["lat"].notna()
    targets["miles_to_kitchen"] = np.nan
    targets.loc[has_coords, "miles_to_kitchen"] = (
        haversine_miles(targets.loc[has_coords, "lat"], targets.loc[has_coords, "lon"],
                        KITCHEN_LAT, KITCHEN_LON) * ROAD_FACTOR
    )

    # Sites with no coordinates at all can't be placed on the map -> park them at the bottom.
    located = targets[has_coords].copy()
    unlocated = targets[~has_coords].copy()

    scores = pd.DataFrame(index=located.index)
    scores["distance"] = score_distance(located)
    scores["volume"] = score_volume(located)
    scores["route"] = score_route(located, bgc_sites)
    scores["mission"] = score_mission(located)
    scores["sponsor_type"] = score_sponsor_type(located)
    scores["need"] = score_need(located)

    # Weighted total: each 0-100 score x (weight / 100), then add up
    located["fit_score"] = sum(scores[c["key"]] * c["weight"] / 100 for c in CRITERIA)
    for c in CRITERIA:
        located[f"score_{c['key']}"] = scores[c["key"]].round(1)

    # Flags to help a human sanity-check the results
    located["flag_shared_address"] = located.duplicated(
        ["SiteStreetAddressLine1", "zip5"], keep=False)
    located["flag_verify_enrollment"] = located["TotalParticipantsEnrolled"] > VOLUME_VERIFY_ABOVE
    located["flag_estimated_location"] = located["coords_estimated"]
    located["in_range"] = located["miles_to_kitchen"] <= MAX_RANGE_MILES

    # Rank only the in-range sites; out-of-range ones get no rank
    located = located.sort_values("fit_score", ascending=False, kind="stable")
    located["rank"] = np.nan
    located.loc[located["in_range"], "rank"] = np.arange(1, located["in_range"].sum() + 1)

    return located, unlocated, bgc_sites


def tier(rank):
    if pd.isna(rank):
        return "Out of range"
    return "A - pursue first" if rank <= 25 else ("B - next wave" if rank <= 100 else "C - later")


# =============================================================================
# STEP 4: SAVE RESULTS
# =============================================================================

OUTPUT_COLUMNS = {
    "rank": "Rank",
    "fit_score": "Fit Score (0-100)",
    "SiteName": "Site",
    "CEName": "Current Sponsor",
    "SiteStreetAddressLine1": "Address",
    "SiteStreetAddressCity": "City",
    "SiteStreetAddressZipCode": "ZIP",
    "SiteCounty": "County",
    "miles_to_kitchen": "Est. Road Miles to Kitchen",
    "miles_to_nearest_bgc_site": "Miles to Nearest BGCGTC Site",
    "nearby_target_sites": "Other Target Sites within 5 mi",
    "TotalParticipantsEnrolled": "Kids Enrolled",
    "SiteAffiliation": "Affiliation",
    "TypeOfOrg": "Sponsor Type",
    "TaxStatus": "Tax Status",
    "MealPreparationMethod": "Meals Today",
    "FoodServiceContract": "Food Contract?",
    "AgeRangeOfParticipants": "Ages",
    "SiteContactFirstName": "Contact First",
    "SiteContactLastName": "Contact Last",
    "SiteContactPhone": "Contact Phone",
    "flag_shared_address": "Shared Address w/ Other Sponsor",
    "flag_verify_enrollment": "Verify Enrollment",
    "flag_estimated_location": "Location Estimated from ZIP",
}
for _c in CRITERIA:
    OUTPUT_COLUMNS[f"score_{_c['key']}"] = f"Score: {_c['name']}"


def save_results(located, unlocated):
    OUTPUT_DIR.mkdir(exist_ok=True)

    result = located.copy()
    result["Tier"] = result["rank"].apply(tier)
    cols = list(OUTPUT_COLUMNS) + ["Tier"]
    result = result[cols].rename(columns=OUTPUT_COLUMNS)
    result["Est. Road Miles to Kitchen"] = result["Est. Road Miles to Kitchen"].round(1)
    result["Miles to Nearest BGCGTC Site"] = result["Miles to Nearest BGCGTC Site"].round(1)
    result["Fit Score (0-100)"] = result["Fit Score (0-100)"].round(1)

    ranked = result[result["Rank"].notna()].copy()
    ranked["Rank"] = ranked["Rank"].astype(int)
    top = ranked.head(TOP_N)

    weights = pd.DataFrame(
        [{"Importance rank": i + 1, "Criterion": c["name"], "Weight (%)": c["weight"],
          "Group": c["group"], "What it measures": c["what"]} for i, c in enumerate(CRITERIA)])

    ranked.to_csv(OUTPUT_DIR / "ranked_sites.csv", index=False)
    with pd.ExcelWriter(OUTPUT_DIR / "ranked_sites.xlsx", engine="openpyxl") as xl:
        top.to_excel(xl, sheet_name="Top picks", index=False)
        ranked.to_excel(xl, sheet_name="All ranked sites", index=False)
        weights.to_excel(xl, sheet_name="Criteria & weights", index=False)
        result[result["Rank"].isna()].to_excel(xl, sheet_name="Out of range", index=False)
        if len(unlocated):
            unlocated[["CEName", "SiteName", "SiteStreetAddressLine1", "SiteStreetAddressCity"]].to_excel(
                xl, sheet_name="No location - check by hand", index=False)
        # make columns readable
        for ws in xl.book.worksheets:
            ws.freeze_panes = "C2" if ws.title in ("Top picks", "All ranked sites") else "A2"
            for col in ws.columns:
                width = max(len(str(c.value)) if c.value is not None else 0 for c in col[:60])
                ws.column_dimensions[col[0].column_letter].width = min(max(10, width + 2), 48)
    return ranked, top


# =============================================================================
# RUN IT
# =============================================================================

def main():
    import sys
    path = sys.argv[1] if len(sys.argv) > 1 else DATA_FILE
    df = load_data(path)
    located, unlocated, bgc_sites = score_all_sites(df)
    ranked, top = save_results(located, unlocated)

    n_bgc = int((df["CEID"] == BGCGTC_SPONSOR_ID).sum())
    n_aff = int(((df["SiteAffiliation"].astype(str).str.strip().str.upper() == "AFFILIATED")
                 & (df["CEID"] != BGCGTC_SPONSOR_ID)).sum())
    print(f"Loaded {len(df)} sites from {Path(path).name}.")
    print(f"  Dropped {n_aff} affiliated sites and {n_bgc} sites BGCGTC already serves; "
          f"{len(located) + len(unlocated)} unaffiliated sites remain.")
    print(f"  {len(bgc_sites)} existing BGCGTC sites used as route anchors.")
    print(f"Scored {len(located)} sites; {len(ranked)} are within {MAX_RANGE_MILES} road-miles of the kitchen.")
    if len(unlocated):
        print(f"{len(unlocated)} site(s) had no usable location and were listed separately.")
    print(f"\nTOP {TOP_N} SITES:\n")
    show = top[["Rank", "Fit Score (0-100)", "Site", "Current Sponsor", "City",
                "Est. Road Miles to Kitchen", "Kids Enrolled"]]
    print(show.to_string(index=False))
    print(f"\nSaved to: {OUTPUT_DIR}")


if __name__ == "__main__":
    main()
