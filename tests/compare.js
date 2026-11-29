// Checks that the website's scoring engine matches the Python script.
//   python3 score_sites.py ; node tests/compare.js
const fs = require("fs");
const path = require("path");
const R = require("../site/ranker.js");

const raw = fs.readFileSync(process.argv[2] || "/tmp/raw_test.csv", "utf8");
const t0 = Date.now();
const res = R.run(R.parseCSV(raw));
console.log("JS run:", Date.now() - t0, "ms", JSON.stringify(res.counts));

const py = R.parseCSV(fs.readFileSync(path.join(__dirname, "../output/ranked_sites.csv"), "utf8"));
console.log("Python ranked rows:", py.length, " JS ranked rows:", res.ranked.length);

let rankMismatch = 0, maxDiff = 0, missing = 0;
const jsByKey = new Map();
res.ranked.forEach(s => jsByKey.set(s.name + "|" + s.address + "|" + s.zipFull + "|" + s.sponsor, s));
py.forEach(p => {
  const s = jsByKey.get(p["Site"] + "|" + p["Address"] + "|" + p["ZIP"] + "|" + p["Current Sponsor"]);
  if (!s) { missing++; return; }
  const d = Math.abs(s.fit - parseFloat(p["Fit Score (0-100)"]));
  if (d > maxDiff) maxDiff = d;
  if (s.rank !== parseInt(p["Rank"], 10)) rankMismatch++;
});
console.log("not found in JS:", missing, "| rank mismatches:", rankMismatch, "| max score diff:", maxDiff.toFixed(3));
console.log("\nJS top 10:");
res.top.forEach(s => console.log(s.rank, s.fit.toFixed(1), s.name, "-", s.city, s.milesToKitchen.toFixed(1)));
if (missing || rankMismatch || maxDiff > 0.06) { console.log("\nFAIL"); process.exit(1); }
console.log("\nPASS: JS matches Python");
