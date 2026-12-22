# Sun-side

Which side of the bus, train or metro stays in the shade? Pick a transport, from, to and the times, and get an answer like "Sit on the left: 80% shade" with the route on a map. A second tab shows the sun's path through the day at any place you tap.

Built for India: place search is limited to India and every time is Indian Standard Time.

## Run it

```sh
npm install
npm run dev          # local server
npm test             # unit tests
npm run build        # type check, then build to dist/
npm run check:trips  # live check of real trips against the public servers
```

Needs Node 24 or newer: `check:trips` runs TypeScript directly.

There is no backend. The build in `dist/` is static and uses relative paths, so it works at any address. `.github/workflows/deploy.yml` publishes it to GitHub Pages on every push to `main`; in the repository settings, set Pages to deploy from GitHub Actions.

## How the answer is worked out

1. A router gives the path. Every transport ends up in one format: points, plus the time you reach each one.
2. The arrival time stretches the path to the real trip length. Without one, the trip length is estimated and the answer says so.
3. For each segment: the direction of travel, and the sun's direction and height at that place and moment. Segments with the sun below the horizon are skipped.
4. `sin(sun direction - direction of travel)` above 0 means the sun is on the right, below 0 on the left.
5. Each segment's weight is its time x `cos(sun height)` x how side-on the sun is. A high sun hits the roof, and a sun straight ahead hits neither side.
6. Sit on the side with less weight. "80% shade" means 80% of the side-on sun lands on the other side. When the sides are within 10% of each other, or there is hardly any side-on sun, the answer is "either side is fine".

Left and right are as you face the direction of travel.

## Where the routes come from

| Transport | Router | Notes |
| --- | --- | --- |
| Bus, cab, auto | [OSRM](https://project-osrm.org/) demo server | Car routing; OSRM's segment times set the pace along the way. |
| Train, local train | [BRouter](https://brouter.de/), `rail` profile | Path only. BRouter's times are not timetable times. |
| Metro, tram | BRouter, `rail` profile | Best effort, see below. |
| Ferry, or no route found | Straight line | Marked approximate. |

Place search is [Photon](https://photon.komoot.io/). A state is named in search results only for places the data files under India. If it stops answering, the search box offers a backup search on [Nominatim](https://nominatim.org/), which runs only when asked for, as its usage policy forbids search-as-you-type. The sun's position is [SunCalc](https://github.com/mourner/suncalc). The map is described in the next section.

All of these servers are shared and free, with no guarantees. The app searches only after a pause in typing, keeps routes for the browser session, and falls back to a straight line when a router does not answer.

## The map and India's boundary

The map must show India's boundary as the Survey of India draws it: all of Jammu and Kashmir and Ladakh, including Gilgit-Baltistan and Aksai Chin, and all of Arunachal Pradesh. OpenStreetMap data, and so every map drawn straight from it, shows borders where control lies on the ground instead, with the Line of Control and the Line of Actual Control as borders. **Do not use standard OpenStreetMap tiles, or any ready-drawn tiles, in this app.**

How the map meets this:

- The base map is [OpenFreeMap](https://openfreemap.org) vector tiles, drawn in the browser by [MapLibre GL](https://maplibre.org/) inside [Leaflet](https://leafletjs.com/), with a pinned copy of the "Liberty" style (`src/ui/basemap/liberty.json`).
- `src/ui/basemap/style.ts` removes every border line of every level from that style, and every state and province label, so nothing about borders comes from OpenStreetMap data.
- The only international boundary drawn is `public/india-boundary.geojson`: the land boundary from the DataMeet India community's `india-soi.geojson`, dissolved from Survey of India state maps (CC BY-SA 2.5 India / ODbL). `scripts/build-boundary.mjs` rebuilds it.
- `src/ui/basemap/basemap.test.ts` fails the build if a border layer or state label comes back, or if the boundary file stops enclosing Gilgit, Skardu, Aksai Chin and Arunachal Pradesh.

A border can be read off the words on a map as easily as off a line, so the labels follow rules too (all in `style.ts`, all held by the same tests):

- Every name is shown once, in Latin letters. The stock style adds the local script under each name, which is Urdu in Pakistan-occupied Kashmir and Chinese in Aksai Chin, and that alone traces the Line of Control.
- No road-number shields anywhere. The data carries Pakistan's and China's road numbers ("N-35", "G219") on roads inside India's boundary.
- Inside the Pakistan-occupied area only the names of cities, towns and villages are shown: Gilgit, Skardu, Muzaffarabad, the names India uses too. Road names, offices, banks and other points of interest there are hidden.
- Inside Aksai Chin and the Shaksgam valley nothing is labelled; the names in the data there are China's. The two counties China declared over part of Ladakh in 2024 are not named either.
- The outlines of those areas are in `src/ui/basemap/occupied-areas.json`, built by the same script: whatever lies inside India's boundary and inside the ground Natural Earth's default edition gives to Pakistan or China. That inner line is good to a few kilometres and is never drawn.

Limits: the map data itself is OpenStreetMap's, so what is mapped and how densely still differs from place to place, and a place search can return a village in the occupied area with the district name Pakistan gives it. The boundary is traced from state maps, so it is accurate to a few hundred metres and fades out past zoom 12, where it would sit badly on streets. Other countries' borders with each other are not drawn, and neither are state boundaries. This follows the published Survey of India depiction as closely as an open dataset allows; it is not a certified Survey of India product. If the app needs a certified map, the base map should come from a licensed Indian provider such as Mappls, which needs an API key.

### Metro

An interchange has one station node per line, and BRouter starts on whichever track is nearest the point it is given. So for a metro trip the app also tries the other station nodes within 600 m of both ends (at most five requests), cuts out any stretch where the route runs up a line and straight back, and keeps the most direct result. If the best route is still more than 1.6 times the straight-line distance, or there is no connected track, it draws a straight line and says so.

Trips that change lines usually have no connected track and fall back to the straight line. Underground stretches are not detected.

## Known limits

- Trains can take a different line from the one BRouter picks. Add a station on the way to pin it.
- Some trains reverse at a station on the way. After that, left and right swap; the app only warns about this.
- The sun path assumes a clear, flat horizon. Hills, buildings and clouds are ignored.
- Not built: train-number lookup, timetables, flights, accounts, a Hindi interface, and the moon path (planned next; the path code already takes any body's position).

## Layout

- `src/core/` sun-side maths, the sun path, time and geometry helpers. No network, fully tested.
- `src/routes/` one adapter per router, timing, the straight-line fallback and the session route store.
- `src/places/` place search.
- `src/ui/` the form, the answer, the map and the sun dial. `src/ui/basemap/` is the map style and its boundary rules.
- `scripts/build-boundary.mjs` rebuilds India's boundary file from its sources.
- `scripts/check-trips.ts` the live check.
