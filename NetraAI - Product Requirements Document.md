# NetraAI — Product Requirements Document

Dec 3, 2026 · Prepared for @kshitij

## 1. Product Overview & Vision

NetraAI is a satellite-data-driven urban heat and greening platform that turns raw Earth observation data into ward-level action: it finds where a city has lost green cover to concrete, ranks those hotspots by severity, recommends exactly what to plant and where, and forecasts the cooling, energy, and air-quality payoff before a single sapling goes in the ground.

**Problem.** Indian cities are concretizing faster than they are greening. Land Surface Temperature (LST) in dense wards regularly runs 3–6°C above the city average, vegetation cover (NDVI) is falling year over year, and municipal corporations have no single tool that connects "where is it hottest" to "what public land is actually available" to "what should we plant there" to "what will it achieve." Plantation drives today are largely guesswork-driven and politically distributed rather than data-driven.

**Vision.** NetraAI closes that loop end-to-end: satellite data in, a boardroom-ready, fundable plantation proposal out — with every number traceable to a real dataset, never a placeholder.

**Product pillars:**

- See it — multi-layer satellite visualization of heat, vegetation, and built-up density
- Prove it — historical trends and correlation analytics that show cause and effect
- Target it — an algorithmic index that ranks the worst, most fixable zones first
- Simulate it — before/after forecasts of temperature, energy, and carbon impact
- Mobilize it — tools for citizens, NGOs, and municipal bodies to act on the data together

## 2. Goals & Success Metrics

| Goal | Metric | Target |
| --- | --- | --- |
| Identify heat-vulnerable zones accurately | Wards scored by the Heat-Green Vulnerability Index (HGVI) | 100% of a pilot city's wards scored within v1 |
| Turn data into actionable land | Verified plantable public sites surfaced per red-zone ward | ≥ 5 feasible sites per flagged ward |
| Drive real plantation outcomes | Adopt-a-Zone claims converted to logged plantation drives | ≥ 30% of claimed zones report a drive within 6 months |
| Prove the cooling impact | Forecast-vs-actual LST drop on monitored zones (via repeat NDVI/LST passes) | Forecast within ±0.5°C of observed after 3 years |
| Civic adoption | Citizen hotspot reports submitted per month | Growing month-over-month post-launch |
| Governance adoption | Municipal action reports exported/used by corporators | ≥ 1 ward-level report generated per participating ward |

All metrics are measured from live satellite and user-submitted data — none are seeded with placeholder numbers.

## 3. Target Users & Personas

| User | Who they are | What they need from NetraAI |
| --- | --- | --- |
| Municipal Corporator / Urban Planner | Decides ward budgets and plantation drives | Ranked red-zone list, feasible public land, exportable action report with budget estimate |
| NGO / CSR Program Manager | Runs tree-plantation and climate programs | A specific, justified zone to adopt; species list; survival tracking via NDVI |
| Citizen / Resident Welfare Association | Lives in or near a heat-affected area | Simple map of their locality's heat/green status; way to report a hotspot or illegal felling |
| Urban Researcher / Student | Studies urban heat islands, air quality, equity | Raw ward-level GeoJSON/CSV exports, historical time-series, open API |
| Government Health Department | Tracks heat-related public health risk | Proximity alerts for schools, hospitals, old-age homes near extreme-heat zones |

## 4. Module A — Geospatial & Satellite Visualization Engine

The core interactive map all other modules sit on top of. Built on Mapbox GL JS (primary) with Leaflet as a lightweight fallback renderer.

**4.1 Multi-Layer Interactive Map**

- Layer toggle control (top-right) to switch between: Land Surface Temperature (LST), Normalized Difference Vegetation Index (NDVI), Normalized Difference Built-up Index (NDBI), and true-color satellite imagery.
- Each layer rendered as a georeferenced raster tile overlay with a live legend (color ramp + value range) that updates per layer.
- Layers are fetched live from the data pipeline (Section 13) — no pre-baked or sample tiles.

**4.2 Swipe / Split-Screen Comparison Slider**

- A draggable vertical divider splits the viewport between two chosen layers (e.g., NDVI left vs. LST right) over the same extent.
- Both panes stay in sync for pan/zoom; only the divider position changes what's visible on each side.

**4.3 Custom Area of Interest (AOI) Drawing Tool**

- Polygon and circle drawing tools (Mapbox GL Draw) let a user outline any neighborhood, campus, or industrial belt.
- On completion, an instant stats panel returns: average temperature, % green cover, % concrete/built-up — computed live from the underlying raster pixels inside the drawn shape, not estimated.

**4.4 Ward / Administrative Boundary Overlay**

- Municipal ward and PIN code boundaries rendered as a vector overlay (sourced from official municipal/government GeoJSON, never hand-drawn).
- Clicking a ward highlights it and opens a ward-level summary panel; wards are the unit of accountability throughout the product.

**4.5 3D Thermal & Canopy Extrusion**

- 3D building-height extrusion (from OSM building footprints + height data) combined with a canopy-density layer to visualize the urban canyon effect — how high-rises trap heat and block airflow.
- Toggleable independently of the 2D layers above; degrades gracefully to 2D on low-power devices.

## 5. Module B — Historical & Temporal Analytics

**5.1 Year-over-Year Time-Lapse Slider**

- A timeline scrubber (5–10 years of history, as far back as source imagery allows) lets a user replay satellite snapshots for the selected area and watch concretization displace green cover over time.
- Snapshots pulled live per year from the Planetary Computer / Google Earth Engine archive — never cached placeholder frames.

**5.2 Seasonal & Diurnal Toggle**

- Switch between peak-summer-afternoon (heatwave) and nighttime passes to reveal which concrete zones fail to shed heat after sunset — a key signal the HGVI (Section 6) weights.

**5.3 Correlation Scatter Plot & Trend Charts**

- For the selected ward or AOI, auto-generate an NDVI-vs-LST scatter plot (each point = one pixel or sub-zone) plus a multi-year trend line for both indices.
- Used to mathematically demonstrate, with that ward's own real data, that losing green cover raises local temperature — the evidentiary backbone of every municipal report (Section 9.3).

## 6. Module C — Priority Plantation Recommendation Engine

**6.1 Heat-Green Vulnerability Index (HGVI)**

- A composite 0–100 score per ward/grid-cell combining four normalized live inputs: LST (high = worse), NDVI (low = worse), NDBI (high = worse), and population density (high = worse).
- Weights are configurable per city deployment (default equal-weighted) and documented in-product so the score is never a black box.
- Output: a ranked "Red Zone" list, darkest first, driving every downstream recommendation.

**6.2 Land-Use Feasibility Filter**

- Automatically excludes non-plantable land: roads, highways, water bodies, private rooftops, and private parcels — using OSM land-use tags cross-checked against municipal parcel data.
- Surfaces only actionable public land: vacant municipal plots, road medians, railway buffers, lake perimeters, and school/hospital grounds.

**6.3 Plantable Area & Sapling Capacity Calculator**

- Measures exact plantable square meters of barren soil/open space within a flagged hotspot (from the AOI or auto-detected parcel).
- Calculates sapling capacity using standard species-appropriate canopy spacing (e.g., 6–8 m for large canopy trees, 3–4 m for roadside/medians) — spacing values sourced from forestry-department planting norms, never hardcoded guesses.

**6.4 Micro-Site Native Species Recommender**

- Recommends climate-resilient native Indian species (Neem, Peepal, Banyan, Jamun, Gulmohar, Karanj, and other region-appropriate natives) matched to the specific spot type.
- Deep-rooted, wide-canopy species for parks and open plots; narrow-canopy, pollution-tolerant species for roadside medians and traffic islands; species list is data-driven per city's native flora database, not a fixed global list.

## 7. Module D — What-If Simulation & Impact Forecasting

**7.1 Virtual Plantation Simulator**

- A user clicks a barren hotspot, virtually "plants" a tree cluster or adds a green roof / cool pavement, and sees a simulated cooling curve (e.g., −1.2°C to −2.5°C) projected at 3-, 5-, and 10-year canopy-growth milestones.
- The cooling model is driven by published urban-forestry cooling coefficients and the site's actual canopy-capacity output from Section 6.3 — not a fixed stock number.

**7.2 Cooling Energy & Cost Savings Estimator**

- Converts the projected temperature drop into estimated reductions in peak residential/commercial AC electricity demand (kWh) and monetary savings (₹), using the zone's building density and regional tariff data.

**7.3 Carbon Sequestration & Air Quality Offset**

- Calculates tonnes of CO₂ and PM2.5 the proposed plantation will absorb annually, using per-species sequestration rates from the native species database (Section 6.4) at the simulated sapling count.

## 8. Module E — Public Health & Equity Overlay

**8.1 Sensitive Infrastructure Proximity Alerts**

- Automatically flags high-heat zones within 500 m of government schools, hospitals, old-age homes, and transit hubs (buffer computed from OSM points of interest), where pedestrian heatstroke risk is highest.

**8.2 Heat-Stress Equity Layer**

- Overlays socio-economic / informal-settlement density data (from census and municipal slum-survey sources) to prioritize neighborhoods where residents are least likely to have access to air conditioning or indoor cooling — ensuring the HGVI ranking doesn't just favor wealthier, more visible wards.

## 9. Module F — Civic Engagement & Governance Tools

**9.1 Crowdsourced Hotspot & Tree-Felling Reporter**

- Citizens drop a pin, upload geotagged photos of barren concrete stretches or illegal tree cutting, and submit ground-level thermal-comfort feedback. Reports feed a moderation queue and, once verified, overlay onto the main map as a live civic-data layer.

**9.2 Adopt-a-Zone & NGO Drive Tracker**

- Housing societies, corporates (CSR), and NGOs can claim a recommended priority zone, log plantation drives (date, species, count, photos), and track sapling survival via subsequent satellite NDVI passes over that exact polygon.

**9.3 One-Click Municipal Action Report (PDF/CSV Export)**

- Generates a downloadable, boardroom-ready proposal per ward: coordinates, HGVI severity ranking, recommended plantation boundaries, species list, and an estimated budget — every field pulled live from the ward's current data, never a template placeholder.

**9.4 Public API & Open Data Portal**

- A documented public API and bulk export (GeoJSON/CSV) of processed ward-level datasets for researchers, students, and civic developers to build on.

## 10. Interactive Map Requirements

The map is the product's center of gravity — every module (4 through 9) renders into or reads from the same single map instance, never a separate static screenshot.

| Requirement | Detail |
| --- | --- |
| Engine | Mapbox GL JS (vector tiles, WebGL rendering) as primary renderer; Leaflet as a lightweight fallback for low-end devices or when the Mapbox token is unavailable |
| Interactivity | Smooth pan/zoom/rotate/tilt; pinch-to-zoom on touch; keyboard navigation for accessibility |
| Live data only | All raster layers (LST, NDVI, NDBI, true-color) and vector overlays (wards, land-use, infrastructure) are fetched from live APIs (Section 13) at the current viewport and zoom — no static demo tiles, no mock GeoJSON |
| Performance | Tile caching and viewport-based lazy loading so panning across a city stays fluid; loading states shown as subtle skeleton shimmer, never a blank map |
| Clustering | Point data (citizen reports, adopted zones) clusters at low zoom and expands at high zoom to avoid marker clutter |
| Responsiveness | Full-bleed map on desktop; bottom-sheet stats panel on mobile instead of a sidebar |
| Legends & controls | Always-visible, collapsible legend matching the active layer's real value range; layer toggle, swipe slider, AOI tool, and 3D toggle all live in one unobtrusive control cluster |
| Attribution | Satellite/basemap and data-source attribution always visible per provider's license terms |

## 11. Design System & UI Guidelines

**11.1 Visual theme** Dark, data-forward, "mission control for the city" feel — confident and technical, not playful. The map and the data are the visual center of every screen.

**11.2 Color palette**

| Token | Value | Use |
| --- | --- | --- |
| Background | `#121212` | App background (dark mode, per the attached DESIGN.md) |
| Surface — cards/panels | `#1E1E1E` | Cards, panels, map control cluster |
| Surface border | `#2C2C2E` | Card borders, table row dividers, chart grid lines |
| Primary accent (data) | `#00E5FF` (cyan) | Charts, primary KPIs, action buttons, active layer/control states |
| Accent — alert / critical | `#FF453A` | Extreme-heat / high-severity HGVI zones, critical alerts |
| Accent — good / live | `#32D74B` | Cooling improvement values, "live data" status indicator |
| Text primary | `#FFFFFF` | Headings, key values |
| Text secondary | `#98989D` | Labels, captions |

This palette, its component styling, and its typography are taken directly from the project's attached **DESIGN.md** ("WattVision" dark-dashboard theme) and applied to NetraAI as the single source of truth for visual design — no separate purple/gradient theme is used.

**11.3 Typography**

- Headings: Inter, Semi Bold
- Numeric KPIs (°C, %, ha, ₹): a monospaced face (e.g., JetBrains Mono) so figures align and read as data, not prose
- Body: Inter Regular

**11.4 Interaction & motion**

- Simple, purposeful micro-interactions only: smooth layer cross-fades when toggling map layers, a soft cyan glow pulse on the active HGVI red-zone marker, cyan-fill progress bars on load, gentle hover-lift on cards and buttons.
- No decorative animation that doesn't communicate a state change (loading, success, alert, selection).
- Transitions kept short (150–250ms) so the interface feels responsive, not showy.

**11.5 Content rules (non-negotiable)**

- No filler subheadings or marketing copy — every label on screen names a real, functioning control or a real data value.
- No dummy images, no placeholder charts, no lorem-ipsum text anywhere in the shipped product — every number, chart, and map tile is wired to a live data source from day one, even in early builds (an empty/loading state is used instead of fake data).
- No hardcoded values — HGVI weights, species lists, cooling coefficients, and tariff rates are all pulled from configuration or live datasets so they can be updated per city without a code change.

**11.6 Core components**

- Interactive map (full-bleed) as the home screen
- Floating dark glass control cluster (layer toggle, swipe slider, AOI draw, 3D toggle) with a cyan active state
- Ward/zone detail bottom-sheet or side-panel with live stats and a "What-if simulate" button
- Red-zone ranked list view as an alternative to the map (sortable table)
- Action-report export modal

## 12. Technical Architecture

&#91;embedded content: data pipeline · sources to scoring to app, 5 stages\]

All external data is pulled on a scheduled basis into the ingestion layer, scored by the HGVI engine, and served fresh to both the web app's live map and the public API — nothing is pre-computed once and frozen.

**Stack**

- **Frontend:** React, Mapbox GL JS / Leaflet, Tailwind-based component system following the DESIGN.md dark/cyan theme (Section 11)
- **Backend:** Node.js or Python (FastAPI) services for the ingestion pipeline, HGVI scoring, and report generation
- **Data store:** PostGIS for vector/ward data and geospatial queries; object storage for raster tile cache
- **Config-driven scoring:** HGVI weights, canopy-spacing norms, and species lists live in a database/config service, never hardcoded in application code — editable per city deployment without redeploying
- **Auth & roles:** Citizen (report/view), NGO/CSR (adopt zone, log drives), Municipal (export reports, configure ward data), Admin (manage data sources and weights)

## 13. Third-Party APIs & Data Sources

| API / Source | Purpose | Notes |
| --- | --- | --- |
| Mapbox GL JS / Leaflet | Base map rendering, 3D extrusion, AOI drawing | Token supplied per environment via secrets manager, never committed to source |
| Microsoft Planetary Computer | STAC-catalog access to Sentinel-2/Landsat imagery for NDVI, NDBI, true-color layers | Public API, free tier for research use |
| OpenStreetMap (OSM) | Building footprints/heights, road networks, land-use tags, points of interest (schools, hospitals) | Used for land-use feasibility filtering and 3D extrusion |
| Google Earth Engine (GEE) | Large-scale historical raster processing for the time-lapse and seasonal/diurnal layers | Requires a GEE service account; processing runs server-side, results cached as tiles |
| NASA AppEEARS | Land Surface Temperature (LST) extraction from MODIS/VIIRS/Landsat | Earthdata Login token required; refreshed per NASA's token policy |
| Municipal GeoJSON (ward/PIN boundaries) | Administrative boundary overlay, the unit of all reporting | Sourced per-city from the municipal corporation's open data portal |

**Credential handling:** every API key above is treated as a secret — stored in environment variables / a secrets manager, rotated periodically, and never hardcoded into client-side or committed code. The Mapbox token and NASA Earthdata token referenced in the uploaded source material will be rotated before go-live and are excluded from this document.

## 14. Non-Functional Requirements

| Area | Requirement |
| --- | --- |
| Performance | Map tiles and ward stats load in under 2s on a typical broadband connection; AOI stat calculation returns in under 3s |
| Security | All API keys/tokens (Mapbox, NASA Earthdata, GEE service account) stored server-side in a secrets manager; never exposed in client-side bundles or committed to source control; keys rotated on a defined schedule |
| Scalability | Tile and stats caching layer scales to multiple cities/wards without re-architecture; ingestion jobs run independently per data source |
| Accessibility | WCAG 2.1 AA color contrast on the dark theme; keyboard-navigable map controls; screen-reader labels on all interactive elements |
| Data integrity | Every displayed figure traces to a named source and as-of date; no synthetic, estimated, or placeholder values shown as real data |
| Availability | Core map and ward-lookup experience target 99.5% uptime; graceful degradation to cached tiles if a live data source is temporarily unavailable |
| Localization | UI supports English and at least one regional language for the pilot city; currency shown in ₹ |

## 15. Assumptions, Open Questions & Phased Roadmap

**Assumptions**

- A pilot city with accessible municipal ward GeoJSON and willingness to share land-use/parcel data is identified before Phase 1 build-out.
- Required API access (NASA Earthdata, GEE service account, Mapbox) is provisioned and credentialed ahead of each phase, with keys rotated out of the material already shared in this project's working files.
- HGVI weighting and canopy-spacing norms are validated with a local forestry or urban-planning expert before the first public-facing ranked list ships.

**Open questions**

- [ ] Which city is the launch pilot, and who is the municipal point of contact for ward/parcel data?
- [ ] Does the pilot city have a forestry department API/dataset for native species and spacing norms, or does NetraAI ship a default list?
- [ ] What is the moderation workflow and SLA for crowdsourced hotspot/tree-felling reports?

&#91;embedded content: phased roadmap · 4 phases, 1 gate\]

Phase 1 ships the map engine and HGVI ranking for a single pilot city; Phase 2 adds forecasting; Phase 3 opens it to citizens and NGOs; Phase 4 opens the API and expands to further cities.
