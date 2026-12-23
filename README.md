# Skycards Radar for Flightradar24

Unofficial Chrome extension that marks aircraft on the Flightradar24 live map by
their Skycards rarity, and flags aircraft types Skycards doesn't know yet.

Not affiliated with Flightradar24 or Skycards. It only reads what the FR24 page
has already loaded and draws on top of the map. It does not touch the game,
your FR24 filters, or your account.

## Install

1. Unzip this folder somewhere permanent.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick the folder.
4. Open https://www.flightradar24.com/. The panel docks into FR24's left-side
   widget stack (or floats top left if widgets are hidden).
5. In FR24's map settings, turn on **Aircraft labels** and tick **Type**, then
   reload. Without this FR24 doesn't send aircraft types and nothing can match.

## Features

- Rarity filter: Common, Uncommon, Scarce, Rare, Ultra, Fantasy, Historical
- Unknown types: aircraft whose type code isn't in the Skycards Airpedia
- Minimum rarity, military only, show/hide labels
- "Skip types I already have" with a paste-in list (or the ✓ button per row)
- List of matches grouped by type, rarest first; click a row to centre the map
  on that aircraft (click again to step through others of the same type)
- New matches pulse on the map; optional sound; match count on the toolbar icon
- "Copy type codes" copies the Airpedia types that pass your settings, 99 at a
  time, for pasting into a Flightradar24 filter or alert
- Settings stay in step across open Flightradar24 tabs
- "Update data" pulls the latest aircraft list from the community project
  https://github.com/Skycards/Changes

## Look

The panel is built as a Flightradar24 map widget: same header bar, grey
surfaces, cards and chips as FR24's left-side widgets (sizes and greys measured
from the live site), in the page's own font. It inserts itself into FR24's
widget stack as the last widget (it needs at least two FR24 widgets on screen
to find the stack; otherwise it floats next to them). Drag the header to pull
it out and float it anywhere; double-click the header to put it back.

Accent and rarity colours are the Skycards app's: yellow `#ffcd75`, common
`#60a9d6`, uncommon `#4dbf8a`, scarce `#ffe783`, rare `#fda559`, ultra
`#ff4b7b`, fantasy `#b23000`, historical `#a37454`. Types not in the Airpedia
are white.

## How rings follow aircraft

Measured on the live site: Flightradar24 draws each aircraft icon about 9.3
seconds behind its newest data position, along the timestamped position
history each aircraft carries. The rings play back the same history with the
same delay. Every couple of seconds, while the map is still, the extension
finds a yellow icon in FR24's aircraft layer and re-measures the delay.

If rings drift, open Filters, press "Record diagnostics (15 seconds)" with one
to three moving aircraft in view, then press it again to copy the result.

## Files

- `manifest.json`   extension definition (Manifest V3)
- `page.js`         runs in the FR24 page: reads aircraft, matches, draws rings
- `bridge.js`       settings, the panel UI, passes data to `page.js`
- `background.js`   loads and updates the aircraft data
- `data/models.json` bundled snapshot of Skycards aircraft types and rarity

## Limits

- It highlights matches; it does not hide the other aircraft from FR24's map.
- It depends on FR24's page internals (its aircraft store and Google Maps
  instance). If FR24 changes its site, `page.js` (`findStore`, `hookMaps`) is
  the place to fix.
- Codes on Skycards' own ignore list (ground vehicles, non-ICAO codes) are also
  missing from the Airpedia. They are left out of "Not in Airpedia" unless you
  tick "Include Skycards' ignored codes".
