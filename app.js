const STORAGE_KEY = "responseboard-lite-live-state-v1";

const scenarioMeta = {
  flood: {
    title: "US Flood Response",
    subtitle: "National view of active flood, flash flood, storm surge, river, shelter, and rescue priorities.",
    center: "United States",
    mapCenter: [39.5, -98.35],
    span: [25, 58],
    zoom: 4
  },
  wildfire: {
    title: "US Wildfire Response",
    subtitle: "National view of wildfire, red flag, smoke, evacuation, shelter, and resource priorities.",
    center: "United States",
    mapCenter: [39.5, -98.35],
    span: [25, 58],
    zoom: 4
  },
  tornado: {
    title: "US Tornado Response",
    subtitle: "National view of tornado warnings, damage paths, search, power, road, and medical priorities.",
    center: "United States",
    mapCenter: [39.5, -98.35],
    span: [25, 58],
    zoom: 4
  }
};

let activeScenario = "flood";
let state = loadState();
let map;
let incidentLayer;
let resourceLayer;
let roadLayer;
let hazardLayer;
let realtimeTimer;
let statusClockTimer;
let realtimeEnabled = false;
let feedRefreshInProgress = false;
let lastUpdatedAt = null;
let liveSequence = 1;

const elements = {
  scenarioTitle: document.querySelector("#scenarioTitle"),
  mapSubtitle: document.querySelector("#mapSubtitle"),
  priorityList: document.querySelector("#priorityList"),
  evidenceRows: document.querySelector("#evidenceRows"),
  resourceList: document.querySelector("#resourceList"),
  resourceInsights: document.querySelector("#resourceInsights"),
  realMap: document.querySelector("#realMap"),
  mapFallback: document.querySelector("#mapFallback"),
  searchInput: document.querySelector("#searchInput"),
  statusFilter: document.querySelector("#statusFilter"),
  minScore: document.querySelector("#minScore"),
  minScoreValue: document.querySelector("#minScoreValue"),
  reportText: document.querySelector("#reportText"),
  reportType: document.querySelector("#reportType"),
  reportSeverity: document.querySelector("#reportSeverity"),
  realtimeToggle: document.querySelector("#realtimeToggle"),
  liveStatus: document.querySelector("#liveStatus"),
  liveWeatherBtn: document.querySelector("#liveWeatherBtn"),
  metricLive: document.querySelector("#metricLive"),
  metricUpdated: document.querySelector("#metricUpdated"),
  dialog: document.querySelector("#incidentDialog"),
  dialogTitle: document.querySelector("#dialogTitle"),
  dialogBody: document.querySelector("#dialogBody")
};

document.querySelectorAll("[data-scenario]").forEach((button) => {
  button.addEventListener("click", () => {
    activeScenario = button.dataset.scenario;
    document.querySelectorAll("[data-scenario]").forEach((item) => item.classList.toggle("active", item === button));
    render();
    refreshLiveFeeds();
  });
});

elements.searchInput.addEventListener("input", render);
elements.statusFilter.addEventListener("change", render);
elements.minScore.addEventListener("input", () => {
  elements.minScoreValue.textContent = elements.minScore.value;
  render();
});

document.querySelector("#addReportBtn").addEventListener("click", addFieldReport);
document.querySelector("#resetBtn").addEventListener("click", resetState);
document.querySelector("#snapshotBtn").addEventListener("click", exportSnapshot);
document.querySelector("#closeDialogBtn").addEventListener("click", () => elements.dialog.close());
elements.realtimeToggle.addEventListener("change", toggleRealtime);
elements.liveWeatherBtn.addEventListener("click", pullWeatherAlerts);

function loadState() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      return mergeMissingScenarios(parsed);
    } catch {
      localStorage.removeItem(STORAGE_KEY);
    }
  }

  return createLiveState();
}

function mergeMissingScenarios(savedState) {
  const merged = createLiveState();
  Object.keys(savedState || {}).forEach((key) => {
    if (merged[key]) merged[key] = savedState[key];
  });
  return merged;
}

function createLiveState() {
  return {
    flood: emptyScenario(),
    wildfire: emptyScenario(),
    tornado: emptyScenario()
  };
}

function emptyScenario() {
  return {
    incidents: [],
    resources: [],
    roads: [],
    shelter: { used: 0, total: 0 },
    teams: { total: 0, assigned: 0 },
    sourceStatus: {
      nws: "waiting",
      eonet: "waiting",
      osm: "connected"
    }
  };
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function resetState() {
  state = createLiveState();
  localStorage.removeItem(STORAGE_KEY);
  liveSequence = 1;
  lastUpdatedAt = null;
  render();
  refreshLiveFeeds();
}

function getScenario() {
  return state[activeScenario];
}

function scoreIncident(incident) {
  const parts = scoreParts(incident);
  return Math.max(1, Math.min(100, Math.round(Object.values(parts).reduce((sum, value) => sum + value, 0))));
}

function scoreParts(incident) {
  if (incident.source === "National Weather Service") {
    const alert = incident.alertMeta || {};
    const text = `${incident.title || ""} ${incident.summary || ""}`.toLowerCase();
    const severity = ({ Extreme: 31, Severe: 25, Moderate: 17, Minor: 10, Unknown: 8 }[alert.severity] ?? 12);
    const urgency = ({ Immediate: 18, Expected: 13, Future: 7, Past: 2, Unknown: 4 }[alert.urgency] ?? 4);
    const certainty = ({ Observed: 16, Likely: 12, Possible: 7, Unlikely: 2, Unknown: 4 }[alert.certainty] ?? 4);
    const eventType =
      text.includes("emergency") ? 15 :
      text.includes("warning") ? 12 :
      text.includes("watch") ? 8 :
      text.includes("advisory") ? 5 :
      text.includes("statement") ? 3 : 4;
    const time = timePressureScore(alert.expires);
    const area = areaScore(incident.areaSize);
    const source = 4;
    return { severity, urgency, certainty, eventType, time, area, source };
  }

  if (incident.source === "NASA EONET") {
    const meta = incident.eonetMeta || {};
    const recency = eonetRecencyScore(incidentAgeMinutes(incident));
    const source = 12;
    const category = activeScenario === "wildfire" ? 15 : activeScenario === "tornado" ? 12 : 10;
    const confidence = Math.round(incident.confidence * 0.08);
    const activity = eonetActivityScore(meta.geometryCount, meta.sourceCount);
    const magnitude = eonetMagnitudeScore(meta.magnitudeValue);
    return { source, category, recency, activity, area: areaScore(incident.areaSize), magnitude, confidence };
  }

  return {
    severity: incident.severity * 7,
    vulnerability: incident.vulnerability * 5,
    gap: incident.resourceGap * 4,
    recency: Math.max(0, 12 - Math.floor(incidentAgeMinutes(incident) / 5)),
    confidence: Math.round(incident.confidence * 0.08)
  };
}

function priorityLevel(score) {
  if (score >= 82) return "critical";
  if (score >= 65) return "high";
  if (score >= 48) return "moderate";
  return "low";
}

function timePressureScore(expires) {
  if (!expires) return 4;
  const hours = (new Date(expires).getTime() - Date.now()) / 3600000;
  if (!Number.isFinite(hours)) return 4;
  if (hours <= 0) return 1;
  if (hours <= 1) return 13;
  if (hours <= 3) return 11;
  if (hours <= 8) return 8;
  if (hours <= 24) return 5;
  return 3;
}

function areaScore(areaSize) {
  if (!Number.isFinite(areaSize) || areaSize <= 0) return 3;
  if (areaSize >= 20) return 10;
  if (areaSize >= 8) return 8;
  if (areaSize >= 2) return 6;
  if (areaSize >= 0.5) return 4;
  return 2;
}

function eonetRecencyScore(minutesAgo) {
  if (!Number.isFinite(minutesAgo)) return 6;
  if (minutesAgo <= 180) return 18;
  if (minutesAgo <= 720) return 16;
  if (minutesAgo <= 1440) return 14;
  if (minutesAgo <= 4320) return 12;
  if (minutesAgo <= 10080) return 10;
  if (minutesAgo <= 20160) return 8;
  if (minutesAgo <= 43200) return 5;
  return 2;
}

function eonetActivityScore(geometryCount = 1, sourceCount = 1) {
  const geometryScore = Math.min(8, Math.max(2, Math.ceil(Number(geometryCount || 1) / 2)));
  const sourceScore = Math.min(4, Math.max(1, Number(sourceCount || 1)));
  return geometryScore + sourceScore;
}

function eonetMagnitudeScore(value) {
  const magnitude = Number(value);
  if (!Number.isFinite(magnitude) || magnitude <= 0) return 0;
  if (magnitude >= 100000) return 10;
  if (magnitude >= 25000) return 8;
  if (magnitude >= 5000) return 6;
  if (magnitude >= 1000) return 4;
  return 2;
}

function nwsIssuedAt(alert) {
  return [alert.sent, alert.effective, alert.onset, alert.updated]
    .find((value) => value && !Number.isNaN(new Date(value).getTime())) || null;
}

function nwsConfidence(alert, areaSize = 0, issuedAt = null) {
  const certainty = ({ Observed: 94, Likely: 86, Possible: 72, Unlikely: 54, Unknown: 64 }[alert.certainty] ?? 64);
  const severity = ({ Extreme: 4, Severe: 2, Moderate: 0, Minor: -3, Unknown: -5 }[alert.severity] ?? -2);
  const urgency = ({ Immediate: 4, Expected: 2, Future: 0, Past: -6, Unknown: -3 }[alert.urgency] ?? -2);
  const event = String(alert.event || "").toLowerCase();
  const eventBoost =
    event.includes("emergency") ? 4 :
    event.includes("warning") ? 2 :
    event.includes("watch") ? -1 :
    event.includes("advisory") ? -3 : 0;
  const age = issuedAt ? minutesSince(issuedAt) : null;
  const ageAdjustment =
    age === null ? -3 :
    age <= 15 ? 1 :
    age <= 60 ? 0 :
    age <= 360 ? -3 : -6;
  const precision =
    !Number.isFinite(areaSize) || areaSize <= 0 ? -5 :
    areaSize >= 20 ? -3 :
    areaSize >= 8 ? -2 :
    areaSize >= 2 ? -1 : 1;
  return Math.max(45, Math.min(98, certainty + severity + urgency + eventBoost + ageAdjustment + precision));
}

function incidentAgeMinutes(incident) {
  const sourceDate = incident.lastObservedAt || incident.alertMeta?.issued || incident.eonetMeta?.latestDate;
  if (sourceDate) return minutesSince(sourceDate);
  return Number.isFinite(incident.minutesAgo) ? incident.minutesAgo : 0;
}

function formatIncidentAge(incident) {
  const minutes = incidentAgeMinutes(incident);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;

  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

function formatScoreLabel(label) {
  return label
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (char) => char.toUpperCase());
}

function filterIncidents() {
  const scenario = getScenario();
  const search = elements.searchInput.value.trim().toLowerCase();
  const status = elements.statusFilter.value;
  const minScore = Number(elements.minScore.value);

  return scenario.incidents
    .map((incident) => ({ ...incident, score: scoreIncident(incident) }))
    .filter((incident) => {
      const haystack = `${incident.title} ${incident.type} ${incident.summary} ${incident.location}`.toLowerCase();
      const matchesSearch = !search || haystack.includes(search);
      const matchesScore = incident.score >= minScore;
      const matchesStatus =
        status === "all" ||
        (status === "unverified" && !incident.verified) ||
        (status === "verified" && incident.verified) ||
        (status === "critical" && priorityLevel(incident.score) === "critical");
      return matchesSearch && matchesScore && matchesStatus;
    })
    .sort((a, b) => b.score - a.score);
}

function render() {
  const meta = scenarioMeta[activeScenario];
  const scenario = getScenario();
  const incidents = filterIncidents();

  elements.scenarioTitle.textContent = meta.title;
  elements.mapSubtitle.textContent = meta.subtitle;

  renderMetrics(scenario, incidents);
  renderMap(scenario, incidents);
  renderPriorityList(incidents);
  renderResources(scenario);
  renderEvidence(incidents);
}

function renderMetrics(scenario, incidents) {
  const allIncidents = scenario.incidents.map((incident) => ({ ...incident, score: scoreIncident(incident) }));
  const critical = allIncidents.filter((incident) => priorityLevel(incident.score) === "critical").length;
  const officialSources = Object.values(scenario.sourceStatus || {}).filter((status) => status === "connected").length;
  const feedRecords = allIncidents.filter((incident) => incident.source !== "User-entered").length;

  document.querySelector("#metricOpen").textContent = allIncidents.length;
  document.querySelector("#metricCritical").textContent = `${critical} critical`;
  document.querySelector("#metricPeople").textContent = allIncidents.length.toLocaleString();
  document.querySelector("#metricTeams").textContent = officialSources;
  document.querySelector("#metricTeamLoad").textContent = "connected feeds";
  document.querySelector("#metricCapacity").textContent = feedRecords.toLocaleString();
  document.querySelector("#metricBeds").textContent = "live public items";
  updateLiveStatusDisplay(scenario);

  if (incidents.length === 0) {
    elements.priorityList.innerHTML = `<div class="priority-card"><p>No incidents match the current filters.</p></div>`;
  }
}

function renderMap(scenario, incidents) {
  if (!initMap()) return;

  const meta = scenarioMeta[activeScenario];
  map.setView(meta.mapCenter, meta.zoom);
  incidentLayer.clearLayers();
  resourceLayer.clearLayers();
  roadLayer.clearLayers();
  hazardLayer.clearLayers();

  L.circle(meta.mapCenter, {
    radius: meta.center === "United States" ? 1250000 : activeScenario === "wildfire" ? 3800 : 2500,
    color: activeScenario === "wildfire" ? "#d97706" : activeScenario === "tornado" ? "#2563eb" : "#0f766e",
    fillColor: activeScenario === "wildfire" ? "#f59e0b" : activeScenario === "tornado" ? "#60a5fa" : "#2dd4bf",
    fillOpacity: 0.08,
    weight: 2,
    dashArray: "8 8"
  }).addTo(hazardLayer);

  scenario.roads.forEach((road) => {
    L.polyline([pointToLatLng(road.x1, road.y1), pointToLatLng(road.x2, road.y2)], {
      color: "#111827",
      weight: 5,
      dashArray: "10 8",
      opacity: 0.9
    })
      .bindPopup("<strong>Closed or compromised route</strong><br>Use alternate routing until verified clear.")
      .addTo(roadLayer);
  });

  scenario.resources.forEach((resource) => {
    const marker = L.marker(markerLatLng(resource), {
      icon: L.divIcon({
        className: "",
        html: `<div class="resource-map-marker ${resource.status === "available" ? "" : "busy"}">${escapeHtml(resource.kind.slice(0, 1))}</div>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      })
    });

    marker.bindPopup(`
      <strong>${escapeHtml(resource.name)}</strong>
      ${escapeHtml(resource.kind)} - ${escapeHtml(resource.detail)}<br>
      Status: ${escapeHtml(resource.status)}
    `);
    marker.addTo(resourceLayer);
  });

  incidents.forEach((incident) => {
    const level = priorityLevel(incident.score);
    const marker = L.marker(markerLatLng(incident), {
      icon: L.divIcon({
        className: "",
        html: `<div class="incident-marker ${level}">${incident.score}</div>`,
        iconSize: [42, 42],
        iconAnchor: [21, 21]
      })
    });

    marker.bindPopup(`
      <strong>${escapeHtml(incident.title)}</strong>
      ${escapeHtml(incident.summary)}<br>
      <button class="popup-action" type="button" data-popup-open="${incident.id}">Explain priority</button>
    `);
    marker.on("popupopen", () => {
      const button = document.querySelector(`[data-popup-open="${incident.id}"]`);
      if (button) button.addEventListener("click", () => openIncident(incident.id), { once: true });
    });
    marker.on("click", () => openIncident(incident.id));
    marker.addTo(incidentLayer);
  });
}

function renderPriorityList(incidents) {
  if (!incidents.length) return;

  elements.priorityList.innerHTML = incidents
    .slice(0, 7)
    .map((incident, index) => {
      const level = priorityLevel(incident.score);
      return `
        <article class="priority-card">
          <div class="priority-top">
            <div class="rank">${index + 1}</div>
            <div>
              <h4>${escapeHtml(incident.title)}</h4>
              <p>${escapeHtml(incident.summary)}</p>
            </div>
            <span class="score-pill ${level}">${incident.score}</span>
          </div>
          <div class="priority-meta">
            <span class="tag">${escapeHtml(incident.type)}</span>
            <span class="tag">${incident.verified ? "Verified" : "Needs verification"}</span>
            <span class="tag">${escapeHtml(incident.source || "Live feed")}</span>
            <span class="tag">${formatIncidentAge(incident)}</span>
          </div>
          <div class="card-actions">
            <button type="button" data-open="${incident.id}">Explain</button>
            <button type="button" data-verify="${incident.id}">${incident.verified ? "Mark Unverified" : "Verify"}</button>
          </div>
        </article>
      `;
    })
    .join("");

  document.querySelectorAll("[data-open]").forEach((button) => {
    button.addEventListener("click", () => openIncident(button.dataset.open));
  });

  document.querySelectorAll("[data-verify]").forEach((button) => {
    button.addEventListener("click", () => toggleVerified(button.dataset.verify));
  });
}

function renderResources(scenario) {
  const sourceCards = [
    {
      name: "National Weather Service",
      detail: "Active national public alerts from api.weather.gov",
      status: scenario.sourceStatus?.nws || "waiting"
    },
    {
      name: "NASA EONET",
      detail: "Open near-real-time Earth event metadata",
      status: scenario.sourceStatus?.eonet || "waiting"
    },
    {
      name: "OpenStreetMap",
      detail: "Live map tiles and geographic context",
      status: scenario.sourceStatus?.osm || "connected"
    }
  ];

  elements.resourceList.innerHTML = sourceCards
    .map((source) => {
      const chipClass = source.status === "connected" ? "" : source.status === "error" ? "full" : "busy";
      return `
        <article class="resource-card">
          <div>
            <h4>${escapeHtml(source.name)}</h4>
            <p>${escapeHtml(source.detail)}</p>
          </div>
          <span class="status-chip ${chipClass}">${escapeHtml(source.status)}</span>
        </article>
      `;
    })
    .join("");

  const liveRecords = scenario.incidents.filter((incident) => incident.source !== "User-entered").length;
  const userReports = scenario.incidents.filter((incident) => incident.source === "User-entered").length;
  const connected = sourceCards.filter((source) => source.status === "connected").length;
  const readiness = Math.round((connected / sourceCards.length) * 100);
  elements.resourceInsights.innerHTML = `
    <div class="insight-head">
      <div>
        <h4>Live Feed Integrity</h4>
        <p>Only public authentic feeds are counted here.</p>
      </div>
      <strong>${readiness}%</strong>
    </div>
    <div class="readiness-track" aria-label="Response readiness ${readiness}%">
      <span style="width: ${readiness}%"></span>
    </div>
    <div class="insight-grid">
      <div><span>Live Records</span><b>${liveRecords}</b></div>
      <div><span>User Reports</span><b>${userReports}</b></div>
      <div><span>Sources</span><b>${connected}/${sourceCards.length}</b></div>
    </div>
  `;
}

function renderEvidence(incidents) {
  elements.evidenceRows.innerHTML = incidents
    .map((incident) => `
      <tr>
        <td><strong>${escapeHtml(incident.title)}</strong><br><span class="muted">${escapeHtml(incident.location)}</span></td>
        <td>${escapeHtml(incident.type)}</td>
        <td>${incident.score}</td>
        <td>${incident.confidence}%</td>
        <td><button type="button" data-open-row="${incident.id}">View</button></td>
      </tr>
    `)
    .join("");

  document.querySelectorAll("[data-open-row]").forEach((button) => {
    button.addEventListener("click", () => openIncident(button.dataset.openRow));
  });
}

function openIncident(id) {
  const incident = getScenario().incidents.find((item) => item.id === id);
  if (!incident) return;

  const score = scoreIncident(incident);
  const parts = scoreParts(incident);
  const explainCells = Object.entries(parts)
    .map(([label, value]) => `<div class="explain-cell"><span>${escapeHtml(formatScoreLabel(label))}</span><b>${value}</b></div>`)
    .join("");
  elements.dialogTitle.textContent = incident.title;
  elements.dialogBody.innerHTML = `
    <div class="recommendation">
      <strong>Recommended next action:</strong> ${escapeHtml(incident.action)}
    </div>
    <p>${escapeHtml(incident.summary)}</p>
    <div class="explain-grid">
      ${explainCells}
    </div>
    <div>
      <strong>Total priority score: ${score}</strong>
      <p class="muted">Location: ${escapeHtml(incident.location)}. Status: ${incident.verified ? "verified" : "needs verification"}.</p>
    </div>
    <div>
      <strong>Evidence trail</strong>
      <ul>${incident.evidence.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
    </div>
  `;
  elements.dialog.showModal();
}

function toggleVerified(id) {
  const incident = getScenario().incidents.find((item) => item.id === id);
  if (!incident) return;
  incident.verified = !incident.verified;
  incident.confidence = incident.verified ? Math.min(98, incident.confidence + 12) : Math.max(42, incident.confidence - 12);
  saveState();
  render();
}

function addFieldReport() {
  const text = elements.reportText.value.trim();
  if (!text) {
    elements.reportText.focus();
    return;
  }

  const scenario = getScenario();
  const severity = Number(elements.reportSeverity.value);
  const randomOffset = scenario.incidents.length * 19;
  const incident = {
    id: `${activeScenario.slice(0, 1).toUpperCase()}-${Date.now().toString().slice(-5)}`,
    title: summarizeTitle(text),
    type: elements.reportType.value,
    summary: text,
    location: "Field report location",
    x: 260 + ((randomOffset * 37) % 520),
    y: 180 + ((randomOffset * 29) % 300),
    severity,
    vulnerability: severity >= 4 ? 4 : 3,
    resourceGap: severity >= 4 ? 4 : 3,
    confidence: 52,
    minutesAgo: 0,
    people: estimatePeople(text),
    verified: false,
    source: "User-entered",
    action: "Assign dispatcher verification, identify nearest unit, and update resource plan after confirmation.",
    evidence: ["User-entered field intake", "Not an official public feed", "Pending verification"]
  };

  scenario.incidents.push(incident);
  elements.reportText.value = "";
  saveState();
  render();
  openIncident(incident.id);
}

function toggleRealtime() {
  realtimeEnabled = elements.realtimeToggle.checked;
  if (realtimeEnabled) {
    refreshLiveFeeds();
    realtimeTimer = window.setInterval(refreshLiveFeeds, 300000);
  } else {
    window.clearInterval(realtimeTimer);
  }
  updateLiveStatusDisplay();
}

function ingestRealtimeReport() {
  return refreshLiveFeeds();
}

function liveReportCoordinate(scenarioName, index) {
  const pools = {
    flood: [
      { lat: 29.7604, lng: -95.3698 },
      { lat: 29.9511, lng: -90.0715 },
      { lat: 32.7765, lng: -79.9311 },
      { lat: 38.627, lng: -90.1994 },
      { lat: 46.8772, lng: -96.7898 },
      { lat: 38.5816, lng: -121.4944 }
    ],
    wildfire: [
      { lat: 39.0, lng: -122.5 },
      { lat: 44.0582, lng: -121.3153 },
      { lat: 40.015, lng: -105.2705 },
      { lat: 35.687, lng: -105.9378 },
      { lat: 46.8721, lng: -113.994 },
      { lat: 34.0522, lng: -118.2437 }
    ],
    tornado: [
      { lat: 35.3395, lng: -97.4867 },
      { lat: 33.2098, lng: -87.5692 },
      { lat: 36.1627, lng: -86.7816 },
      { lat: 41.5868, lng: -93.625 },
      { lat: 37.6872, lng: -97.3301 },
      { lat: 39.7817, lng: -89.6501 }
    ]
  };
  const pool = pools[scenarioName] || pools.flood;
  return pool[index % pool.length];
}

function pickLiveTemplate(scenarioName) {
  const templates = {
    flood: [
      {
        title: "New High-Water Rescue Request",
        type: "Rescue",
        summary: "{people} people report rising water near a residential block and request evacuation support.",
        location: "New field report",
        severity: 4,
        vulnerability: 4,
        resourceGap: 4,
        confidence: 54,
        people: 3,
        peopleVariance: 8,
        action: "Verify caller location, assign nearest boat team, and check route depth before dispatch."
      },
      {
        title: "Additional Road Flooding Reported",
        type: "Road",
        summary: "Responder reports water covering a road segment with {people} vehicles turning around.",
        location: "Road segment",
        severity: 3,
        vulnerability: 3,
        resourceGap: 3,
        confidence: 62,
        people: 6,
        peopleVariance: 20,
        action: "Mark route as limited access and request public works confirmation."
      }
    ],
    wildfire: [
      {
        title: "Smoke Exposure Call Cluster",
        type: "Medical",
        summary: "{people} residents report breathing difficulty near the evacuation boundary.",
        location: "Evacuation edge",
        severity: 4,
        vulnerability: 4,
        resourceGap: 3,
        confidence: 58,
        people: 4,
        peopleVariance: 14,
        action: "Send EMS screening unit and notify shelter intake about respiratory cases."
      },
      {
        title: "Spot Fire Recon Request",
        type: "Fire",
        summary: "Field unit reports possible spot fire near structures with {people} people still nearby.",
        location: "Wildland interface",
        severity: 4,
        vulnerability: 5,
        resourceGap: 4,
        confidence: 51,
        people: 10,
        peopleVariance: 30,
        action: "Task drone recon and pre-stage engine support until ground confirmation arrives."
      }
    ],
    tornado: [
      {
        title: "Door-to-Door Search Update",
        type: "Rescue",
        summary: "Search team finds damaged homes with {people} residents needing welfare checks.",
        location: "Damage path",
        severity: 4,
        vulnerability: 4,
        resourceGap: 4,
        confidence: 64,
        people: 5,
        peopleVariance: 16,
        action: "Assign search grid, request EMS standby, and log cleared structures."
      },
      {
        title: "Power Line Hazard Report",
        type: "Power",
        summary: "Public works reports downed lines near debris with {people} pedestrians in the area.",
        location: "Debris corridor",
        severity: 4,
        vulnerability: 3,
        resourceGap: 4,
        confidence: 67,
        people: 2,
        peopleVariance: 12,
        action: "Close the block, dispatch utility crew, and reroute responders away from the hazard."
      }
    ]
  };

  const options = templates[scenarioName];
  return options[(liveSequence - 1) % options.length];
}

function trimLiveReports(scenario) {
  const liveReports = scenario.incidents.filter((incident) => incident.id.includes("-LIVE-"));
  if (liveReports.length <= 8) return;

  const oldest = liveReports.sort((a, b) => b.minutesAgo - a.minutesAgo)[0];
  scenario.incidents = scenario.incidents.filter((incident) => incident.id !== oldest.id);
}

function driftOperationalResources(scenario) {
  scenario.teams.assigned = Math.min(scenario.teams.total, Math.max(2, scenario.teams.assigned + (Math.random() > 0.45 ? 1 : -1)));
  scenario.shelter.used = Math.min(
    scenario.shelter.total,
    Math.max(0, scenario.shelter.used + Math.floor(Math.random() * 18) - 4)
  );
}

async function pullWeatherAlerts() {
  return refreshLiveFeeds();
}

async function refreshLiveFeeds() {
  const scenario = getScenario();
  feedRefreshInProgress = true;
  elements.liveWeatherBtn.disabled = true;
  elements.liveWeatherBtn.textContent = "Refreshing...";
  updateLiveStatusDisplay(scenario);

  try {
    const userReports = scenario.incidents.filter((incident) => incident.source === "User-entered");
    scenario.incidents = [...userReports];

    const [nwsResult, eonetResult] = await Promise.allSettled([fetchNwsAlerts(), fetchEonetEvents()]);
    scenario.sourceStatus.nws = nwsResult.status === "fulfilled" ? "connected" : "error";
    scenario.sourceStatus.eonet = eonetResult.status === "fulfilled" ? "connected" : "error";
    scenario.sourceStatus.osm = "connected";

    if (nwsResult.status === "fulfilled") {
      nwsResult.value.forEach((feature, index) => addWeatherAlertIncident(feature, index));
    }

    if (eonetResult.status === "fulfilled") {
      eonetResult.value.forEach((event, index) => addEonetIncident(event, index));
    }

    lastUpdatedAt = new Date();
    saveState();
    render();
  } catch (error) {
    elements.liveStatus.textContent = "Live feed refresh failed. Check internet access or try again later.";
  } finally {
    feedRefreshInProgress = false;
    elements.liveWeatherBtn.disabled = false;
    elements.liveWeatherBtn.textContent = "Refresh Live Feeds";
    updateLiveStatusDisplay();
  }
}

async function fetchNwsAlerts() {
  const response = await fetch("https://api.weather.gov/alerts/active", {
    headers: { Accept: "application/geo+json" }
  });
  if (!response.ok) throw new Error(`NWS API returned ${response.status}`);
  const data = await response.json();
  return filterNationalAlerts(data.features || [], activeScenario);
}

async function fetchEonetEvents() {
  const category = {
    flood: "floods",
    wildfire: "wildfires",
    tornado: "severeStorms"
  }[activeScenario];
  const response = await fetch(`https://eonet.gsfc.nasa.gov/api/v3/events?status=open&category=${category}&limit=100`);
  if (!response.ok) throw new Error(`EONET API returned ${response.status}`);
  const data = await response.json();
  return (data.events || []).filter(eventInUnitedStates);
}

function filterNationalAlerts(features, scenarioName) {
  const terms = {
    flood: ["flood", "flash flood", "coastal flood", "lakeshore flood", "storm surge", "river"],
    wildfire: ["fire", "red flag", "wildfire", "smoke", "extreme fire"],
    tornado: ["tornado", "severe thunderstorm", "storm damage"]
  };
  const keywords = terms[scenarioName] || [];
  return features.filter((feature) => {
    const props = feature.properties || {};
    const text = `${props.event || ""} ${props.headline || ""} ${props.description || ""}`.toLowerCase();
    return keywords.some((term) => text.includes(term));
  });
}

function addWeatherAlertIncident(feature, index = 0) {
  const alert = feature.properties || {};
  const scenario = getScenario();
  const severity = alert.severity === "Extreme" ? 5 : alert.severity === "Severe" ? 4 : 3;
  const randomOffset = scenario.incidents.length * 29 + liveSequence * 13;
  const coords = alertCoordinate(feature, index);
  const areaSize = geometryAreaSize(feature.geometry);
  const issuedAt = nwsIssuedAt(alert);
  scenario.incidents.push({
    id: `${activeScenario.slice(0, 1).toUpperCase()}-NWS-${Date.now().toString().slice(-5)}-${liveSequence}`,
    title: alert.event || "Public Weather Alert",
    type: "Weather",
    summary: `${alert.headline || alert.description || "Weather alert received from the National Weather Service."}`.slice(0, 260),
    location: alert.areaDesc || scenarioMeta[activeScenario].center,
    lat: coords.lat,
    lng: coords.lng,
    x: 230 + ((randomOffset * 37) % 540),
    y: 170 + ((randomOffset * 27) % 320),
    severity,
    vulnerability: 4,
    resourceGap: 3,
    confidence: nwsConfidence(alert, areaSize, issuedAt),
    minutesAgo: issuedAt ? minutesSince(issuedAt) : 0,
    lastObservedAt: issuedAt,
    people: 0,
    verified: true,
    source: "National Weather Service",
    areaSize,
    alertMeta: {
      severity: alert.severity || "Unknown",
      urgency: alert.urgency || "Unknown",
      certainty: alert.certainty || "Unknown",
      expires: alert.expires || alert.ends,
      issued: issuedAt,
      event: alert.event || "Weather Alert"
    },
    action: "Review affected area, compare with open incidents, and update command briefing if risk overlaps response zones.",
    evidence: ["National Weather Service active alert feed", issuedAt || "Alert issue time unavailable", alert.senderName || "Public alert source"]
  });
  liveSequence += 1;
}

function addEonetIncident(event, index = 0) {
  const scenario = getScenario();
  const coords = eonetCoordinate(event);
  const title = event.title || "NASA EONET Event";
  const categoryTitle = event.categories?.[0]?.title || activeScenario;
  const areaSize = eonetAreaSize(event);
  const latestGeometry = eonetLatestGeometry(event);
  const latestDate = latestGeometry?.date || event.geometry?.[0]?.date;
  const sourceCount = Array.isArray(event.sources) ? event.sources.length : 1;
  const geometryCount = Array.isArray(event.geometry) ? event.geometry.length : 1;
  scenario.incidents.push({
    id: `${activeScenario.slice(0, 1).toUpperCase()}-EONET-${event.id || Date.now()}-${index}`,
    title,
    type: categoryTitle,
    summary: `${title} is listed as an open NASA EONET event. Source links are available in the event record.`.slice(0, 260),
    location: "NASA EONET geolocation",
    lat: coords.lat,
    lng: coords.lng,
    x: 260 + ((index * 37) % 520),
    y: 170 + ((index * 29) % 320),
    severity: activeScenario === "tornado" ? 4 : 3,
    vulnerability: 3,
    resourceGap: 3,
    confidence: eonetConfidence(event),
    minutesAgo: latestDate ? minutesSince(latestDate) : 0,
    lastObservedAt: latestDate,
    people: 0,
    verified: true,
    source: "NASA EONET",
    areaSize,
    eonetMeta: {
      latestDate,
      geometryCount,
      sourceCount,
      magnitudeValue: event.magnitudeValue,
      magnitudeUnit: event.magnitudeUnit
    },
    action: "Review event location and compare against active NWS alerts before operational action.",
    evidence: ["NASA EONET open event feed", latestDate || "Open event date unavailable", event.sources?.[0]?.url || "NASA event source"]
  });
}

function eonetCoordinate(event) {
  const geometry = eonetLatestGeometry(event);
  const coords = geometry?.coordinates;
  if (Array.isArray(coords) && typeof coords[0] === "number" && typeof coords[1] === "number") {
    return { lat: coords[1], lng: coords[0] };
  }
  if (Array.isArray(coords?.[0]) && typeof coords[0][0] === "number" && typeof coords[0][1] === "number") {
    return { lat: coords[0][1], lng: coords[0][0] };
  }
  return alertCoordinate({}, 0);
}

function eonetLatestGeometry(event) {
  const geometries = Array.isArray(event.geometry) ? event.geometry : [];
  return geometries.reduce((latest, item) => {
    if (!latest) return item;
    const latestTime = new Date(latest.date || 0).getTime();
    const itemTime = new Date(item.date || 0).getTime();
    return itemTime >= latestTime ? item : latest;
  }, null);
}

function eonetConfidence(event) {
  const sourceCount = Array.isArray(event.sources) ? event.sources.length : 1;
  const geometryCount = Array.isArray(event.geometry) ? event.geometry.length : 1;
  const latestDate = eonetLatestGeometry(event)?.date;
  const minutesAgo = latestDate ? minutesSince(latestDate) : 43200;
  const recencyBoost = minutesAgo <= 1440 ? 8 : minutesAgo <= 10080 ? 4 : 0;
  return Math.min(96, 72 + Math.min(10, sourceCount * 3) + Math.min(8, geometryCount) + recencyBoost);
}

function eventInUnitedStates(event) {
  const coords = eonetCoordinate(event);
  return coords.lat >= 24 && coords.lat <= 50 && coords.lng >= -125 && coords.lng <= -66;
}

function eonetAreaSize(event) {
  const points = (event.geometry || [])
    .map((item) => item.coordinates)
    .filter((coords) => Array.isArray(coords) && typeof coords[0] === "number" && typeof coords[1] === "number");
  if (points.length < 2) return 0.25;
  const lngs = points.map((point) => point[0]);
  const lats = points.map((point) => point[1]);
  return Math.abs((Math.max(...lngs) - Math.min(...lngs)) * (Math.max(...lats) - Math.min(...lats)));
}

function minutesSince(dateString) {
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return 0;
  return Math.max(0, Math.round((Date.now() - date.getTime()) / 60000));
}

function alertCoordinate(feature, index) {
  const geometry = feature.geometry;
  if (geometry?.type === "Polygon" && Array.isArray(geometry.coordinates?.[0])) {
    return averageLngLat(geometry.coordinates[0]);
  }
  if (geometry?.type === "MultiPolygon" && Array.isArray(geometry.coordinates?.[0]?.[0])) {
    return averageLngLat(geometry.coordinates[0][0]);
  }

  const fallback = {
    flood: [
      { lat: 29.7604, lng: -95.3698 },
      { lat: 29.9511, lng: -90.0715 },
      { lat: 46.8772, lng: -96.7898 },
      { lat: 32.7765, lng: -79.9311 }
    ],
    wildfire: [
      { lat: 39.0, lng: -122.5 },
      { lat: 44.0582, lng: -121.3153 },
      { lat: 40.015, lng: -105.2705 },
      { lat: 35.687, lng: -105.9378 }
    ],
    tornado: [
      { lat: 35.3395, lng: -97.4867 },
      { lat: 33.2098, lng: -87.5692 },
      { lat: 36.1627, lng: -86.7816 },
      { lat: 41.5868, lng: -93.625 }
    ]
  };
  return fallback[activeScenario][index % fallback[activeScenario].length];
}

function averageLngLat(points) {
  const valid = points.filter((point) => Array.isArray(point) && point.length >= 2);
  if (!valid.length) return alertCoordinate({}, 0);
  const totals = valid.reduce(
    (sum, point) => ({ lng: sum.lng + Number(point[0]), lat: sum.lat + Number(point[1]) }),
    { lat: 0, lng: 0 }
  );
  return {
    lat: totals.lat / valid.length,
    lng: totals.lng / valid.length
  };
}

function geometryAreaSize(geometry) {
  const points =
    geometry?.type === "Polygon" ? geometry.coordinates?.[0] :
    geometry?.type === "MultiPolygon" ? geometry.coordinates?.flat(2) :
    [];
  const valid = (points || []).filter((point) => Array.isArray(point) && point.length >= 2);
  if (!valid.length) return 0;
  const lngs = valid.map((point) => Number(point[0]));
  const lats = valid.map((point) => Number(point[1]));
  const width = Math.max(...lngs) - Math.min(...lngs);
  const height = Math.max(...lats) - Math.min(...lats);
  return Math.abs(width * height);
}

function summarizeTitle(text) {
  const clean = text.replace(/\s+/g, " ").trim();
  const firstSentence = clean.split(/[.!?]/)[0];
  return firstSentence.length > 54 ? `${firstSentence.slice(0, 51)}...` : firstSentence;
}

function estimatePeople(text) {
  const numbers = text.match(/\b\d+\b/g);
  if (!numbers) return 1;
  return Math.min(500, numbers.map(Number).reduce((max, number) => Math.max(max, number), 1));
}

function exportSnapshot() {
  const incidents = filterIncidents();
  const scenario = getScenario();
  const meta = scenarioMeta[activeScenario];
  const topItems = incidents.slice(0, 10);
  const created = new Date().toLocaleString();
  const html = `
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(meta.title)} Snapshot</title>
  <style>
    body { font-family: Arial, sans-serif; color: #14211f; margin: 32px; }
    h1 { margin-bottom: 4px; }
    .muted { color: #64716d; }
    table { width: 100%; border-collapse: collapse; margin-top: 22px; }
    th, td { border-bottom: 1px solid #dbe4e1; padding: 10px; text-align: left; vertical-align: top; }
    th { font-size: 12px; text-transform: uppercase; color: #64716d; }
    .score { font-weight: 700; }
  </style>
</head>
<body>
  <h1>${escapeHtml(meta.title)}</h1>
  <p class="muted">DisasterResponseBoard snapshot generated ${escapeHtml(created)}. Operational area: ${escapeHtml(meta.center)}.</p>
  <p><strong>Open records:</strong> ${scenario.incidents.length} &nbsp; <strong>Live sources:</strong> National Weather Service, NASA EONET, OpenStreetMap &nbsp; <strong>Mode:</strong> authentic public feed data</p>
  <table>
    <thead><tr><th>Rank</th><th>Incident</th><th>Score</th><th>Status</th><th>Recommended action</th></tr></thead>
    <tbody>
      ${topItems.map((incident, index) => `
        <tr>
          <td>${index + 1}</td>
          <td><strong>${escapeHtml(incident.title)}</strong><br>${escapeHtml(incident.summary)}</td>
          <td class="score">${incident.score}</td>
          <td>${incident.verified ? "Verified" : "Needs verification"}</td>
          <td>${escapeHtml(incident.action)}</td>
        </tr>
      `).join("")}
    </tbody>
  </table>
</body>
</html>`;

  const blob = new Blob([html], { type: "text/html" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `responseboard-${activeScenario}-snapshot.html`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function initMap() {
  if (typeof L === "undefined") {
    elements.mapFallback.hidden = false;
    return false;
  }

  elements.mapFallback.hidden = true;
  if (map) return true;

  const meta = scenarioMeta[activeScenario];
  map = L.map(elements.realMap, {
    zoomControl: true,
    scrollWheelZoom: true
  }).setView(meta.mapCenter, meta.zoom);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);

  hazardLayer = L.layerGroup().addTo(map);
  roadLayer = L.layerGroup().addTo(map);
  resourceLayer = L.layerGroup().addTo(map);
  incidentLayer = L.layerGroup().addTo(map);
  return true;
}

function pointToLatLng(x, y) {
  const meta = scenarioMeta[activeScenario];
  const [spanLat, spanLng] = meta.span;
  const lat = meta.mapCenter[0] + ((320 - y) / 640) * spanLat;
  const lng = meta.mapCenter[1] + ((x - 500) / 1000) * spanLng;
  return [lat, lng];
}

function markerLatLng(item) {
  if (typeof item.lat === "number" && typeof item.lng === "number") {
    return [item.lat, item.lng];
  }
  return pointToLatLng(item.x, item.y);
}

function startStatusClock() {
  window.clearInterval(statusClockTimer);
  statusClockTimer = window.setInterval(updateLiveStatusDisplay, 1000);
}

function updateLiveStatusDisplay(scenario = getScenario()) {
  const liveRecords = scenario.incidents.filter((incident) => incident.source !== "User-entered").length;
  const currentTime = formatTime(new Date());
  const lastUpdate = lastUpdatedAt ? `${formatTime(lastUpdatedAt)} (${formatElapsed(lastUpdatedAt)})` : null;

  elements.metricLive.textContent = feedRefreshInProgress ? "Refreshing" : realtimeEnabled ? "Live" : "Paused";
  elements.metricUpdated.textContent = lastUpdatedAt ? `updated ${formatTime(lastUpdatedAt)} - ${formatElapsed(lastUpdatedAt)}` : `waiting - ${currentTime}`;

  if (feedRefreshInProgress) {
    elements.liveStatus.textContent = `Refreshing authentic public feeds. Local time: ${currentTime}.`;
    return;
  }

  const refreshMode = realtimeEnabled ? "Auto-refresh is running" : "Live refresh is paused";
  const updateDetail = lastUpdate ? `Last update: ${lastUpdate}.` : `Waiting for live feeds. Local time: ${currentTime}.`;
  elements.liveStatus.textContent = `${refreshMode}. ${liveRecords.toLocaleString()} authentic public records loaded. ${updateDetail}`;
}

function formatElapsed(date) {
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function formatTime(date) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short"
  }).format(date);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function escapeAttr(value) {
  return escapeHtml(value).replaceAll("`", "&#096;");
}

render();
startStatusClock();
refreshLiveFeeds();
