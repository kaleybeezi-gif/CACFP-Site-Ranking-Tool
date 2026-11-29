/*
 * ranker.js  -  the scoring engine for the Blue Door Kitchen expansion finder.
 *
 * This is a line-for-line port of score_sites.py, so the website and the Python
 * script give the same answers. Everything here is plain JavaScript with no
 * dependencies, and it never touches the page, so it can also be run with Node
 * (see tests/compare.js).
 *
 * TO CHANGE HOW SITES ARE RANKED: edit the CONFIG block below (weights, thresholds,
 * scoring tables) and keep score_sites.py in step if you also use the Python version.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Ranker = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // =========================================================================
  // SETTINGS (the control panel)
  // =========================================================================
  var CONFIG = {
    // Blue Door Kitchen / Martin Branch, 3123 Avenue G, Fort Worth
    kitchen: { lat: 32.730225, lon: -97.280041 },
    // BGCGTC's sponsor ID (CEID) in the state file. Everything under it is "already served".
    bgcgtcSponsorId: 7125,
    // Straight-line miles x 1.25 is a decent estimate of driving miles.
    roadFactor: 1.25,
    maxRangeMiles: 80,           // farther than this: not ranked
    topN: 10,

    // Weights must add up to 100. Most important first.
    criteria: [
      { key: "volume",       name: "Meal volume",                 weight: 32, what: "Bigger sites mean more daily reimbursement." },
      { key: "route",        name: "Delivery route fit",          weight: 21, what: "Close to sites we already serve and to other targets, so stops share a route." },
      { key: "distance",     name: "Distance from kitchen",       weight: 15, what: "Closer is better, but far sites keep a floor of 40 points." },
      { key: "mission",      name: "Mission fit",                 weight: 13, what: "After-school program for ages 5–18 run by a nonprofit or public body." },
      { key: "need",         name: "Need (free / reduced share)", weight: 13, what: "Share of enrolled kids eligible for free or reduced-price meals." },
      { key: "sponsor_type", name: "Sponsor type",                weight: 6,  what: "Independent centers are easiest to approach; meal-focused sponsors defend harder." }
    ],

    distanceFullScoreMiles: 25,  // at or under -> 100 points
    distanceEdgeMiles: 80,       // here the score has fallen to the floor
    distanceFloorScore: 40,
    volumeZeroAt: 20,            // 20 kids or fewer -> 0 points
    volumeFullAt: 150,           // 150 kids or more -> 100 points (log scale between)
    volumeVerifyAbove: 300,      // flag enrollments above this
    routeNearBgcFull: 3,         // within 3 road miles of a BGCGTC site -> 100
    routeNearBgcZero: 25,        // 25+ road miles -> 0
    routeClusterRadius: 5,
    routeClusterFullAt: 8,
    targetAgeMin: 5, targetAgeMax: 18,

    sponsorTypeScores: {
      "Independent Center": 100,
      "Sponsor of Affiliated & Unaffiliated Sites": 70,
      "Sponsor of Affiliated Sites": 50,
      "Sponsor of Unaffiliated Sites": 40
    },
    sponsorTypeDefault: 50
  };

  // Columns the state file must have. If a future file renames one, the site says so.
  var REQUIRED_COLUMNS = [
    "CEID", "CEName", "SiteName", "SiteAffiliation", "TypeOfOrg",
    "SiteStreetAddressLine1", "SiteStreetAddressCity", "SiteStreetAddressZipCode",
    "TotalParticipantsEnrolled", "FreeEligibleEnrolled", "ReducedPriceEligibleEnrolled",
    "AgeRangeOfParticipants", "TaxStatus", "AT-RiskOnly?", "GeoLocation"
  ];

  // =========================================================================
  // CSV reader (for files saved as .csv; handles quotes and line breaks inside cells)
  // =========================================================================
  function parseCSV(text) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    var rows = [], row = [], cell = "", inQ = false, i = 0, n = text.length, c;
    while (i < n) {
      c = text[i];
      if (inQ) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false; }
        else cell += c;
      } else if (c === '"') inQ = true;
      else if (c === ",") { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); cell = "";
        if (row.length > 1 || row[0] !== "") rows.push(row);
        row = [];
      } else cell += c;
      i++;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    if (!rows.length) return [];
    var head = rows[0].map(function (h) { return h.trim(); });
    return rows.slice(1).map(function (r) {
      var o = {};
      for (var k = 0; k < head.length; k++) o[head[k]] = r[k] === undefined ? "" : r[k];
      return o;
    });
  }

  // =========================================================================
  // STEP 1: CLEAN
  // =========================================================================
  function num(v) {
    if (v === null || v === undefined) return NaN;
    if (typeof v === "number") return v;
    var s = String(v).trim().replace(/,/g, "");
    return s === "" ? NaN : Number(s);
  }
  function str(v) { return v === null || v === undefined ? "" : String(v).trim(); }

  var CITY_TYPOS = { "Grand Paririe": "Grand Prairie", "Grand Priaire": "Grand Prairie",
    "Dalllals": "Dallas", "Carrolton": "Carrollton", "Iving": "Irving", "Wataga": "Watauga" };

  function tidyCity(v) {
    var s = str(v).toLowerCase().replace(/(^|[^a-z])([a-z])/g, function (m, a, b) { return a + b.toUpperCase(); });
    s = s.replace(/^Ft\.? /, "Fort ").replace(/ Tx$/, "");
    return CITY_TYPOS[s] || s;
  }

  // "POINT (-96.69017 32.80683)" -> {lat, lon}   (longitude comes first in that text)
  function parseGeo(row) {
    var m = /POINT\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)/.exec(str(row["GeoLocation"]));
    if (m) return { lon: parseFloat(m[1]), lat: parseFloat(m[2]) };
    var la = num(row["Latitude"] !== undefined ? row["Latitude"] : row["latitude"]);
    var lo = num(row["Longitude"] !== undefined ? row["Longitude"] : row["longitude"]);
    return { lat: la, lon: lo };
  }

  function missingColumns(rows) {
    if (!rows.length) return REQUIRED_COLUMNS.slice();
    var have = rows[0];
    return REQUIRED_COLUMNS.filter(function (c) { return !(c in have); });
  }

  function prepare(rows) {
    var sites = rows.map(function (r, idx) {
      var g = parseGeo(r);
      var zip = str(r["SiteStreetAddressZipCode"]).slice(0, 5);
      return {
        idx: idx, raw: r,
        ceid: num(r["CEID"]),
        sponsor: str(r["CEName"]), name: str(r["SiteName"]),
        address: str(r["SiteStreetAddressLine1"]), city: tidyCity(r["SiteStreetAddressCity"]),
        zip: zip, zipFull: str(r["SiteStreetAddressZipCode"]), county: str(r["SiteCounty"]),
        affiliation: str(r["SiteAffiliation"]).toUpperCase(),
        sponsorType: str(r["TypeOfOrg"]), taxStatus: str(r["TaxStatus"]),
        atRiskOnly: str(r["AT-RiskOnly?"]), ages: str(r["AgeRangeOfParticipants"]),
        enrolled: num(r["TotalParticipantsEnrolled"]),
        free: num(r["FreeEligibleEnrolled"]), reduced: num(r["ReducedPriceEligibleEnrolled"]),
        meals: str(r["MealPreparationMethod"]),
        contact: (str(r["SiteContactFirstName"]) + " " + str(r["SiteContactLastName"])).trim(),
        phone: str(r["SiteContactPhone"]),
        lat: g.lat, lon: g.lon, coordsEstimated: false
      };
    });

    // A few sites have no coordinates: estimate from other sites with the same ZIP.
    var sums = {};
    sites.forEach(function (s) {
      if (isFinite(s.lat) && isFinite(s.lon)) {
        var z = sums[s.zip] || (sums[s.zip] = { la: 0, lo: 0, n: 0 });
        z.la += s.lat; z.lo += s.lon; z.n++;
      }
    });
    sites.forEach(function (s) {
      if (!(isFinite(s.lat) && isFinite(s.lon))) {
        s.lat = NaN; s.lon = NaN;
        var z = sums[s.zip];
        if (z) { s.lat = z.la / z.n; s.lon = z.lo / z.n; s.coordsEstimated = true; }
      }
    });
    return sites;
  }

  function haversine(lat1, lon1, lat2, lon2) {
    var r = 3958.8, rad = Math.PI / 180;
    var p1 = lat1 * rad, p2 = lat2 * rad, dphi = p2 - p1, dlam = (lon2 - lon1) * rad;
    var a = Math.sin(dphi / 2) * Math.sin(dphi / 2) +
            Math.cos(p1) * Math.cos(p2) * Math.sin(dlam / 2) * Math.sin(dlam / 2);
    return 2 * r * Math.asin(Math.sqrt(a));
  }
  function roadMiles(a, b) { return haversine(a.lat, a.lon, b.lat, b.lon) * CONFIG.roadFactor; }

  // Split the whole state file into BGCGTC's sites and the sites we may rank.
  function splitSites(sites) {
    var bgc = [], targets = [], affiliatedDropped = 0;
    sites.forEach(function (s) {
      if (s.ceid === CONFIG.bgcgtcSponsorId) bgc.push(s);
      else if (s.affiliation === "UNAFFILIATED") targets.push(s);
      else affiliatedDropped++;
    });
    return { bgc: bgc, targets: targets, affiliatedDropped: affiliatedDropped };
  }

  // =========================================================================
  // STEP 2: ONE SMALL FUNCTION PER CRITERION (each returns 0-100)
  // =========================================================================
  function clip(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }
  function linearScore(v, fullAt, zeroAt) { return clip(100 * (zeroAt - v) / (zeroAt - fullAt), 0, 100); }

  function scoreDistance(miles) {
    var slope = linearScore(miles, CONFIG.distanceFullScoreMiles, CONFIG.distanceEdgeMiles);
    return CONFIG.distanceFloorScore + slope * (100 - CONFIG.distanceFloorScore) / 100;
  }
  function scoreVolume(enrolled) {
    if (!isFinite(enrolled)) return 0;
    var n = Math.max(enrolled, 1);
    var s = 100 * (Math.log(n) - Math.log(CONFIG.volumeZeroAt)) /
                  (Math.log(CONFIG.volumeFullAt) - Math.log(CONFIG.volumeZeroAt));
    return clip(s, 0, 100);
  }
  function ageOverlapShare(text) {
    var re = /(\d+) Yrs (\d+) Mnths/g, nums = [], m;
    while ((m = re.exec(String(text)))) nums.push([parseInt(m[1], 10), parseInt(m[2], 10)]);
    if (nums.length !== 2) return 0.5;
    var lo = nums[0][0] + nums[0][1] / 12, hi = nums[1][0] + nums[1][1] / 12;
    if (hi <= lo) return 0.5;
    var overlap = Math.max(0, Math.min(hi, CONFIG.targetAgeMax) - Math.max(lo, CONFIG.targetAgeMin));
    return overlap / (hi - lo);
  }
  function scoreMission(s) {
    var a = s.atRiskOnly === "Y" ? 50 : 0;
    var b = (s.taxStatus === "Non Profit" || s.taxStatus === "Public") ? 25 : 0;
    return a + b + ageOverlapShare(s.ages) * 25;
  }
  function scoreSponsorType(s) {
    var v = CONFIG.sponsorTypeScores[s.sponsorType];
    return v === undefined ? CONFIG.sponsorTypeDefault : v;
  }
  function scoreNeed(s) {
    var share = (s.free + s.reduced) / s.enrolled;
    s.freeReducedShare = share;
    if (!isFinite(share)) return 0;
    return clip(100 * (share - 0.5) / 0.5, 0, 100);
  }

  // =========================================================================
  // STEP 3: COMBINE
  // =========================================================================
  function rankSites(allSites) {
    var wsum = CONFIG.criteria.reduce(function (t, c) { return t + c.weight; }, 0);
    if (wsum !== 100) throw new Error("Criteria weights must add up to 100 (they add up to " + wsum + ").");

    var parts = splitSites(allSites);
    var bgcSites = parts.bgc.filter(function (s) { return isFinite(s.lat); });
    var located = parts.targets.filter(function (s) { return isFinite(s.lat); });
    var unlocated = parts.targets.filter(function (s) { return !isFinite(s.lat); });

    located.forEach(function (s) { s.milesToKitchen = roadMiles(s, CONFIG.kitchen); s.inRange = s.milesToKitchen <= CONFIG.maxRangeMiles; });

    located.forEach(function (s) {
      // (a) nearest site BGCGTC already serves
      var best = Infinity;
      for (var i = 0; i < bgcSites.length; i++) { var d = roadMiles(s, bgcSites[i]); if (d < best) best = d; }
      s.milesToNearestBgc = best;
      var nearBgc = bgcSites.length ? linearScore(best, CONFIG.routeNearBgcFull, CONFIG.routeNearBgcZero) : 0;
      // (b) other in-range targets close by
      var cnt = 0;
      for (var j = 0; j < located.length; j++) {
        var o = located[j];
        if (o.inRange && roadMiles(s, o) <= CONFIG.routeClusterRadius) cnt++;
      }
      s.nearbyTargets = Math.max(cnt - 1, 0);
      var cluster = clip(100 * s.nearbyTargets / CONFIG.routeClusterFullAt, 0, 100);

      s.scores = {
        distance: scoreDistance(s.milesToKitchen),
        volume: scoreVolume(s.enrolled),
        route: (nearBgc + cluster) / 2,
        mission: scoreMission(s),
        sponsor_type: scoreSponsorType(s),
        need: scoreNeed(s)
      };
      s.fit = CONFIG.criteria.reduce(function (t, c) { return t + s.scores[c.key] * c.weight / 100; }, 0);
    });

    // flags for a human sanity check
    var addrCount = {};
    located.forEach(function (s) { var k = s.address + "|" + s.zip; addrCount[k] = (addrCount[k] || 0) + 1; });
    located.forEach(function (s) {
      s.flagSharedAddress = addrCount[s.address + "|" + s.zip] > 1;
      s.flagVerifyEnrollment = s.enrolled > CONFIG.volumeVerifyAbove;
    });

    // sort high to low (ties keep file order), rank only in-range sites
    var sorted = located.slice().sort(function (a, b) { return (b.fit - a.fit) || (a.idx - b.idx); });
    var r = 0;
    sorted.forEach(function (s) { s.rank = s.inRange ? ++r : null; });
    var ranked = sorted.filter(function (s) { return s.rank !== null; });

    return {
      counts: {
        rows: allSites.length,
        affiliatedDropped: parts.affiliatedDropped,
        bgcgtcDropped: parts.bgc.length,
        unaffiliatedConsidered: parts.targets.length,
        located: located.length, unlocated: unlocated.length,
        inRange: ranked.length, outOfRange: located.length - ranked.length,
        bgcWithLocation: bgcSites.length
      },
      ranked: ranked, top: ranked.slice(0, CONFIG.topN),
      bgcSites: bgcSites, unlocated: unlocated
    };
  }

  // One call: file rows in, result out. Throws Error with a plain-English message.
  function run(rows) {
    var missing = missingColumns(rows);
    if (!rows.length) throw new Error("That file has no data rows.");
    if (missing.length) throw new Error("This file is missing column(s) the ranking needs: " + missing.join(", ") +
      ". Please use the full site-level CACFP download from data.texas.gov.");
    var res = rankSites(prepare(rows));
    if (res.counts.bgcgtcDropped === 0) res.warning = "No BGCGTC sites (sponsor ID " + CONFIG.bgcgtcSponsorId +
      ") were found in this file, so nothing was marked as already served and route fit may be off.";
    return res;
  }

  return { CONFIG: CONFIG, REQUIRED_COLUMNS: REQUIRED_COLUMNS, parseCSV: parseCSV, prepare: prepare,
           splitSites: splitSites, rankSites: rankSites, run: run, missingColumns: missingColumns };
});
