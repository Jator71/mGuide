<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="branding/mguide-wordmark-transparent.svg">
    <img src="branding/mguide-wordmark-light.svg" alt="mGuide" width="420">
  </picture>
</p>

# zap2xml

Automate TV guides to XMLTV format. Easy to use, up-to-date. See below for getting started.

> **A note on this fork:** This project traces back to the original zap2xml work by Jef LeCompte ([@jef](https://github.com/jef)), and this fork also builds on the many improvements Jesse Mann ([@jesmannstl](https://github.com/jesmannstl)) made in his version. I'm maintaining this fork for my own use and will do my best to keep it alive and honor the work that came before it. Thank you to Jef and Jesse for what they contributed.

A version of the original Perl implementation is preserved in the [historical-perl branch](https://github.com/JCBird1012/zap2xml/tree/historical-perl) if you're interested in that.

## Getting started

See the [Wiki](https://github.com/JCBird1012/zap2xml/wiki) for guides on [Installation in node.js](https://github.com/JCBird1012/zap2xml/wiki/Installation), [How to Run](https://github.com/JCBird1012/zap2xml/wiki/How-to-Run), [Scheduling](https://github.com/JCBird1012/zap2xml/wiki/Scheduling), and [using Docker](https://github.com/JCBird1012/zap2xml/wiki/Using-Docker).

Need help? See [Finding a lineup](https://github.com/JCBird1012/zap2xml/wiki/Finding-a-Lineup-ID) or [Dish and DirecTV lineups](https://github.com/JCBird1012/zap2xml/wiki/US-Dish-Directv-Lineups), or drop a line in the [Discussions](https://github.com/JCBird1012/zap2xml/discussions).

## mGuide: web admin in Docker (port 3322)

mGuide is the web admin the Docker image starts by default. It builds the guide on a
schedule and serves the files over HTTP, so Dispatcharr (or Plex, Jellyfin, Channels)
can download them.

### Install with Portainer

1. **Sign Portainer in to ghcr.io**, unless you did that for mHub already. On GitHub, make a
   [classic token](https://github.com/settings/tokens/new?scopes=read:packages&description=Portainer) with only
   `read:packages` ticked. In Portainer, open **Registries**, **Add registry**, **Custom registry**, enter the URL
   `ghcr.io`, turn on **Authentication**, and enter your GitHub user name and the token. If the image has been made
   public on GitHub, skip this step.
2. **Add the stack.** Open **Stacks**, **Add stack**, name it `mguide`, choose **Web editor**, paste
   [`docker/portainer-stack.yml`](docker/portainer-stack.yml), and set your time zone.
3. Click **Deploy the stack**, then open `http://<server-ip>:3322/`.

Everything mGuide saves is in `/opt/docker/mGuide/data` on the server.

**To update:** open the stack's **Editor**, click **Update the stack**, and turn on **Re-pull image and redeploy**. To stay
on a version, put its number in the stack instead of `latest`.

#### Moving an install that was built on the server

This keeps the settings, lineups, shells, logos, the Schedules Direct account, the guide and its address. Get the stack
ready first, and take over what you changed in the old `docker-compose.yml` or `docker-compose.override.yml`, such as a
password.

If the old folder is **somewhere else**, such as `/opt/docker/zap2xml`, copy its data. The old folder isn't changed:

```sh
cd /opt/docker/zap2xml && \
test ! -e /opt/docker/mGuide/data && \
sudo docker compose down && \
sudo mkdir -p /opt/docker/mGuide && \
sudo cp -a data /opt/docker/mGuide/ && \
sudo diff -r data /opt/docker/mGuide/data && \
echo "Copied. Deploy the stack now."
```

If it **already is `/opt/docker/mGuide`**, the data is in the right place, and this only makes a spare copy:

```sh
cd /opt/docker/mGuide && \
test ! -e data-before-portainer && \
sudo docker compose down && \
sudo cp -a data data-before-portainer && \
sudo diff -r data data-before-portainer && \
echo "Copied. Deploy the stack now."
```

Then deploy the stack. **To go back,** remove the stack in Portainer (this leaves the data folder alone) and run
`sudo docker compose up -d` in the old folder. In the second case, first move `data` aside and rename
`data-before-portainer` to `data` if you want the settings from before the move.

### Install without Portainer

This builds mGuide on the server and keeps its data in `data`, in the folder you cloned it to. To update, run
`git pull && docker compose up -d --build` there.

```sh
git clone https://github.com/Jator71/mGuide.git && cd mGuide
docker compose up -d --build
```

**Moving from mXML:** mGuide used to be mXML on port 7171. Install it in a new folder, then in the new admin
use Import/export to load the settings and shells files exported from mXML. Point Dispatcharr / Channels at the
new 3322 address, then stop the old `mxml` container.

Open `http://<server-ip>:3322/` and:

- **Schedule**: refresh every 1, 3, 6, 12 or 24 hours, and pull 1, 3, 7 or 14 days of guide data.
- **Add a lineup**: Gracenote (find the lineups for a ZIP and pick one), Schedules Direct,
  Stirr (from its own guide API), or Custom, which is any XMLTV URL or file (see [Links for custom lineups](#links-for-custom-lineups)).
- **Lineups**: open one to see its channels (name, number, Gracenote ID, key/call sign) and tick
  the ones to include. Lineups with nothing ticked are skipped.
- **Schedules Direct** (optional, needs a [paid account](https://www.schedulesdirect.org/)): pick it under
  **Add a lineup**, sign in, and press **Add to mGuide** next to a lineup in your account. If yours isn't there,
  find it by ZIP / postal code and add it to the account first. mGuide only downloads the channels you tick (or use
  in a shell), and after the first time only what changed. Its listings come without programme pictures.
- **Build guide now** runs a build right away; otherwise it follows the schedule.

Each build writes `guide.xml` and `guide.xml.gz` (all lineups merged) plus one file per lineup:

- `http://<server-ip>:3322/xmltv/guide.xml.gz` (use this in Dispatcharr)
- `http://<server-ip>:3322/xmltv/guide.xml`

Settings, channel lists and guide files are kept in the `/data` volume (`./data` in the
compose file). To start from an existing YAML config, copy it to `./data/streaming.yml`
before the first start and its lineups and channel lists are imported. Set
`ADMIN_PASSWORD` to password-protect the admin page (the `/xmltv/` files stay open), and
`ADMIN=false` to get the old command-line loop instead of the admin.

The admin shows the mGuide version under its name and checks GitHub every 6 hours; when a
newer version is out, an ⬆ icon appears next to it with the update steps for Portainer and the command line. Set
`UPDATE_CHECK=false` to turn the check off.

**Programme artwork** (Schedule section, or `--artwork` / `ARTWORK` for the command line):
`auto` keeps each source's own pick, `portrait` prefers posters and `landscape` prefers
banners/16:9 stills. When a programme has no image in that shape, its usual image is used.
Pluto and Plex send several shapes. For Gracenote the other shape is looked up on
Gracenote's image server once per show and remembered in `data/cache/artwork.json`.
FAST feeds (Stirr, LG, Samsung, …) usually have a single image, which is used as is.

### Links for custom lineups

Most free streaming services used to be built in. To add one now, pick **Custom** under **Add a lineup** and paste its link.
Community projects publish these files, so a link can change or stop.

| Service | Link |
| --- | --- |
| Plex | `https://raw.githubusercontent.com/matthuisman/i.mjh.nz/master/Plex/us.xml.gz` |
| Pluto TV | `https://raw.githubusercontent.com/matthuisman/i.mjh.nz/master/PlutoTV/us.xml.gz` |
| LG Channels | `https://raw.githubusercontent.com/BuddyChewChew/lg-playlist-generator/main/LG_Channels_EPG_output/LG_Channels_US.xml` |
| TCL TV+ | `https://raw.githubusercontent.com/BuddyChewChew/tcl-playlist-generator/refs/heads/main/tcl_epg.xml` |
| Xumo Play | `https://raw.githubusercontent.com/BuddyChewChew/xumo-playlist-generator/main/playlists/xumo_epg.xml.gz` |
| Samsung TV Plus | `https://raw.githubusercontent.com/matthuisman/i.mjh.nz/master/SamsungTVPlus/us.xml.gz` |
| Local Now | `https://raw.githubusercontent.com/BuddyChewChew/localnow-playlist-generator/refs/heads/main/epg.xml` |
| Rakuten TV | `https://raw.githubusercontent.com/BuddyChewChew/RakutenTV/main/epg.xml` |

Stirr is still built in, because it has no XMLTV file that we know of. Lineups made while the others were built in go
on working.

To replace such a lineup with a custom one, delete it first and give the new one exactly the same name, because shells
find their lineups by name. Then tick its channels again. LG's guide is short, so set its refresh to every 3 hours.
Channels that aren't in a shell get a new ID in `guide.xml` (`xmltv-…` instead of `xumo-…`, for example), so players
have to be matched to them again.

### XML shells (one channel from several sources)

A shell is one guide channel fed by several sources: channels in your lineups, or any
extra XMLTV URL or file. On each build mGuide scores every source and the shell gets the
most complete one: most hours of real programmes from now forward first, then (when
they're within an hour) the richest details. `mode: blended` also fills gaps in the best
source from the others, without overlaps. In both modes, details a programme lacks (picture,
description, episode, categories, rating, air date) are filled in from another source that has
the same show at the same time, so a source with 14 days and no pictures gets pictures for the
days another source covers. Titles must match apart from spelling details (case, punctuation,
"The", "(New)"), start times may differ by up to 10 minutes, and nothing is taken from a
different episode. Untick **Fill in missing pictures and details** on a shell
(`borrow: false`) to turn this off. Each source can have its own time `offset`
in minutes, and a source that fails to download falls back to its last good copy, or to
the other sources.

Manage shells in the admin page's **XML shells** section: add a shell, pick its sources (a
ticked channel from any lineup, or an XMLTV URL or file), set Whole or Blended and each
source's offset, and tick **Locked** once you've checked it (locked shells can't be edited
or deleted until unlocked). Each source shows its hours ahead and richness from the last
build. Shells are saved in `./data/shells.yml`, which you can also edit by hand (see
[`shells.example.yml`](shells.example.yml)). A shell's ID is the Gracenote station ID when known, otherwise its name
(`bbc_adventure`); mGuide writes it into the file on the first build and never changes it.
`locked: true` marks a shell you've checked. Shell channels replace the lineup channels
they use in `guide.xml`, and are also written on their own to `shells.xml(.gz)`. Without
a `shells.yml`, builds are exactly as before.

A shell uses its best source's logo unless you give it one: paste a **Logo URL**, press
**Upload logo** (PNG, JPG, GIF or WebP; kept in `./data/logos` and served at `/logos/` without a
password), or press **Find logo** to pick one from the
[iptv-org](https://github.com/iptv-org/api#logos) list. Upload while the admin page is open at
the server's IP address, because that address goes into the guide for your TV apps to use. The
shells export holds logo addresses, not the uploaded pictures, so back up `./data/logos` too.

### Keeping mTuner in step

**mTuner audit** compares mTuner's playlist with your shells. mTuner channels without a shell can get one, and empty
shell fields can be filled from mTuner. Where both have a value and they differ, the shell goes first: tick the
correction and mGuide writes it to mTuner (0.3.16 or later), so the playlist and `guide.xml` agree for any player that
reads both. The `tvg-id` in mTuner's playlist is then the shell's ID, which is the channel ID in `guide.xml`.

With mHub, the order is mHub, then mGuide, then mTuner. mHub corrects both, after you approve it there, through
`POST /api/corrections` with `{ "corrections": { "<shell ID>": { "name", "channelNumber", "logoUrl", "stationId" } } }`.
Only filled-in values are taken, and locked shells and shell IDs never change.

## Finding the exact lineup IDs Gracenote uses

Lineup IDs copied from other sites (for example `USA-PHILO-X` or `USA-YTBE566-X` for streaming services) don't always match what Gracenote's grid expects, and Gracenote then answers with `No channels available`. To see the exact IDs for your area:

```sh
bun dist/index.js --findLineups --country=USA --postalCode=10001
# Docker: docker run --rm -e FIND_LINEUPS=true -e POSTAL_CODE=10001 <image>
```

Use the `LINEUP ID` value as `lineupId`, and if needed `HEADEND ID` / `DEVICE` as `headendId` / `device` (`--headendId`, `--device`, or `HEADEND_ID` / `DEVICE`). When a lineup returns no channels and a `postalCode` is set, zap2xml does this lookup automatically and retries with the matching provider's IDs.

## Streaming services (Philo, YouTube TV, Sling, ...)

Gracenote's free guide has no lineups for streaming services, so they won't show up in `--findLineups`. Most of their channels are ordinary cable networks, though, so you can take a cable or satellite lineup that carries them (the national DirecTV lineup `USA-DITV-DEFAULT` carries most) and keep only the channels your service has:

```sh
# see what's in the lineup
bun dist/index.js --lineupId=USA-DITV-DEFAULT --postalCode=10001 --listChannels
# keep only some channels (call signs, channel numbers, channel IDs or names)
bun dist/index.js --lineupId=USA-DITV-DEFAULT --postalCode=10001 --channels="AMC,HGTV,FOOD,DISC" --outputFile=philo.xml
```

In YAML, `channels` can be a list. With Docker, use the `CHANNELS` environment variable.

## Plex and Pluto TV free channels

Plex's free live channels aren't in Gracenote either. Set `source: plex` (or `--source=plex`, `SOURCE=plex`) to fetch their guide from Plex instead, and use `channels` to pick channels by name; `--listChannels` lists them all. A Plex token is optional (`plexToken`, `PLEX_TOKEN`); without one zap2xml asks Plex for an anonymous token.

Pluto TV works the same way with `source: pluto` (no token needed). Its channels can be picked by name or Pluto channel number.

Schedules Direct works with `source: schedulesdirect`, its own lineup ID as `lineupId` (for example `USA-NY12345-X`), and your account in the `SD_USERNAME` and `SD_PASSWORD` environment variables.

```yaml
listings:
  - name: DirecTV for Philo
    lineupId: USA-DITV-DEFAULT
    postalCode: "17055"
    channels: [AMC, HGTV, FOOD]
    outputFile: philo.xml
  - name: Plex
    source: plex
    channels: ["24 Hour Free Movies", "Heartland"]
    outputFile: plex.xml
  - name: Pluto TV
    source: pluto
    channels: ["Pluto TV Westerns", 120]
    outputFile: pluto.xml
merge:
  enabled: true
  outputFile: all.xml
```

## Multi-listing YAML config

Use `--config=path/to/listings.yml` to fetch multiple TV lineups in a single run. See the [Multi-Listing Config](https://github.com/JCBird1012/zap2xml/wiki/Multi-Listing-Config) wiki page for the full YAML format, precedence rules, and Docker setup.

## Merging listings into one file

Add `--merge` to also write every listing combined into a single XMLTV file. Channels are deduplicated by channel ID, and programmes by channel and start time, so stations carried by more than one lineup appear once.

```yaml
listings:
  - name: dtv
    lineupId: USA-DITV751-X
    postalCode: "80020"
    outputFile: dtv.xml
  - name: ota
    lineupId: USA-OTA80020
    postalCode: "80020"
    outputFile: ota.xml

merge:
  enabled: true
  outputFile: merged.xml
  keepIndividual: true
  dedupe: first
```

| Option | Env | Description |
| --- | --- | --- |
| `--merge` | `MERGE` | Write all listings combined into one file |
| `--mergeOutputFile=FILE` | `MERGE_OUTPUT_FILE` | Merged file name (implies `--merge`, default `merged.xml`) |
| `--mergeDedupe=MODE` | `MERGE_DEDUPE` | Which duplicate to keep: `first` (default) or `last` |
| `--noKeepIndividual` | `MERGE_KEEP_INDIVIDUAL=false` | Only write the merged file, skipping per-listing files |

By default the per-listing files are still written alongside the merged one. This works in single-listing mode too, though with one listing the merged file is just a copy.

## Recent Updates

### (2025-08-20)

* Changed default Sort option to the Channel Number in Lineup if available
* Added '--stationid' to sort the previous way by StationID
* Added `--sortname` to sort by the Call Sign

### (2025-08-18)

* Changed URL pull to match output from page when stopped working
* Added Display Name with Channel Number and Call Sign to mirror previous Perl Script
* Added `--nextpvr` option to list Channel Number Call Sign first

### (2025-08-09)

* Restored `<episode-num system="dd_progid">` tag that Plex uses that was missing.
* Fixed Sorting so output is listed by Channel ID (common station/gracenote id) then by date/time.

### (2025-08-07)

* Reordered Program fields to match original Perl script output
* `--postalCode` not required as long as Country and lineup Id correct except Over the Air
* Moved `<date>` above `<category>` to match original Perl output.  Corrected where Movie Release Year is properly displayed.
* Added `<length>` tag.
* Updated channel logo no longer has fixed width so can display in better quality

### (2025-08-06)

* Added Valid Country Codes that can be used
* Added `--mediaportal` option to use `<episode-num system="xmltv_ns">` before others so Media Portal will display Season/Episode properly

### Changes from jef's [original](https://github.com/jef/zap2xml) (by [jesmannstl](https://github.com/jesmannstl/zap2xml))

* Added Category if available (Movie, Sports, News, Talk, Family etc)
* Added Category "Series" to all programs that did not return a category
* Added additional Season Episode formats for various players
* Added year as Season for programs that only list an episode number like daily cable news
* Added `<date>` tag to all programs without an aired date normalized to America/New York
* Added xmltv_ns with the date aired as Season YYYY Episode MMYY to Non Movie or Sports with no other Season/Episode like local news so would have the ability to record as Series is most players.
* Added URL to program details from old Perl function.
* Added --appendAsterisk to add * to title on programs that are New and/or Live
* Added `<previously-shown />` tag to programs that are not `<New>` and/or `<Live>`
* Updated `affiliateId` after `orbebb` stopped working
* Updated Docker with these changes use APPEND_ASTERISK: TRUE for the --appendAsterisk option

### Changes in this fork from jessman's [fork](https://github.com/jesmannstl/zap2xml)

* Docker image uses [Bun](https://bun.com) runtime instead of Node.js - smaller image, and probably some (likely unnoticeable with typical use) performance/memory usage improvements!
* Ability to fetch multiple lineups using a single `zap2xml` instance - no longer have to run multiple containers to fetch multiple lineups! (see [Multi-Listing Config](https://github.com/JCBird1012/zap2xml/wiki/Multi-Listing-Config))
* `--merge` combines all listings into one deduplicated XMLTV file, so you don't need a separate merge step for multi-lineup setups
