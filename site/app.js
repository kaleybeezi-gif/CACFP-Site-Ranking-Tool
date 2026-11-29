/* app.js - page logic: read the file, run Ranker, draw the list and the map. */
(function () {
  "use strict";
  var R = window.Ranker, CFG = R.CONFIG;
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  var last = null;          // most recent result
  var mapView = null;

  // ---------- "how sites are scored" (always visible, built from the live weights) ----------
  (function drawCriteria() {
    var max = Math.max.apply(null, CFG.criteria.map(function (c) { return c.weight; }));
    $("criteria").innerHTML = CFG.criteria.map(function (c, i) {
      return '<li><b>' + (i + 1) + '</b><span class="nm">' + esc(c.name) + ' &middot; ' + c.weight + '%</span>' +
        '<span class="what">' + esc(c.what) + '</span>' +
        '<div class="bar"><i style="width:' + (100 * c.weight / max) + '%"></i></div></li>';
    }).join("");
  })();

  // ---------- reading the file ----------
  function showError(msg) { var e = $("error"); e.textContent = msg; e.hidden = !msg; }
  function showStatus(msg) { var e = $("status"); e.textContent = msg; e.hidden = !msg; }

  function readRows(file) {
    var ext = (file.name.split(".").pop() || "").toLowerCase();
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onerror = function () { reject(new Error("Could not read that file.")); };
      if (ext === "csv") {
        fr.onload = function () { resolve(R.parseCSV(String(fr.result))); };
        fr.readAsText(file);
      } else if (ext === "xls" || ext === "xlsx") {
        fr.onload = function () {
          if (typeof XLSX === "undefined")
            return reject(new Error("The Excel reader did not load (check your internet connection). You can also save the file as CSV and drop that instead."));
          try {
            var wb = XLSX.read(new Uint8Array(fr.result), { type: "array" });
            var ws = wb.Sheets[wb.SheetNames[0]];
            resolve(XLSX.utils.sheet_to_json(ws, { defval: "", raw: true }));
          } catch (err) { reject(new Error("That Excel file could not be opened: " + err.message)); }
        };
        fr.readAsArrayBuffer(file);
      } else {
        reject(new Error("Please choose an Excel (.xls, .xlsx) or CSV file."));
      }
    });
  }

  function handleFile(file) {
    if (!file) return;
    showError(""); showStatus("Reading " + file.name + "…");
    readRows(file).then(function (rows) {
      showStatus("Scoring " + rows.length.toLocaleString() + " sites…");
      return new Promise(function (res, rej) { setTimeout(function () { try { res(R.run(rows)); } catch (e) { rej(e); } }, 30); });
    }).then(function (result) {
      last = result; last.fileName = file.name;
      showStatus("");
      $("drop-title").textContent = file.name;
      $("drop-sub").textContent = "Loaded. Click or drop to use a different file.";
      render(result);
    }).catch(function (err) {
      showStatus(""); showError(err.message || String(err));
    });
  }

  var drop = $("drop"), input = $("file");
  input.addEventListener("change", function () { handleFile(input.files[0]); input.value = ""; });
  ["dragenter", "dragover"].forEach(function (ev) {
    drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add("over"); });
  });
  ["dragleave", "drop"].forEach(function (ev) {
    drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove("over"); });
  });
  drop.addEventListener("drop", function (e) { handleFile(e.dataTransfer.files[0]); });
  // dropping a file outside the box should not make the browser open it
  window.addEventListener("dragover", function (e) { e.preventDefault(); });
  window.addEventListener("drop", function (e) { if (e.target !== drop && !drop.contains(e.target)) e.preventDefault(); });

  // ---------- display helpers ----------
  function mealLabel(m) {
    var t = String(m || "").toLowerCase(), p = [];
    if (!t) return "Not listed";
    if (t.indexOf("central") > -1) p.push("Delivered from a central kitchen");
    if (t.indexOf("on site") > -1) p.push("Cooks on site");
    if (t.indexOf("vendor") > -1) p.push("Buys from a vendor");
    return p.length ? p.join(" + ") : m;
  }
  function fmt1(x) { return isFinite(x) ? x.toFixed(1) : "–"; }

  // ---------- results ----------
  function render(res) {
    var c = res.counts;
    $("results").hidden = false;
    $("funnel").innerHTML =
      stat(c.rows.toLocaleString(), "sites in the file") +
      stat("−" + c.affiliatedDropped.toLocaleString(), "affiliated sites removed") +
      stat("−" + c.bgcgtcDropped.toLocaleString(), "BGCGTC-served sites removed") +
      stat(c.unaffiliatedConsidered.toLocaleString(), "unaffiliated sites scored") +
      '<li class="final"><b>' + c.inRange.toLocaleString() + '</b><span>within ' + CFG.maxRangeMiles + ' road miles, ranked</span></li>';
    var w = $("warning");
    var msgs = [];
    if (res.warning) msgs.push(res.warning);
    if (c.unlocated) msgs.push(c.unlocated + " site(s) had no location and were skipped.");
    w.textContent = msgs.join(" "); w.hidden = !msgs.length;
    $("served-n").textContent = c.bgcWithLocation;

    $("list").innerHTML = res.top.map(card).join("");
    Array.prototype.forEach.call($("list").children, function (li) {
      var r = +li.getAttribute("data-rank");
      li.addEventListener("mouseenter", function () { highlight(r, false); });
      li.addEventListener("mouseleave", function () { highlight(null); });
      li.addEventListener("click", function () { highlight(r, false); mapView.focus(r); });
    });

    if (!mapView) mapView = makeMap($("map"));
    mapView.draw(res);
    $("results").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function stat(big, small) { return '<li><b>' + esc(big) + '</b><span>' + esc(small) + '</span></li>'; }

  function card(s) {
    var rows = CFG.criteria.map(function (cr) {
      var v = s.scores[cr.key];
      return '<li><span>' + esc(cr.name.replace(" (free / reduced share)", "")) + '</span><div class="bar"><i style="width:' + v.toFixed(0) +
        '%"></i></div><em>' + v.toFixed(0) + '</em></li>';
    }).join("");
    var tags = [];
    if (s.flagVerifyEnrollment) tags.push("Enrollment looks high: verify");
    if (s.flagSharedAddress) tags.push("Shares an address with another site");
    if (s.coordsEstimated) tags.push("Location estimated from ZIP");
    var contact = (s.contact || s.phone) ? '<p class="contact">Site contact: ' + esc(s.contact) + (s.phone ? " &middot; " + esc(s.phone) : "") + "</p>" : "";
    return '<li class="card" data-rank="' + s.rank + '" id="card-' + s.rank + '">' +
      '<div class="rank">' + s.rank + '</div>' +
      '<div><h3>' + esc(s.name) + '</h3><p class="sub">' + esc(s.sponsor) + ' &middot; ' + esc(s.city) + '</p>' +
        '<div class="bar" aria-hidden="true"><i style="width:' + s.fit.toFixed(1) + '%"></i></div></div>' +
      '<div class="score"><b>' + s.fit.toFixed(1) + '</b><small>of 100</small></div>' +
      '<dl class="facts">' +
        '<div><dt>From kitchen: </dt><dd>' + fmt1(s.milesToKitchen) + ' mi</dd></div>' +
        '<div><dt>Kids enrolled: </dt><dd>' + (isFinite(s.enrolled) ? s.enrolled : "–") + '</dd></div>' +
        '<div><dt>Nearest BGCGTC site: </dt><dd>' + fmt1(s.milesToNearestBgc) + ' mi</dd></div>' +
        '<div><dt>Meals today: </dt><dd>' + esc(mealLabel(s.meals)) + '</dd></div>' +
      '</dl>' +
      (tags.length ? '<div class="tags">' + tags.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join("") + '</div>' : "") +
      '<details><summary>Why this score</summary><ul class="why">' + rows + '</ul>' +
        '<p class="contact">' + esc(s.address) + ', ' + esc(s.city) + ' ' + esc(s.zip) + '</p>' + contact + '</details>' +
      '</li>';
  }

  function highlight(rank, scroll) {
    Array.prototype.forEach.call($("list").children, function (li) {
      li.classList.toggle("hl", rank !== null && +li.getAttribute("data-rank") === rank);
    });
    if (mapView) mapView.highlight(rank);
    if (rank !== null && scroll) {
      var el = $("card-" + rank); if (el) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  // ---------- map: Leaflet with street tiles, or a plain built-in map if Leaflet can't load ----------
  function popupHtml(s) {
    return '<b>#' + s.rank + ' ' + esc(s.name) + '</b>' + esc(s.sponsor) + '<br>Fit score ' + s.fit.toFixed(1) + ' &middot; ' + fmt1(s.milesToKitchen) + ' mi from kitchen';
  }
  function makeMap(el) { return typeof L !== "undefined" ? leafletMap(el) : svgMap(el); }

  function leafletMap(el) {
    var map = L.map(el, { scrollWheelZoom: true, zoomControl: true }).setView([CFG.kitchen.lat, CFG.kitchen.lon], 9);
    L.tileLayer("https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png?key=cb1_5hw7_1_eefbf9b71ec4a88b2074eabc", {
      maxZoom: 18, subdomains: "abcd",
      attribution: "&copy; <a href='https://www.openstreetmap.org/copyright'>OpenStreetMap</a> contributors &copy; <a href='https://carto.com/attributions'>CARTO</a>"
    }).addTo(map);
    var layer = L.layerGroup().addTo(map), pins = {};
    return {
      draw: function (res) {
        layer.clearLayers(); pins = {};
        var pts = [[CFG.kitchen.lat, CFG.kitchen.lon]];
        // already served: small blue dots, drawn first so the numbered pins sit on top
        res.bgcSites.forEach(function (s) {
          L.circleMarker([s.lat, s.lon], { radius: 6, color: "#fff", weight: 2, fillColor: "#1F4E9C", fillOpacity: 1 })
            .bindTooltip("<b>" + esc(s.name) + "</b>Already served by BGCGTC &middot; " + esc(s.city)).addTo(layer);
          pts.push([s.lat, s.lon]);
        });
        L.marker([CFG.kitchen.lat, CFG.kitchen.lon], { icon: L.divIcon({ className: "kit", html: "<span></span>", iconSize: [16, 16], iconAnchor: [8, 8] }), zIndexOffset: 500 })
          .bindTooltip("<b>Blue Door Kitchen</b>Martin Branch, Fort Worth").addTo(layer);
        res.top.forEach(function (s) {
          var m = L.marker([s.lat, s.lon], {
            icon: L.divIcon({ className: "pin", html: "<span>" + s.rank + "</span>", iconSize: [30, 30], iconAnchor: [15, 15] }),
            zIndexOffset: 1000 - s.rank
          }).bindTooltip(popupHtml(s)).addTo(layer);
          m.on("click", function () { highlight(s.rank, true); });
          m.on("mouseover", function () { highlight(s.rank, false); });
          m.on("mouseout", function () { highlight(null); });
          pins[s.rank] = m; pts.push([s.lat, s.lon]);
        });
        map.invalidateSize();
        map.fitBounds(L.latLngBounds(pts), { padding: [36, 36] });
      },
      highlight: function (rank) {
        Object.keys(pins).forEach(function (k) {
          var e = pins[k].getElement(); if (e) e.classList.toggle("hl", rank !== null && +k === rank);
        });
      },
      focus: function (rank) { if (pins[rank]) map.panTo(pins[rank].getLatLng()); }
    };
  }

  function svgMap(el) {
    $("map-note").hidden = false;
    $("map-note").textContent = "The street map could not load, so this is a simple plot of the same locations.";
    var NS = "http://www.w3.org/2000/svg";
    return {
      draw: function (res) {
        var W = 900, H = 700, pad = 50;
        var pts = res.bgcSites.concat(res.top).concat([{ lat: CFG.kitchen.lat, lon: CFG.kitchen.lon }]);
        var k = Math.cos(CFG.kitchen.lat * Math.PI / 180);
        var la = pts.map(function (p) { return p.lat; }), lo = pts.map(function (p) { return p.lon * k; });
        var minLa = Math.min.apply(null, la), maxLa = Math.max.apply(null, la), minLo = Math.min.apply(null, lo), maxLo = Math.max.apply(null, lo);
        var sc = Math.min((W - 2 * pad) / (maxLo - minLo || 1), (H - 2 * pad) / (maxLa - minLa || 1));
        var ox = (W - sc * (maxLo - minLo)) / 2, oy = (H - sc * (maxLa - minLa)) / 2;
        function X(p) { return ox + (p.lon * k - minLo) * sc; }
        function Y(p) { return H - (oy + (p.lat - minLa) * sc); }
        var out = '<svg class="fallback" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Plot of recommended and already-served sites">';
        res.bgcSites.forEach(function (s) {
          out += '<g><title>' + esc(s.name) + ' (already served by BGCGTC)</title><circle cx="' + X(s).toFixed(1) + '" cy="' + Y(s).toFixed(1) + '" r="7" fill="#1F4E9C" stroke="#fff" stroke-width="2"/></g>';
        });
        var kx = X(CFG.kitchen), ky = Y(CFG.kitchen);
        out += '<g><title>Blue Door Kitchen</title><rect x="' + (kx - 8).toFixed(1) + '" y="' + (ky - 8).toFixed(1) + '" width="16" height="16" fill="#14213D" stroke="#fff" stroke-width="2" transform="rotate(45 ' + kx.toFixed(1) + ' ' + ky.toFixed(1) + ')"/></g>';
        res.top.forEach(function (s) {
          out += '<g class="pt" data-rank="' + s.rank + '"><title>' + esc("#" + s.rank + " " + s.name) + '</title><circle cx="' + X(s).toFixed(1) + '" cy="' + Y(s).toFixed(1) +
            '" r="16" fill="#D9480F" stroke="#fff" stroke-width="3"/><text x="' + X(s).toFixed(1) + '" y="' + (Y(s) + 5).toFixed(1) + '" text-anchor="middle" font-size="15" font-weight="700" fill="#fff">' + s.rank + '</text></g>';
        });
        el.innerHTML = out + "</svg>";
        Array.prototype.forEach.call(el.querySelectorAll(".pt"), function (g) {
          var r = +g.getAttribute("data-rank");
          g.addEventListener("click", function () { highlight(r, true); });
          g.addEventListener("mouseenter", function () { highlight(r, false); });
          g.addEventListener("mouseleave", function () { highlight(null); });
        });
      },
      highlight: function (rank) {
        Array.prototype.forEach.call(el.querySelectorAll(".pt"), function (g) {
          g.classList.toggle("hl", rank !== null && +g.getAttribute("data-rank") === rank);
        });
      },
      focus: function () {}
    };
  }

  // ---------- CSV downloads ----------
  function csvCell(v) { v = v == null ? "" : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  function toCSV(sites) {
    var head = ["Rank", "Fit Score", "Site", "Current Sponsor", "Address", "City", "ZIP", "County",
      "Est. Road Miles to Kitchen", "Miles to Nearest BGCGTC Site", "Other Target Sites within 5 mi", "Kids Enrolled",
      "Sponsor Type", "Meals Today", "Contact", "Phone"]
      .concat(CFG.criteria.map(function (c) { return "Score: " + c.name; }))
      .concat(["Latitude", "Longitude", "Verify Enrollment", "Shared Address", "Location Estimated from ZIP"]);
    var lines = [head.map(csvCell).join(",")];
    sites.forEach(function (s) {
      lines.push([s.rank, s.fit.toFixed(1), s.name, s.sponsor, s.address, s.city, s.zipFull, s.county,
        s.milesToKitchen.toFixed(1), fmt1(s.milesToNearestBgc), s.nearbyTargets, s.enrolled, s.sponsorType, s.meals, s.contact, s.phone]
        .concat(CFG.criteria.map(function (c) { return s.scores[c.key].toFixed(1); }))
        .concat([s.lat.toFixed(5), s.lon.toFixed(5), s.flagVerifyEnrollment ? "Y" : "", s.flagSharedAddress ? "Y" : "", s.coordsEstimated ? "Y" : ""])
        .map(csvCell).join(","));
    });
    return lines.join("\r\n");
  }
  function download(name, text) {
    var a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  $("dl-top").addEventListener("click", function () { if (last) download("blue-door-top-10.csv", toCSV(last.top)); });
  $("dl-all").addEventListener("click", function () { if (last) download("blue-door-full-ranking.csv", toCSV(last.ranked)); });

  // for automated tests
  window.__app = { handleFile: handleFile };
})();
