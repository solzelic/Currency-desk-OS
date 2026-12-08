/* CurrencyDesk status page. Reads one file, summary.json, and draws it.
   Everything that comes from that file is written with textContent,
   never as HTML. */
(function () {
  "use strict";
  var config = window.STATUS_CONFIG || {};
  var HEADLINE = {
    up: "All systems working",
    degraded: "Working, but slower than usual",
    partial: "Part of CurrencyDesk is down",
    down: "CurrencyDesk is down",
    unknown: "No checks to show yet",
  };
  var PILL = { up: "Working", degraded: "Slow", down: "Down", unknown: "Not reported yet" };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function dayKey(date) { return date.toISOString().slice(0, 10); }
  function sayDay(key) {
    return new Date(key + "T00:00:00Z").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  }
  function sayMoment(iso) {
    return new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  }
  function sayAgo(iso) {
    var minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (minutes < 1) return "just now";
    if (minutes === 1) return "1 minute ago";
    if (minutes < 60) return minutes + " minutes ago";
    var hours = Math.round(minutes / 60);
    return hours === 1 ? "1 hour ago" : hours + " hours ago";
  }
  function sayLength(startIso, endIso) {
    var minutes = Math.max(1, Math.round((Date.parse(endIso) - Date.parse(startIso)) / 60000));
    if (minutes < 60) return minutes + (minutes === 1 ? " minute" : " minutes");
    var hours = Math.floor(minutes / 60), rest = minutes % 60;
    return hours + (hours === 1 ? " hour" : " hours") + (rest ? " " + rest + " min" : "");
  }

  /* One day of one component: "up", "part", "down" or "none". */
  function dayState(tally) {
    if (!tally) return "none";
    var counted = tally.ok + tally.slow + tally.fail;
    if (counted === 0) return "none";
    if (tally.fail === 0) return "up";
    return tally.fail / counted >= 0.05 ? "down" : "part";
  }
  function dayWords(key, tally) {
    var state = dayState(tally);
    if (state === "none") return sayDay(key) + ": not checked";
    var counted = tally.ok + tally.slow + tally.fail;
    if (state === "up") return sayDay(key) + ": working, " + counted + " checks";
    return sayDay(key) + ": " + tally.fail + " of " + counted + " checks failed";
  }

  function drawBanner(summary, stale) {
    var banner = document.getElementById("banner");
    var state = stale ? "unknown" : (summary.overall || "unknown");
    banner.className = "banner is-" + state;
    document.getElementById("headline").textContent = stale ? "The check has stopped reporting" : HEADLINE[state];
    document.getElementById("checked").textContent = summary.updated
      ? "Last checked " + sayAgo(summary.updated) + (stale ? ". What is below may be out of date." : ".")
      : "The first check has not run yet.";
    document.title = (stale ? "Status unknown" : HEADLINE[state]) + " · CurrencyDesk status";
  }

  function drawGroups(summary) {
    var host = document.getElementById("groups");
    host.textContent = "";
    var shown = window.matchMedia("(max-width: 560px)").matches ? Math.min(45, config.days || 90) : (config.days || 90);
    var keys = [];
    for (var back = shown - 1; back >= 0; back--) keys.push(dayKey(new Date(Date.now() - back * 86400000)));
    document.getElementById("h-now").textContent = "Right now, and the last " + shown + " days";

    var groups = [];
    (summary.order || []).forEach(function (id) {
      var meta = (summary.names || {})[id] || { name: id, group: "" };
      var group = groups.filter(function (g) { return g.name === meta.group; })[0];
      if (!group) { group = { name: meta.group, ids: [] }; groups.push(group); }
      group.ids.push(id);
    });

    groups.forEach(function (group) {
      var box = el("div", "group");
      box.appendChild(el("h3", "", group.name));
      group.ids.forEach(function (id) {
        var meta = summary.names[id];
        var now = (summary.components || {})[id] || { status: "unknown" };
        var row = el("div", "row");
        var head = el("div", "row-head");
        var name = el("div", "row-name", meta.name);
        if (meta.about) name.appendChild(el("span", "row-about", meta.about));
        head.appendChild(name);
        head.appendChild(el("span", "pill is-" + now.status, PILL[now.status] || now.status));
        row.appendChild(head);

        var ok = 0, fail = 0;
        var bars = el("div", "bars");
        bars.setAttribute("role", "img");
        keys.forEach(function (key) {
          var tally = (summary.days[key] || {})[id];
          var bar = el("i", "d-" + dayState(tally));
          bar.title = dayWords(key, tally);
          bars.appendChild(bar);
          if (tally) { ok += tally.ok + tally.slow; fail += tally.fail; }
        });
        var uptime = ok + fail > 0 ? (100 * ok / (ok + fail)) : null;
        var uptimeWords = uptime === null ? "No checks yet" : (uptime === 100 ? "100" : uptime.toFixed(2)) + "% of checks answered";
        bars.setAttribute("aria-label", meta.name + ", last " + shown + " days: " + uptimeWords);
        row.appendChild(bars);

        var foot = el("div", "row-foot");
        foot.appendChild(el("span", "", shown + " days ago"));
        foot.appendChild(el("span", "", uptimeWords));
        foot.appendChild(el("span", "", "Today"));
        row.appendChild(foot);
        box.appendChild(row);
      });
      host.appendChild(box);
    });
    if (!groups.length) host.appendChild(el("p", "quiet", "No checks to show yet."));
  }

  function drawIncidents(summary) {
    var host = document.getElementById("incidents");
    host.textContent = "";
    var since = Date.now() - 30 * 86400000;
    var list = (summary.incidents || []).filter(function (i) { return Date.parse(i.start) >= since; });
    if (!list.length) { host.appendChild(el("p", "quiet", "No incidents in the last 30 days.")); return; }
    list.forEach(function (incident) {
      var meta = (summary.names || {})[incident.component] || { name: incident.component };
      var box = el("article", "incident" + (incident.end ? "" : " is-open"));
      box.appendChild(el("h3", "", meta.name + (incident.end ? " was down for " + sayLength(incident.start, incident.end) : " is down")));
      box.appendChild(el("p", "when", incident.end
        ? sayMoment(incident.start) + " to " + sayMoment(incident.end)
        : "Since " + sayMoment(incident.start) + ". We are checking every five minutes."));
      box.appendChild(el("p", "", incident.failedChecks + " failed " + (incident.failedChecks === 1 ? "check" : "checks") + (incident.lastError ? ". Last answer: " + incident.lastError : "")));
      host.appendChild(box);
    });
  }

  function draw(summary) {
    var stale = !!summary.updated && (Date.now() - Date.parse(summary.updated)) > (config.staleMinutes || 30) * 60000;
    drawBanner(summary, stale);
    drawGroups(summary);
    drawIncidents(summary);
  }

  function load() {
    var url = config.dataUrl + (config.dataUrl.indexOf("?") < 0 ? "?" : "&") + "t=" + Math.floor(Date.now() / 60000);
    fetch(url, { cache: "no-store" })
      .then(function (response) { if (!response.ok) throw new Error("HTTP " + response.status); return response.json(); })
      .then(draw)
      .catch(function () {
        document.getElementById("banner").className = "banner is-unknown";
        document.getElementById("headline").textContent = "The status could not be read";
        document.getElementById("checked").textContent = "This page could not load its data. Try again in a few minutes.";
      });
  }

  load();
  setInterval(load, (config.refreshSeconds || 120) * 1000);
})();
