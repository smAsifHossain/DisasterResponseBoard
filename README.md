# DisasterResponseBoard

DisasterResponseBoard is a browser-based disaster response dashboard built for the IEEE Response Quest Challenge concept. It helps responders view live public hazard information, compare incident priority, and understand why each item is ranked.

The app currently supports three national United States views:

- Flood
- Wildfire
- Tornado / severe storm

## What The App Does

DisasterResponseBoard pulls live public disaster data, places incidents on an interactive map, and ranks them with an explainable priority score. Each incident includes supporting evidence such as source, confidence, age, and alert details.

Key features:

- Live national map using OpenStreetMap and Leaflet
- Real public alerts from the National Weather Service
- Natural event records from NASA EONET
- Priority score for each incident
- Confidence and freshness indicators
- Incident evidence table
- Manual field report entry for local team observations
- Exportable response snapshot

## Live Data Sources

The app uses public browser-accessible feeds:

- National Weather Service active alerts: `https://api.weather.gov/alerts/active`
- NASA EONET open events: `https://eonet.gsfc.nasa.gov/api/v3/events`
- OpenStreetMap map tiles through Leaflet

No sample disaster incidents are loaded by default. User-entered field reports are clearly marked as user-entered and are not treated as official public feed records.

## How It Was Implemented

This project is intentionally lightweight and easy to run. It uses:

- HTML for the app structure
- CSS for the modern responsive dashboard UI
- Vanilla JavaScript for data loading, scoring, filtering, rendering, and interactivity
- Leaflet.js for the real interactive map
- Browser `fetch()` calls for live public API data

There is no backend server, database, package manager, or build step required.

## Run Locally

Clone the repository:

```bash
git clone https://github.com/smAsifHossain/DisasterResponseBoard.git
cd DisasterResponseBoard
```

Open `index.html` in a browser.

On Windows, you can open it directly from File Explorer, or run:

```powershell
start .\index.html
```

Internet access is required for live API data and map tiles.

## Project Files

```text
index.html   Main app layout
styles.css   Dashboard styling and responsive UI
app.js       Live data loading, scoring, map rendering, and interactions
README.md    Project documentation
```

## Deployment

Because this is a static app, it can be deployed with GitHub Pages:

1. Push the files to the repository.
2. Go to repository Settings.
3. Open Pages.
4. Choose Deploy from a branch.
5. Select the `main` branch and `/root` folder.
6. Save.

The app will be available at:

```text
https://smAsifHossain.github.io/DisasterResponseBoard/
```

## Limitations

Some operational datasets are not available as national public live feeds, including 911/CAD incidents, responder GPS, hospital capacity, and shelter capacity. DisasterResponseBoard does not fabricate those values. It only uses public live data plus clearly labeled user-entered reports.
