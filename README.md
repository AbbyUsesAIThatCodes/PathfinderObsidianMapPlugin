# Golarion Map for Obsidian

The PathfinderWiki's interactive map of Golarion inside your Obsidian vault. You can pin your notes to places, drag the pins around, and link from notes straight to a spot on the map.

> **Prototype (0.1.0).** It works, but expect rough edges.

## What it does

- **The full PathfinderWiki map** in an Obsidian tab. It has the same vector tiles, styling, labels, icons and globe view as [map.pathfinderwiki.com](https://map.pathfinderwiki.com).
- **Timeline slider ⏳.** Golarion has changed a lot since 4608 AR. Nations rose and fell, the Worldwound opened and closed, and borders were redrawn. The slider in the top-left corner shows borders and nation and region names as they were in each of the map's 17 eras, the same ones the official site uses. Use **‹ ›** to step one era at a time and **Today** to jump back. The map remembers the year you last chose.
- **Pins from your notes.** Any note with a `golarion: [lat, lng]` property shows up on the map.
  - Click a pin to open its note.
  - Hover over a pin to preview the note.
  - Right-click a pin to copy a link to it, change its colour, or remove it from the map.
- **Editing.** Turn on the ✏️ button in the map's header to drag pins to new places. Their frontmatter updates as you drag. Right-click the map, or click it while editing, to:
  - make a **new note here**,
  - **pin an existing note here**,
  - or **copy a link to this spot**.
- **Wiki places.** Click a city or other place from the wiki to see its PathfinderWiki summary. From there you can **make a note for this place**, already pinned and linked to the wiki article, or open your note if you already have one.
- **Links from notes to the map.** These are ordinary `obsidian://` links, so they work in reading view, live preview, and even from outside Obsidian:
  ```markdown
  [Absalom](obsidian://golarion-map?note=Places/Absalom)          <- jumps to that note's pin
  [Kortos](obsidian://golarion-map?lat=31.2&lng=-0.6&zoom=7)       <- jumps to a spot
  [Cheliax, 4710](obsidian://golarion-map?lat=40&lng=-25&zoom=5&year=4710)   <- ...as it was in 4710 AR
  [The Inner Sea in 4700](obsidian://golarion-map?year=4700)       <- only changes the year
  ```
  A link copied from the map while you look at an earlier era includes that `year=` automatically.
  A link to a spot marks it with a short glowing ring. A link to a note's pin makes the pin pulse.
- **Search.** Use 🔍 in the map header, or the command *Search places on the map*. It searches your pins and the wiki's roughly 4,000 places, as they were in the era you are viewing. Places from other eras still show up, marked ⏳ with their era, and picking one moves the slider there.
- **Commands:**
  - Open map
  - Show this note on the map
  - Pin this note at the centre of the map
  - Insert link to the current map view
  - Copy map link for this note's pin
  - Show the map in another year… (type a year such as `4707`)
  - Toggle pin editing
  - Download or update the offline map

### Pin frontmatter

```yaml
---
golarion: [44.09723, -27.16403]   # latitude, longitude ("44.09723, -27.16403" works too)
golarion-zoom: 10                 # optional: zoom used when jumping to this pin
golarion-color: "#c0392b"         # optional: pin colour
---
```

You can rename the property (`golarion`) in settings.

## Where the map data comes from

Pick one of three sources in the plugin settings. None of them needs a server of your own, except the last one.

| Source | How it works | Platforms |
|---|---|---|
| **PathfinderWiki (online)**, the default | Streams the parts of the map you look at from map.pathfinderwiki.com. | Desktop and mobile |
| **Offline copy** | *Download / update* in settings saves the current map build (about 700 MB) to disk. The plugin then reads only the bytes it needs from the file. | Desktop |
| **Your own server** | `server/serve.mjs` serves an offline copy over your home network, so phones and tablets can use it too. | Desktop and mobile |

Every few days the PathfinderWiki publishes a new build of the map. *Download / update* checks for one first and only downloads when there is something new.

### Serving an offline copy to other devices

```bash
node server/serve.mjs "<vault>/.obsidian/plugins/golarion-map/mapdata" --port 8765
```

In the plugin settings on the other device, choose **Your own server** and enter `http://<computer's address>:8765`. The server only reads files and has no login, so keep it on a network you trust.

## Installing (manual, for now)

1. `npm install`, then `npm run build`.
2. Copy `main.js`, `manifest.json` and `styles.css` into `<your vault>/.obsidian/plugins/golarion-map/`.
3. In Obsidian, go to **Settings → Community plugins** and turn on **Golarion Map**.

For development, `OBSIDIAN_PLUGIN_DIR=<that folder> npm run dev` rebuilds on every change and copies the files over.

The `demo-vault/` folder is a ready-made test vault with a few pinned places (Absalom, Magnimar, Sandpoint, Korvosa). Build with `OBSIDIAN_PLUGIN_DIR=demo-vault/.obsidian/plugins/golarion-map` and open the folder as a vault.

## Development

- `npm run harness` runs the map core (tiles, style, pins, wiki popups, search) in a plain browser at `http://localhost:8790/?src=proxy`, without Obsidian. Use `?src=http://localhost:8765` to test against `server/serve.mjs` instead.
- `npm run download -- <folder>` makes an offline copy from the command line.
- `npm test` runs the checks for the timeline, search-by-era and links.

### Where the timeline's years come from

The tiles only know era numbers (`timeIndex`: 0 is the present, −1, −2… are earlier eras). The years each number stands for are built into the official site's JavaScript. The plugin looks for them in this order:

1. `timeline.json` in an offline copy, which the downloader saves.
2. The official site's JavaScript, read when the map opens.
3. A snapshot built into the plugin, used only when neither of the above is available.

So the slider stays in step even when the PathfinderWiki adds a new era.

The source is laid out like this:

```
src/data/       where map files come from: HTTP, local disk, downloader
src/map/        MapLibre setup, tile protocols, pin layer (no Obsidian code)
src/notes/      frontmatter pins
src/view.ts     the map tab: menus, popups, search, editing
src/main.ts     plugin wiring: commands, links, settings, data source
server/         optional tile server
```

## Credits and licence

- Map data and styling come from the [PathfinderWiki mapping project](https://github.com/pf-wikis/mapping) (CC BY-NC-SA 4.0). It is based on GIS data by John Mechalas and was first made into an interactive map by Oznogon. Place coordinates come from the editors of PathfinderWiki articles.
- Parts of the tile-reading code are adapted from that project. So this plugin is shared under **CC BY-NC-SA 4.0** too: it must stay free, credit its sources, and use the same licence if you change and share it.
- This plugin uses trademarks and/or copyrights owned by Paizo Inc., used under Paizo's [Community Use Policy](https://paizo.com/licenses/communityuse). We are expressly prohibited from charging you to use or access this content. This plugin is not published, endorsed, or specifically approved by Paizo.
- [MapLibre GL JS](https://maplibre.org) (BSD-3-Clause), [PMTiles](https://github.com/protomaps/PMTiles) (BSD-3-Clause), [fflate](https://github.com/101arrowz/fflate) (MIT).

The default source streams from a site run by volunteers. If you plan to use the map heavily or share this plugin, an offline copy is kinder to their server. Coordination happens in `#golarion-mapping` on the PathfinderWiki Discord.
