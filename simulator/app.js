(function () {
  "use strict";
  var D = window.REPORT_DATA;
  var MANIFEST = null, BLOCKS_GEO = null, VILLAGES = null;
  var DISTRICT_BY_SLUG = {};
  var blockCache = {};
  var districtBundleCache = {};
  var F = { name: 0, dslug: 1, bslug: 2, cid: 3, clabel: 4, cpop: 5, sid: 6, slabel: 7, spop: 8, kid: 9, klabel: 10, kpop: 11 };

  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
  var fmtUS = function (n) { return Math.round(n).toLocaleString("en-US"); };
  var themeColor = function (name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); };

  function catColor(i) {
    var h = (i * 137.508) % 360;
    return "hsl(" + h.toFixed(1) + " 58% 46%)";
  }

  function seqColor(t) {
    t = Math.max(0, Math.min(1, t));
    var c0 = [247, 231, 231], c1 = [140, 29, 47];
    var r = Math.round(c0[0] + (c1[0] - c0[0]) * t);
    var g = Math.round(c0[1] + (c1[1] - c0[1]) * t);
    var b = Math.round(c0[2] + (c1[2] - c0[2]) * t);
    return "rgb(" + r + "," + g + "," + b + ")";
  }

  // ---------------------------------------------------------------------
  // Hand-rolled SVG map rendering (no charting library - a prior version
  // used Plotly, but Plotly's runtime style injection was silently blocked
  // in the hosting sandbox, leaving the map area blank with no error. This
  // draws plain SVG <path> elements directly, so there's nothing external
  // that can silently fail.)
  // ---------------------------------------------------------------------
  var SVG_NS = "http://www.w3.org/2000/svg";

  function svgEl(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    for (var k in attrs) if (attrs[k] != null) el.setAttribute(k, attrs[k]);
    return el;
  }

  function geomBounds(geoms, acc) {
    acc = acc || { minLon: Infinity, maxLon: -Infinity, minLat: Infinity, maxLat: -Infinity };
    function visitRing(ring) {
      for (var i = 0; i < ring.length; i++) {
        var lon = ring[i][0], lat = ring[i][1];
        if (lon < acc.minLon) acc.minLon = lon;
        if (lon > acc.maxLon) acc.maxLon = lon;
        if (lat < acc.minLat) acc.minLat = lat;
        if (lat > acc.maxLat) acc.maxLat = lat;
      }
    }
    geoms.forEach(function (geom) {
      var polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
      polys.forEach(function (poly) { poly.forEach(visitRing); });
    });
    return acc;
  }

  function makeProjector(bounds, width, height, pad) {
    pad = pad == null ? 12 : pad;
    var lonSpan = Math.max(bounds.maxLon - bounds.minLon, 1e-6);
    var latSpan = Math.max(bounds.maxLat - bounds.minLat, 1e-6);
    var availW = Math.max(width - 2 * pad, 10), availH = Math.max(height - 2 * pad, 10);
    var s = Math.min(availW / lonSpan, availH / latSpan);
    var offX = pad + (availW - s * lonSpan) / 2;
    var offY = pad + (availH - s * latSpan) / 2;
    return function (lon, lat) {
      return [offX + (lon - bounds.minLon) * s, offY + (bounds.maxLat - lat) * s];
    };
  }

  function geomToPathD(geom, project) {
    var polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
    var d = "";
    polys.forEach(function (poly) {
      poly.forEach(function (ring) {
        for (var i = 0; i < ring.length; i++) {
          var p = project(ring[i][0], ring[i][1]);
          d += (i === 0 ? "M" : "L") + p[0].toFixed(2) + "," + p[1].toFixed(2) + " ";
        }
        d += "Z ";
      });
    });
    return d;
  }

  var tooltipEl = null;
  function showTooltip(html, ev) {
    if (!tooltipEl) tooltipEl = document.getElementById("tooltip");
    tooltipEl.innerHTML = html;
    tooltipEl.hidden = false;
    moveTooltip(ev);
  }
  function moveTooltip(ev) {
    if (!tooltipEl || tooltipEl.hidden) return;
    var x = ev.clientX + 14, y = ev.clientY + 14;
    tooltipEl.style.left = Math.min(x, window.innerWidth - 270) + "px";
    tooltipEl.style.top = Math.min(y, window.innerHeight - 60) + "px";
  }
  function hideTooltip() { if (tooltipEl) tooltipEl.hidden = true; }

  // layers: [{features, fillFor(f,i), tooltipFor(f), onClick(f), outline, strokeColor, strokeWidth}]
  function renderMap(containerId, layers, opts) {
    var container = document.getElementById(containerId);
    container.innerHTML = "";
    var width = container.clientWidth || 600;
    var height = (opts && opts.height) || 440;
    var allGeoms = [];
    layers.forEach(function (layer) { layer.features.forEach(function (f) { allGeoms.push(f.geometry); }); });
    if (!allGeoms.length) { container.innerHTML = '<div class="maperror">No shapes to show.</div>'; return; }
    var bounds = (opts && opts.bounds) || geomBounds(allGeoms);
    var project = makeProjector(bounds, width, height, 14);
    var svg = svgEl("svg", { viewBox: "0 0 " + width + " " + height, width: "100%", height: height, role: "img" });
    layers.forEach(function (layer) {
      layer.features.forEach(function (f, i) {
        var path = svgEl("path", {
          d: geomToPathD(f.geometry, project),
          fill: layer.outline ? "none" : layer.fillFor(f, i),
          stroke: layer.outline ? layer.strokeColor : (layer.strokeColor || "rgba(0,0,0,.35)"),
          "stroke-width": layer.outline ? (layer.strokeWidth || 3) : (layer.strokeWidth || 0.7),
          "stroke-linejoin": "round",
          "vector-effect": "non-scaling-stroke"
        });
        if (layer.outline) {
          path.style.pointerEvents = "none";
        } else {
          path.style.cursor = layer.onClick ? "pointer" : "default";
          if (layer.tooltipFor) {
            path.addEventListener("mouseenter", function (ev) { showTooltip(layer.tooltipFor(f), ev); });
            path.addEventListener("mousemove", moveTooltip);
            path.addEventListener("mouseleave", hideTooltip);
          }
          if (layer.onClick) path.addEventListener("click", function () { hideTooltip(); layer.onClick(f); });
        }
        svg.appendChild(path);
      });
    });
    container.appendChild(svg);
    return svg;
  }

  // ---------------------------------------------------------------------
  // State / navigation
  // state: { dslug, bslug, gpid, gpLabel, villageName }
  // ---------------------------------------------------------------------
  var state = { dslug: null, bslug: null, gpid: null, gpLabel: null, villageName: null, exportVariant: "current" };

  function clearVillageResult() {
    var el = document.getElementById("villageResult");
    if (el) el.innerHTML = "";
  }

  function crumbsHTML() {
    var parts = [];
    parts.push(state.dslug ? '<button data-go="state">Bihar</button>' : "<button disabled>Bihar</button>");
    if (state.dslug) {
      var dname = DISTRICT_BY_SLUG[state.dslug].name;
      parts.push('<span class="sep">/</span>');
      parts.push(state.bslug ? '<button data-go="district">' + esc(dname) + "</button>" : "<button disabled>" + esc(dname) + "</button>");
    }
    if (state.bslug) {
      var bmeta = findBlockMeta(state.dslug, state.bslug);
      parts.push('<span class="sep">/</span>');
      parts.push(state.gpid ? '<button data-go="block">' + esc(bmeta ? bmeta.name : state.bslug) + "</button>" : "<button disabled>" + esc(bmeta ? bmeta.name : state.bslug) + "</button>");
    }
    if (state.gpid) {
      parts.push('<span class="sep">/</span>');
      parts.push(state.villageName ? '<button data-go="gp">GP: ' + esc(state.gpLabel || state.gpid) + "</button>" : "<button disabled>GP: " + esc(state.gpLabel || state.gpid) + "</button>");
    }
    if (state.villageName) {
      parts.push('<span class="sep">/</span>');
      parts.push("<button disabled>" + esc(state.villageName) + "</button>");
    }
    return parts.join(" ");
  }

  function renderCrumbs() {
    var el = document.getElementById("crumbs");
    el.innerHTML = crumbsHTML();
    el.querySelectorAll("button[data-go]").forEach(function (b) {
      b.addEventListener("click", function () {
        var level = b.getAttribute("data-go");
        clearVillageResult();
        if (level === "state") { state = { dslug: null, bslug: null, gpid: null, gpLabel: null, villageName: null }; renderStateMap(); }
        else if (level === "district") { state.bslug = null; state.gpid = null; state.gpLabel = null; state.villageName = null; renderDistrictMap(state.dslug); }
        else if (level === "block") { state.gpid = null; state.gpLabel = null; state.villageName = null; renderBlockMap(state.dslug, state.bslug); }
        else if (level === "gp") { state.villageName = null; renderDiff(state.dslug, state.bslug, state.gpid); }
        renderCrumbs(); renderJump();
      });
    });
  }

  function findBlockMeta(dslug, bslug) {
    var dname = DISTRICT_BY_SLUG[dslug] && DISTRICT_BY_SLUG[dslug].name;
    if (!dname || !MANIFEST[dname]) return null;
    var blocks = MANIFEST[dname].blocks;
    for (var i = 0; i < blocks.length; i++) if (blocks[i].slug === bslug) return blocks[i];
    return null;
  }

  // ---------------------------------------------------------------------
  // Jump dropdowns: District -> Block -> Gram Panchayat -> Village
  // (GP and Village lists come from VILLAGES, which is statewide, so they
  // populate even for districts whose block map isn't wired up yet.)
  // ---------------------------------------------------------------------
  function renderJump() {
    var el = document.getElementById("mapJump");
    var distNames = Object.keys(MANIFEST).sort();
    var dHTML = '<option value="">District&hellip;</option>' + distNames.map(function (n) {
      return '<option value="' + esc(MANIFEST[n].slug) + '"' + (state.dslug === MANIFEST[n].slug ? " selected" : "") + ">" + esc(n) + "</option>";
    }).join("");

    var blocks = state.dslug ? MANIFEST[DISTRICT_BY_SLUG[state.dslug].name].blocks : [];
    var bHTML = '<option value="">Block&hellip;</option>' + blocks.map(function (b) {
      return '<option value="' + esc(b.slug) + '"' + (state.bslug === b.slug ? " selected" : "") + ">" + esc(b.name) + "</option>";
    }).join("");

    var gpRows = [];
    if (state.dslug && state.bslug) {
      var seenGP = {};
      VILLAGES.forEach(function (v) {
        if (v[F.dslug] === state.dslug && v[F.bslug] === state.bslug && !seenGP[v[F.cid]]) { seenGP[v[F.cid]] = 1; gpRows.push(v); }
      });
      gpRows.sort(function (a, b) { return a[F.clabel].localeCompare(b[F.clabel]); });
    }
    var gHTML = '<option value="">Gram Panchayat&hellip;</option>' + gpRows.map(function (r) {
      return '<option value="' + esc(r[F.cid]) + '"' + (state.gpid === r[F.cid] ? " selected" : "") + ">" + esc(r[F.clabel]) + "</option>";
    }).join("");

    var villageRows = [];
    if (state.dslug && state.bslug && state.gpid) {
      villageRows = VILLAGES.filter(function (v) { return v[F.dslug] === state.dslug && v[F.bslug] === state.bslug && v[F.cid] === state.gpid; });
      villageRows.sort(function (a, b) { return a[F.name].localeCompare(b[F.name]); });
    }
    var vHTML = '<option value="">Village&hellip;</option>' + villageRows.map(function (r, i) {
      return '<option value="' + i + '"' + (state.villageName === r[F.name] ? " selected" : "") + ">" + esc(r[F.name]) + "</option>";
    }).join("");

    el.innerHTML =
      '<select class="ve-select" id="jumpDist">' + dHTML + "</select>" +
      '<select class="ve-select" id="jumpBlock"' + (state.dslug ? "" : " disabled") + ">" + bHTML + "</select>" +
      '<select class="ve-select" id="jumpGP"' + (state.bslug ? "" : " disabled") + ">" + gHTML + "</select>" +
      '<select class="ve-select" id="jumpVillage"' + (state.gpid ? "" : " disabled") + ">" + vHTML + "</select>";

    document.getElementById("jumpDist").addEventListener("change", function (e) {
      var slug = e.target.value;
      clearVillageResult();
      if (!slug) { state = { dslug: null, bslug: null, gpid: null, gpLabel: null, villageName: null }; renderStateMap(); renderCrumbs(); renderJump(); return; }
      state = { dslug: slug, bslug: null, gpid: null, gpLabel: null, villageName: null };
      renderDistrictMap(slug); renderCrumbs(); renderJump();
    });

    document.getElementById("jumpBlock").addEventListener("change", function (e) {
      var slug = e.target.value;
      clearVillageResult();
      state.bslug = slug || null; state.gpid = null; state.gpLabel = null; state.villageName = null;
      if (slug) { renderBlockMap(state.dslug, slug); } else { clearDiff(); clearNotice(); }
      renderCrumbs(); renderJump();
    });

    document.getElementById("jumpGP").addEventListener("change", function (e) {
      var cid = e.target.value;
      clearVillageResult();
      state.gpid = cid || null;
      var row = gpRows.find(function (r) { return r[F.cid] === cid; });
      state.gpLabel = row ? row[F.clabel] : null;
      state.villageName = null;
      if (cid) renderDiff(state.dslug, state.bslug, cid);
      else clearDiff();
      renderCrumbs(); renderJump();
    });

    document.getElementById("jumpVillage").addEventListener("change", function (e) {
      var idx = e.target.value;
      if (idx === "") return;
      var row = villageRows[+idx];
      if (row) renderVillageResult(row);
    });
  }

  // ---------------------------------------------------------------------
  // Level 1: statewide district map
  // ---------------------------------------------------------------------
  function clearDiff() {
    var dw = document.getElementById("diffWrap");
    dw.hidden = true; dw.innerHTML = "";
  }
  function clearNotice() {
    var n = document.getElementById("mapNotice");
    n.hidden = true; n.textContent = "";
  }
  function showNotice(msg) {
    var n = document.getElementById("mapNotice");
    n.hidden = false; n.textContent = msg;
  }

  function renderStateMap() {
    clearDiff(); clearNotice();
    document.getElementById("mapHint").textContent = "Bihar \u00B7 click a district";
    var byName = {}; D.districts.forEach(function (r) { byName[r.district] = r; });
    renderMap("mapplot", [{
      features: D.geo_districts.features,
      fillFor: function () { return themeColor("--accent-soft") || "rgba(140,29,47,.18)"; },
      strokeColor: themeColor("--ink") || "#231b1d",
      tooltipFor: function (f) {
        var r = byName[f.id];
        return r ? "<b>" + esc(f.id) + "</b><br>" + fmtUS(r.cur_n) + " current GPs \u2192 " + fmtUS(r.strict_n) + " strict / " + fmtUS(r.closest_n) + " closest" : esc(f.id);
      },
      onClick: function (f) {
        var slug = MANIFEST[f.id] && MANIFEST[f.id].slug;
        if (!slug) return;
        state = { dslug: slug, bslug: null, gpid: null, gpLabel: null, villageName: null };
        renderDistrictMap(slug); renderCrumbs(); renderJump();
      }
    }]);
  }

  // ---------------------------------------------------------------------
  // Level 2: district -> blocks
  // ---------------------------------------------------------------------
  function renderDistrictMap(dslug) {
    clearDiff(); clearNotice();
    var dname = DISTRICT_BY_SLUG[dslug].name;
    document.getElementById("mapHint").textContent = dname + " \u00B7 click a block";
    var feats = BLOCKS_GEO.features.filter(function (f) { return f.properties.dslug === dslug; });
    var manifestBlocks = MANIFEST[dname].blocks;
    var nBySlug = {}; manifestBlocks.forEach(function (b) { nBySlug[b.slug] = b; });
    renderMap("mapplot", [{
      features: feats,
      fillFor: function () { return themeColor("--accent-soft") || "rgba(140,29,47,.18)"; },
      strokeColor: themeColor("--ink") || "#231b1d",
      tooltipFor: function (f) {
        var meta = nBySlug[f.properties.bslug];
        return meta ? "<b>" + esc(f.properties.subdistrict_name) + "</b><br>" + fmtUS(meta.n.current) + " current \u2192 " + fmtUS(meta.n.strict) + " strict / " + fmtUS(meta.n.closest) + " closest" : esc(f.properties.subdistrict_name);
      },
      onClick: function (f) {
        state.bslug = f.properties.bslug; state.gpid = null; state.gpLabel = null; state.villageName = null;
        clearVillageResult();
        renderBlockMap(dslug, f.properties.bslug);
        renderCrumbs(); renderJump();
      }
    }]);
  }

  // ---------------------------------------------------------------------
  // Level 3: block -> current GPs
  // ---------------------------------------------------------------------
  function fetchBlock(dslug, bslug) {
    var key = dslug + "__" + bslug;
    if (blockCache[key]) return Promise.resolve(blockCache[key]);
    if (districtBundleCache[dslug]) {
      return districtBundleCache[dslug].then(function (bundle) {
        var j = bundle[bslug];
        if (!j) throw new Error("blocks_bundle/" + dslug + ".json has no entry for " + bslug);
        blockCache[key] = j;
        return j;
      });
    }
    var p = fetch("blocks_bundle/" + dslug + ".json").then(function (r) {
      if (!r.ok) throw new Error("blocks_bundle/" + dslug + ".json " + r.status);
      return r.json();
    });
    districtBundleCache[dslug] = p;
    return p.then(function (bundle) {
      var j = bundle[bslug];
      if (!j) throw new Error("blocks_bundle/" + dslug + ".json has no entry for " + bslug);
      blockCache[key] = j;
      return j;
    });
  }

  function renderBlockMap(dslug, bslug) {
    clearDiff(); clearNotice();
    var bmeta = findBlockMeta(dslug, bslug);
    document.getElementById("mapHint").textContent = (bmeta ? bmeta.name : bslug) + " \u00B7 current GPs \u00B7 click one";
    fetchBlock(dslug, bslug).then(function (data) {
      var feats = data.current.features;
      var pops = feats.map(function (f) { return f.properties.pop; });
      var minP = Math.min.apply(null, pops), maxP = Math.max.apply(null, pops);
      renderMap("mapplot", [{
        features: feats,
        fillFor: function (f) { var t = maxP > minP ? (f.properties.pop - minP) / (maxP - minP) : 0.5; return seqColor(t); },
        strokeColor: themeColor("--surface") || "#fff",
        tooltipFor: function (f) { return "<b>" + esc(f.properties.label) + "</b><br>" + fmtUS(f.properties.pop) + " people"; },
        onClick: function (f) {
          state.gpid = f.id; state.gpLabel = f.properties.label; state.villageName = null;
          clearVillageResult();
          renderDiff(dslug, bslug, f.id); renderCrumbs(); renderJump();
        }
      }]);
    }).catch(function (e) {
      console.error("[gp-site] renderBlockMap failed:", e);
      document.getElementById("mapplot").innerHTML = '<div class="maperror">Could not load this block\'s map: ' + esc(e.message) + "</div>";
    });
  }

  // ---------------------------------------------------------------------
  // Level 4: diff view (two panels: strict | closest)
  // ---------------------------------------------------------------------
  function renderDiff(dslug, bslug, cid) {
    fetchBlock(dslug, bslug).then(function (data) {
      var selected = data.current.features.find(function (f) { return f.id === cid; });
      if (!selected) return;
      var subset = VILLAGES.filter(function (v) { return v[1] === dslug && v[2] === bslug && v[3] === cid; });
      var stricts = Array.from(new Set(subset.map(function (v) { return v[6]; })));
      var closests = Array.from(new Set(subset.map(function (v) { return v[9]; })));
      var stFeats = data.strict.features.filter(function (f) { return stricts.indexOf(f.id) !== -1; });
      var clFeats = data.closest.features.filter(function (f) { return closests.indexOf(f.id) !== -1; });
      var villageFeats = (data.villages && data.villages.features) || [];
      var stVillages = villageFeats.filter(function (v) { return stricts.indexOf(v.properties.s) !== -1; });
      var clVillages = villageFeats.filter(function (v) { return closests.indexOf(v.properties.k) !== -1; });

      var dw = document.getElementById("diffWrap");
      dw.hidden = false;
      dw.innerHTML =
        "<h4>" + esc(selected.properties.label) + "</h4>" +
        '<p class="note">The bold outline is the current GP you selected (' + fmtUS(selected.properties.pop) + " people, " + subset.length + " villages). Each colored shape is a proposed GP that includes at least one of its villages, shown at its full size even where that extends beyond the original GP's boundary. Thin lines mark the individual villages within each proposed GP.</p>" +
        '<div class="diffpanels">' +
        '<div class="diffpanel"><h5>Strict</h5><div class="diffplot" id="diffStrict"></div><div class="legend" id="legStrict"></div></div>' +
        '<div class="diffpanel"><h5>Closest</h5><div class="diffplot" id="diffClosest"></div><div class="legend" id="legClosest"></div></div>' +
        "</div>";

      // Shared bounds across both panels (plus the outline), so equal real-world
      // distances render at the same scale in each panel, letting the sizes be
      // compared directly rather than each panel independently zooming to fit.
      var sharedBounds = geomBounds([selected.geometry]);
      geomBounds(stFeats.map(function (f) { return f.geometry; }), sharedBounds);
      geomBounds(clFeats.map(function (f) { return f.geometry; }), sharedBounds);

      drawDiffPanel("diffStrict", "legStrict", selected, stFeats, stVillages, "s", sharedBounds);
      drawDiffPanel("diffClosest", "legClosest", selected, clFeats, clVillages, "k", sharedBounds);
    }).catch(function (e) {
      console.error("[gp-site] renderDiff failed:", e);
    });
  }

  function drawDiffPanel(plotId, legId, outlineFeature, destFeats, villageFeats, variantKey, bounds) {
    var colorIndex = {};
    destFeats.forEach(function (f, i) { colorIndex[f.id] = i; });
    var destLabel = {};
    destFeats.forEach(function (f) { destLabel[f.id] = f.properties.label; });

    var layers = [{
      features: destFeats,
      fillFor: function (f, i) { return catColor(i); },
      strokeColor: themeColor("--surface") || "#fff",
      tooltipFor: function (f) { return "<b>" + esc(f.properties.label) + "</b><br>" + fmtUS(f.properties.pop) + " people"; }
    }];
    if (villageFeats && villageFeats.length) {
      // Thin internal lines marking each village within a proposed GP - same
      // fill color as its GP (drawn over the GP layer, so color never
      // changes, only the village-level divisions become visible).
      layers.push({
        features: villageFeats,
        fillFor: function (f) { return catColor(colorIndex[f.properties[variantKey]]); },
        strokeColor: "rgba(0,0,0,.5)",
        strokeWidth: 1.1,
        tooltipFor: function (f) {
          var destId = f.properties[variantKey];
          return "<b>" + esc(f.properties.name) + "</b><br>" + fmtUS(f.properties.pop) + " people<br><span style=\"opacity:.75\">" + esc(destLabel[destId] || "") + "</span>";
        }
      });
    }
    layers.push({ features: [outlineFeature], outline: true, strokeColor: themeColor("--ink") || "#231b1d", strokeWidth: 3.5 });

    renderMap(plotId, layers, { height: 300, bounds: bounds });
    document.getElementById(legId).innerHTML = destFeats.map(function (f, i) {
      return '<span><i style="background:' + catColor(i) + '"></i>' + esc(f.properties.label) + " \u00B7 " + fmtUS(f.properties.pop) + "</span>";
    }).join("");
  }

  // ---------------------------------------------------------------------
  // Village result (reached via search, or via the Village dropdown)
  // ---------------------------------------------------------------------
  function renderVillageResult(row) {
    state = {
      dslug: row[F.dslug], bslug: row[F.bslug], gpid: row[F.cid], gpLabel: row[F.clabel],
      villageName: row[F.name]
    };
    var dname = DISTRICT_BY_SLUG[row[F.dslug]] ? DISTRICT_BY_SLUG[row[F.dslug]].name : row[F.dslug];
    var bmeta = findBlockMeta(row[F.dslug], row[F.bslug]);
    var html = '<div class="rule-box"><h4>' + esc(row[F.name]) + "</h4>" +
      '<p style="margin:.2rem 0;color:var(--ink-2);font-size:.9rem">' + esc(dname) + " \u00B7 " + esc(bmeta ? bmeta.name : row[F.bslug]) + "</p>" +
      '<div class="glance" style="border:none;padding:.6rem 0 0">' +
      '<div class="stat"><b>' + fmtUS(row[F.cpop]) + "</b><span>Current: " + esc(row[F.clabel]) + "</span></div>" +
      '<div class="stat"><b>' + fmtUS(row[F.spop]) + "</b><span>Strict: " + esc(row[F.slabel]) + "</span></div>" +
      '<div class="stat"><b>' + fmtUS(row[F.kpop]) + "</b><span>Closest: " + esc(row[F.klabel]) + "</span></div>" +
      "</div></div>";
    document.getElementById("villageResult").innerHTML = html;

    renderDistrictMap(row[F.dslug]);
    renderBlockMap(row[F.dslug], row[F.bslug]);
    renderDiff(row[F.dslug], row[F.bslug], row[F.cid]);
    renderCrumbs(); renderJump();
    document.getElementById("map-section").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function setupSearch() {
    var input = document.getElementById("veInput");
    var suggest = document.getElementById("veSuggest");
    input.addEventListener("input", function () {
      var q = input.value.trim().toLowerCase();
      if (q.length < 2) { suggest.hidden = true; suggest.innerHTML = ""; return; }
      var matches = [];
      for (var i = 0; i < VILLAGES.length && matches.length < 15; i++) {
        if (VILLAGES[i][F.name].toLowerCase().indexOf(q) === 0) matches.push(VILLAGES[i]);
      }
      if (!matches.length) for (var j = 0; j < VILLAGES.length && matches.length < 15; j++) {
        if (VILLAGES[j][F.name].toLowerCase().indexOf(q) !== -1) matches.push(VILLAGES[j]);
      }
      if (!matches.length) { suggest.hidden = true; suggest.innerHTML = ""; return; }
      suggest.hidden = false;
      suggest.innerHTML = matches.map(function (m, idx) {
        var dname = DISTRICT_BY_SLUG[m[F.dslug]] ? DISTRICT_BY_SLUG[m[F.dslug]].name : m[F.dslug];
        var bmeta = findBlockMeta(m[F.dslug], m[F.bslug]);
        return '<div class="ve-suggest-item" data-idx="' + idx + '">' + esc(m[F.name]) + '<span style="color:var(--muted);font-size:.82rem"> \u00B7 ' + esc(dname) + " / " + esc(bmeta ? bmeta.name : m[F.bslug]) + "</span></div>";
      }).join("");
      suggest.querySelectorAll(".ve-suggest-item").forEach(function (elx) {
        elx.addEventListener("click", function () {
          var m = matches[+elx.getAttribute("data-idx")];
          input.value = m[F.name]; suggest.hidden = true;
          renderVillageResult(m);
        });
      });
    });
  }

  function renderStatTiles() {
    var groups = [
      { label: "Count of GPs", cells: [["Current", fmtUS(7917)], ["Strict", fmtUS(9882)], ["Closest", fmtUS(11236)]] },
      { label: "Average population per GP", cells: [["Current", fmtUS(11664)], ["Strict", fmtUS(9344)], ["Closest", fmtUS(8218)]] }
    ];
    document.getElementById("statTiles").innerHTML = '<div class="stat-groups">' + groups.map(function (g) {
      return '<div class="stat-group"><h4>' + esc(g.label) + '</h4><div class="stat-row">' +
        g.cells.map(function (c) {
          return '<div class="stat-cell ' + c[0].toLowerCase() + '"><b>' + c[1] + "</b><span>" + esc(c[0]) + "</span></div>";
        }).join("") + "</div></div>";
    }).join("") + "</div>";
  }

  // ---------------------------------------------------------------------
  // GP-level data export (CSV / Excel)
  // ---------------------------------------------------------------------
  var exportCache = {};

  function browserSave(filename, data) {
    var blob = data instanceof Blob ? data : new Blob([data], { type: "text/csv;charset=utf-8;" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = filename; a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function fetchExportData(variant) {
    if (exportCache[variant]) return exportCache[variant];
    var p = fetch("export/" + variant + ".json").then(function (r) {
      if (!r.ok) throw new Error("export/" + variant + ".json " + r.status);
      return r.json();
    });
    exportCache[variant] = p;
    return p;
  }

  function exportToRows(data) {
    var header = data.hasUgp ? ["GP", "UGP Code", "District", "Block", "Population"] : ["GP", "District", "Block", "Population"];
    for (var i = 1; i <= data.maxVillages; i++) { header.push("Village " + i + " Name", "Village " + i + " ID"); }
    var rows = [header];
    data.rows.forEach(function (r) {
      var row = data.hasUgp ? [r.gp, r.ugp, r.district, r.block, r.pop] : [r.gp, r.district, r.block, r.pop];
      for (var i = 0; i < data.maxVillages; i++) {
        var v = r.villages[i];
        row.push(v ? v.name : "", v ? v.id : "");
      }
      rows.push(row);
    });
    return rows;
  }

  function csvEscape(field) {
    var s = field === null || field === undefined ? "" : String(field);
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function toCSV(rows) {
    return rows.map(function (row) { return row.map(csvEscape).join(","); }).join("\r\n");
  }

  var EXPORT_VARIANT_LABEL = { current: "Original", strict: "Strict", closest: "Closest" };

  function buildExportFile(variant) {
    if (variant === "all") {
      return Promise.all(["current", "strict", "closest"].map(fetchExportData)).then(function (all) {
        var wb = XLSX.utils.book_new();
        ["current", "strict", "closest"].forEach(function (v, i) {
          var ws = XLSX.utils.aoa_to_sheet(exportToRows(all[i]));
          XLSX.utils.book_append_sheet(wb, ws, EXPORT_VARIANT_LABEL[v]);
        });
        var buf = XLSX.write(wb, { bookType: "xlsx", type: "array" });
        var blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
        return { filename: "bihar_gp_boundaries_all_variants.xlsx", data: blob };
      });
    }
    return fetchExportData(variant).then(function (data) {
      return { filename: "bihar_gp_boundaries_" + variant + ".csv", data: toCSV(exportToRows(data)) };
    });
  }

  function setExportNotice(text) {
    var notice = document.getElementById("exportNotice");
    if (!notice) return;
    notice.hidden = !text;
    notice.textContent = text || "";
  }

  function doExport() {
    var btn = document.getElementById("exportBtn");
    var variant = state.exportVariant || "current";
    setExportNotice("");
    var origLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Preparing…";
    buildExportFile(variant).then(function (file) {
      browserSave(file.filename, file.data);
      setExportNotice("Saved " + file.filename + ".");
    }).catch(function (e) {
      setExportNotice("Could not prepare the download: " + (e && e.message ? e.message : e));
    }).then(function () {
      btn.disabled = false;
      btn.textContent = origLabel;
    });
  }

  function setupExport() {
    var group = document.getElementById("exportVariantGroup");
    var btn = document.getElementById("exportBtn");
    if (!group || !btn) return;
    group.querySelectorAll("button").forEach(function (b) {
      b.addEventListener("click", function () {
        group.querySelectorAll("button").forEach(function (x) { x.classList.remove("on"); });
        b.classList.add("on");
        state.exportVariant = b.getAttribute("data-variant");
        btn.textContent = state.exportVariant === "all" ? "Download Excel (.xlsx)" : "Download CSV";
        setExportNotice("");
      });
    });
    btn.addEventListener("click", doExport);
  }

  // ---------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------
  function step(label, fn) {
    try { fn(); }
    catch (e) {
      console.error("[gp-site] " + label + " failed:", e);
      var mp = document.getElementById("mapplot");
      if (mp && !mp.parentElement.querySelector(".maperror")) {
        var box = document.createElement("div");
        box.className = "maperror";
        box.textContent = "Something went wrong (" + label + "): " + (e && e.message ? e.message : e) + ". Check the browser console for details.";
        mp.parentElement.insertBefore(box, mp);
      }
    }
  }

  Promise.all([
    fetch("manifest.json").then(function (r) { if (!r.ok) throw new Error("manifest.json " + r.status); return r.json(); }),
    fetch("blocks_geo.json").then(function (r) { if (!r.ok) throw new Error("blocks_geo.json " + r.status); return r.json(); }),
    fetch("villages_index.json").then(function (r) { if (!r.ok) throw new Error("villages_index.json " + r.status); return r.json(); })
  ]).then(function (res) {
    MANIFEST = res[0]; BLOCKS_GEO = res[1]; VILLAGES = res[2];
    Object.keys(MANIFEST).forEach(function (name) { DISTRICT_BY_SLUG[MANIFEST[name].slug] = { name: name }; });
    step("stat tiles", renderStatTiles);
    step("map", renderStateMap);
    step("breadcrumbs", renderCrumbs);
    step("jump menu", renderJump);
    step("village search", setupSearch);
    step("export controls", setupExport);
  }).catch(function (e) {
    console.error("[gp-site] data load failed:", e);
    var mp = document.getElementById("mapplot");
    if (mp) mp.innerHTML = '<div class="maperror">Could not load map data: ' + esc(e && e.message ? e.message : String(e)) + "</div>";
  });
})();
