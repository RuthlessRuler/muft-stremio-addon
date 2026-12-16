/* Muft install page. Reads status.json and catalog.json written by the weekly build. */
(function () {
  "use strict";

  var PAGE_SIZE = 40;
  var BROWSE_SIZE = 12; // rows shown before anyone searches
  var manifestUrl = new URL("manifest.json", location.href).href;

  // ---------- install links ----------
  var field = document.getElementById("manifest-url");
  field.value = manifestUrl;
  document.getElementById("open-stremio").href = manifestUrl.replace(/^https?:\/\//, "stremio://");
  document.getElementById("open-web").href =
    "https://web.stremio.com/#/addons?addon=" + encodeURIComponent(manifestUrl);

  var ticket = document.querySelector(".ticket");
  var copyStatus = document.getElementById("copy-status");
  var stampTimer;

  document.getElementById("copy-link").addEventListener("click", function () {
    copyText(manifestUrl).then(function (ok) {
      if (ok) {
        copyStatus.textContent = "Link copied. Paste it into your app's addon settings.";
        ticket.classList.remove("is-stamped");
        void ticket.offsetWidth; // restart the stamp
        ticket.classList.add("is-stamped");
        clearTimeout(stampTimer);
        stampTimer = setTimeout(function () { ticket.classList.remove("is-stamped"); }, 2600);
      } else {
        field.focus();
        field.select();
        copyStatus.textContent = "Couldn't copy automatically. The link is selected; copy it from the box.";
      }
    });
  });
  field.addEventListener("focus", function () { field.select(); });

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }
  function legacyCopy(text) {
    try {
      field.focus();
      field.select();
      return document.execCommand("copy");
    } catch (e) {
      return false;
    }
  }

  // ---------- theme ----------
  document.querySelector(".theme-toggle").addEventListener("click", function () {
    var root = document.documentElement;
    var current = root.dataset.theme ||
      (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    var next = current === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    try { localStorage.setItem("muft-theme", next); } catch (e) {}
  });

  // ---------- status ----------
  fetch("status.json", { cache: "no-cache" })
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (s) {
      // Headline what plays now; titles on MX not matched yet go in the small print.
      var hasReady = typeof s.readyFilms === "number" && typeof s.readySeries === "number";
      setText("count-films", formatNumber(hasReady ? s.readyFilms : s.films));
      setText("count-series", formatNumber(hasReady ? s.readySeries : s.series));
      var comingSoon = s.films + s.series - (typeof s.ready === "number" ? s.ready : s.films + s.series);
      if (comingSoon > 0) {
        setText("ready", "Plus " + formatNumber(comingSoon) + " more on MX Player, coming soon. ");
      }
      setText("updated", "List updated " + relativeTime(s.updated) + ".");
    })
    .catch(function () {
      setText("updated", "Couldn't load the latest counts. Installing still works.");
    });

  // ---------- catalog search ----------
  var input = document.getElementById("q");
  var langSelect = document.getElementById("lang");
  var resultsEl = document.getElementById("results");
  var countEl = document.getElementById("result-count");
  var moreBtn = document.getElementById("more");
  var kindButtons = Array.prototype.slice.call(document.querySelectorAll(".segmented button"));

  var catalog = null;   // [{title, year, kind, langs[], imdb, tmdb, key}]
  var matches = [];
  var shown = 0;
  var state = { q: "", kind: "", lang: "" };

  // A shared link like /?q=bigil opens with that search filled in.
  try {
    var initialQ = new URLSearchParams(location.search).get("q");
    if (initialQ) { input.value = initialQ; state.q = initialQ; }
  } catch (e) {}

  countEl.textContent = "Loading the list…";
  fetch("catalog.json", { cache: "no-cache" })
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (data) {
      catalog = data.items.map(function (row) {
        return {
          title: row[0], year: row[1], kind: row[2],
          langs: row[3] ? row[3].split("|") : [],
          imdb: row[4], tmdb: row[5],
          ready: row.length < 7 || row[6] === 1,
          key: normalize(row[0])
        };
      });
      fillLanguages();
      run();
    })
    .catch(function () {
      countEl.textContent = "Couldn't load the title list. Try reloading the page.";
    });

  var debounce;
  input.addEventListener("input", function () {
    clearTimeout(debounce);
    debounce = setTimeout(function () { state.q = input.value; run(); }, 120);
  });
  langSelect.addEventListener("change", function () { state.lang = langSelect.value; run(); });
  kindButtons.forEach(function (btn) {
    btn.addEventListener("click", function () {
      kindButtons.forEach(function (b) { b.setAttribute("aria-checked", String(b === btn)); });
      state.kind = btn.dataset.kind;
      run();
    });
  });
  moreBtn.addEventListener("click", function () { render(shown + PAGE_SIZE); });

  function fillLanguages() {
    var counts = {};
    catalog.forEach(function (it) { it.langs.forEach(function (l) { counts[l] = (counts[l] || 0) + 1; }); });
    Object.keys(counts)
      .sort(function (a, b) { return counts[b] - counts[a]; })
      .forEach(function (l) {
        var o = document.createElement("option");
        o.value = l;
        o.textContent = l + " (" + formatNumber(counts[l]) + ")";
        langSelect.appendChild(o);
      });
  }

  function run() {
    if (!catalog) return;
    var q = normalize(state.q);
    matches = catalog.filter(function (it) {
      if (state.kind && it.kind !== state.kind) return false;
      if (state.lang && it.langs.indexOf(state.lang) === -1) return false;
      if (q && it.key.indexOf(q) === -1) return false;
      return true;
    });
    // Playable titles first; within that, titles that start with the query, then alphabetical.
    matches.sort(function (a, b) {
      var ra = a.ready ? 0 : 1, rb = b.ready ? 0 : 1;
      var sa = q && a.key.indexOf(q) === 0 ? 0 : 1, sb = q && b.key.indexOf(q) === 0 ? 0 : 1;
      return ra - rb || sa - sb || a.title.localeCompare(b.title);
    });
    var browsing = !q && !state.kind && !state.lang;
    render(browsing ? BROWSE_SIZE : PAGE_SIZE);
  }

  function render(limit) {
    shown = Math.min(limit, matches.length);
    resultsEl.textContent = "";

    if (!matches.length) {
      var empty = document.createElement("li");
      empty.className = "empty";
      empty.textContent = state.q
        ? "Nothing matches “" + state.q.trim() + "”. It may not be on MX Player's free catalog, or it hasn't been matched yet. The list refreshes weekly."
        : "Nothing matches these filters.";
      resultsEl.appendChild(empty);
      countEl.textContent = "";
      moreBtn.hidden = true;
      return;
    }

    var frag = document.createDocumentFragment();
    for (var i = 0; i < shown; i++) frag.appendChild(row(matches[i]));
    resultsEl.appendChild(frag);

    var readyCount = matches.filter(function (it) { return it.ready; }).length;
    var noun = matches.length === 1 ? " title" : " titles";
    countEl.textContent = (matches.length === catalog.length && !state.q
      ? formatNumber(catalog.length) + " titles on MX Player's free catalog"
      : formatNumber(matches.length) + noun + " found") +
      (readyCount === matches.length ? "" : ", " + formatNumber(readyCount) + " ready to play now");
    moreBtn.hidden = shown >= matches.length;
    if (!moreBtn.hidden) moreBtn.textContent = "Show more (" + formatNumber(matches.length - shown) + " left)";
  }

  function row(it) {
    var li = document.createElement("li");
    li.className = it.ready ? "result" : "result is-pending";

    var title = document.createElement("p");
    title.className = "result-title";
    title.textContent = it.title + " ";
    if (it.year) {
      var y = document.createElement("span");
      y.className = "result-year";
      y.textContent = "(" + it.year + ")";
      title.appendChild(y);
    }

    var meta = document.createElement("p");
    meta.className = "result-meta";
    var kind = document.createElement("span");
    kind.className = "result-kind";
    kind.textContent = it.kind === "s" ? "Series" : "Film";
    meta.appendChild(kind);
    meta.appendChild(document.createTextNode(it.langs.join(", ")));

    var links = document.createElement("p");
    links.className = "result-links";
    if (!it.ready) {
      var soon = document.createElement("span");
      soon.className = "result-soon";
      soon.textContent = "Coming soon";
      links.appendChild(soon);
    } else {
      if (it.imdb) links.appendChild(link("https://www.imdb.com/title/" + it.imdb + "/", "IMDb", it.title));
      if (it.tmdb) links.appendChild(link("https://www.themoviedb.org/" + (it.kind === "s" ? "tv" : "movie") + "/" + it.tmdb, "TMDB", it.title));
    }

    li.appendChild(title);
    li.appendChild(meta);
    li.appendChild(links);
    return li;
  }

  function link(href, text, title) {
    var a = document.createElement("a");
    a.href = href;
    a.textContent = text;
    a.target = "_blank";
    a.rel = "noopener";
    a.setAttribute("aria-label", title + " on " + text);
    return a;
  }

  // ---------- helpers ----------
  function normalize(s) {
    return (s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "");
  }
  function setText(id, text) { document.getElementById(id).textContent = text; }
  function formatNumber(n) { return typeof n === "number" ? n.toLocaleString("en-IN") : "–"; }
  function relativeTime(iso) {
    var then = new Date(iso);
    if (isNaN(then)) return "recently";
    var mins = Math.round((Date.now() - then.getTime()) / 60000);
    if (mins < 2) return "just now";
    if (mins < 60) return mins + " minutes ago";
    var hours = Math.round(mins / 60);
    if (hours < 24) return hours + (hours === 1 ? " hour ago" : " hours ago");
    var days = Math.round(hours / 24);
    if (days < 8) return days + (days === 1 ? " day ago" : " days ago");
    return "on " + then.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  }
})();
