# Changelog

# mGuide v0.6.1 (2027-01-02)

- The admin page loads much faster over a slow connection, such as a VPN: what it loads is now compressed to about a
  tenth, and what it asks for every 5 seconds is much smaller.
- Fix: pages stopped responding while a guide was being built. Builds now run in a process of their own, and take much
  less time.
- Opening a shell, a lineup or the list of all channels is faster with thousands of channels. Long lists show the rest as
  you scroll, and a shell source's channel list is filled in when you open it.
- A source that doesn't answer can't hold up the page any more: after 30 seconds the page says so and goes on, and
  **All channels** shows the other lineups, and that one's saved list if it has one. Downloads stop after 3 minutes.

# mGuide v0.6.0 (2026-12-28)

- **Add a lineup** has three built-in sources: Gracenote, Schedules Direct and Stirr. Everything else is **Custom**: any
  XMLTV URL or file. The links for the services that used to be in the list are in the README, under "Links for custom
  lineups".
- Lineups you already have from Plex, Pluto TV, LG Channels, TCL TV+, Xumo Play, Samsung TV Plus, Local Now or Rakuten TV
  go on working as before, with their ticks and shells. So do settings files and YAML configs that use them.

# mGuide v0.5.1 (2026-12-27)

- Fix: a shell source said a channel "isn't ticked in that lineup" when it was ticked. A tick was never the reason,
  because channels shells use are always downloaded. It now says that the channel wasn't in the lineup's last download,
  or that it comes with the next one.
- A lineup lists the channels you ticked, or a shell uses, that its last download didn't have. Before, a channel its
  source had dropped still looked fine in the list.
- Fix: a lineup's next download showed as 12/31/1969 when a shell used one of its unticked channels.

# mGuide v0.5.0 (2026-12-26)

- The mTuner audit now works both ways, and your shells go first. A field a shell doesn't have is still filled from
  mTuner, but where both have a value, **mTuner is the one corrected**: its guide ID, name, number, logo and Gracenote
  ID. Until now the audit could only copy mTuner's value over the shell's. Nothing is written until you tick it and
  press Apply. This needs mTuner 0.3.16 or later.
- mTuner's **guide ID** (`tvg-id`) is compared with the shell's ID, so a player such as Emby or Channels DVR can pair
  mTuner's playlist with `guide.xml` by itself.
- mHub can correct the name, number, logo and Gracenote ID of a shell, after you approve it there. Locked shells and
  shell IDs never change. mHub then also corrects mTuner, so the audit here leaves mTuner alone: see **mHub corrects
  mTuner** beside the audit's address, which you can untick.

# mGuide v0.4.1 (2026-12-25)

- mGuide can run as a **Portainer stack** and be updated there, without the command line: see "Install with Portainer"
  in the README, which also has the steps for moving an existing install. The stack is `docker/portainer-stack.yml`,
  and everything mGuide saves is in `/opt/docker/mGuide/data`.
- Every version that reaches `main` and passes its checks is published as `ghcr.io/jator71/mguide:latest`, and under
  its own number. This needs GitHub Actions to be turned on for the repository.
- The update message on the admin page gives the Portainer steps first.

# mGuide v0.4.0 (2026-12-25)

- XML shells fill in what their best source lacks. When another source of the shell has the same show at the same time,
  its picture is added, and so are a missing description, episode title and number, categories, rating, year and air
  date. Schedules Direct can supply 14 days while a guide with pictures supplies them for the days it covers.
- Only empty details are filled: which source ranks best, and every time and title, stay as they were.
- Titles may differ in case, punctuation, accents, a leading "The" or a mark such as "(New)", and start times by up to
  10 minutes. Nothing is taken when the two sources name different episodes or films, and a channel logo or a picture
  used for many shows isn't taken as a show's picture.
- It is on for every shell, locked ones too, from the next build. To turn it off for a shell, untick **Fill in missing
  pictures and details** (`borrow: false` in shells.yml). "Last build" shows how many programmes each source helped.

# mGuide v0.3.0 (2026-12-24)

- New lineup source: **Schedules Direct** (needs a paid account). Under Add a lineup, pick Schedules Direct, sign in,
  and press **Add to mGuide** next to a lineup in your account. You can also find lineups by ZIP / postal code and add
  them to, or remove them from, the account there.
- Only ticked channels (and channels shells use) are downloaded, and after the first time only the days and programmes
  that changed. When Schedules Direct is still preparing listings, that lineup is checked again within the hour.
- Its station IDs are Gracenote IDs, so shells and the mTuner audit match its channels like Gracenote's.
- The account is kept in `data/schedulesdirect.json` with a SHA-1 of the password, not the password itself. It is not
  part of settings exports, so sign in again after importing settings on another server.
- Schedules Direct programmes have no pictures: theirs only open while signed in.

# mGuide v0.2.6 (2026-12-22)

- Guide files: the Uncompressed Guide address is now shown in the same frame as the Compressed Guide address, as plain
  text instead of a link. Its Copy button works as before.

# mGuide v0.2.5 (2026-12-22)

- Each XML shell can have its own logo in three ways: paste a Logo URL (as before), press **Upload logo** to use your
  own picture, or press **Find logo** to search the [iptv-org](https://github.com/iptv-org/api#logos) logo list by
  channel name and click the one you want. A preview shows next to the Logo URL box. A logo you set is never replaced
  unless you pick or tick a new one.
- Uploads (PNG, JPG, GIF or WebP, up to 5 MB) are kept in `data/logos` and served at `/logos/`, without a password so
  TV apps can load them. Upload from the server's IP address, not `localhost`: the address becomes part of the logo URL.
- The mTuner audit has a "Look up missing logos (iptv-org)" box, off by default. It offers a logo when neither the
  shell nor mTuner has one and exactly one channel in your lineups' countries has that name.
- iptv-org's list is downloaded the first time it's needed and refreshed weekly; if that fails, the saved copy is used.
- A logo URL set on a shell keeps its query string (`?...`) in the guide file.

# mGuide v0.2.4 (2026-12-21)

- The mCast audit is now the **mTuner audit** (mCast was renamed mTuner). It reads mTuner's playlist at the saved
  address. Your saved mCast address, and the mCast ID on existing shells, carry over: shells.yml now writes
  `tuner:` but still reads `mcast:`.
- Channel names with a comma, such as "Wine, Watches & Whiskey", were cut at the comma ("Watches & Whiskey"). The
  audit now reads the name after the playlist's attributes, so the shell gets the full name.
- A shell the audit creates gets mTuner's channel ID, number and logo, and the audit row says which of these mTuner
  has. When the channel has no Gracenote ID, lineup channels with the same name (e.g. Stirr 170) become its sources.
- Deleting or saving shells refreshes the audit table, so a channel whose shell you deleted shows as "no shell" and
  can be created again without pressing Run audit.

# mGuide v0.2.3 (2026-12-19)

- Single-show channels, such as Pluto TV's "Star Trek: Voyager", no longer show "0.0 h ahead" on their XML shell. Every
  programme on those channels is titled with the channel's name, so mGuide took them all for filler. A programme with
  an episode title, number or season now counts as a real programme. Their guide data was never missing; only the
  hours, richness and red status were wrong, which also made them lose out when a shell has more than one source.

# mGuide v0.2.2 (2026-12-19)

- XML shells has a Filter box: type part of a shell's name or ID (e.g. "ESPN" shows ESPN, ESPN2, ESPNU and ESPNews).
  Matching ignores upper/lower case and updates as you type. A Clear button (or Esc) empties it, and "Showing X of Y
  shells" says how many match. The 25 / 50 / All page size and Previous / Next now page through the matches.
- Adding a shell, or jumping to one that the filter hides, clears the filter so that shell shows.

# mGuide v0.2.1 (2026-12-19)

- LG Channels: the request to LG's own guide API now sends the same headers as LG's web player (Origin, Referer,
  device type), so LG is less likely to turn it away. The log says whether the channels came from LG's API or a copy.
- If LG's API fails, mGuide tries the BuddyChewChew community copy, then their newer fast-channels copy. That copy's
  "LG\_" ID prefix is removed so ticked channels and shells keep matching.
- A new LG Channels lineup refreshes every 3 hours (LG's guide only reaches about 8 hours ahead). Existing lineups
  keep their setting; change it in the lineup's refresh box.

# mGuide v0.2.0 (2026-12-18)

- mXML is now **mGuide** (GitHub repo Jator71/mGuide). New wordmark logos in branding/ (same TV icon).
- The web admin and the guide files (/xmltv/...) now use port **3322** (was 7171), the only port mGuide opens. Docker: `3322:3322`, service and
  container `mguide`, image `mguide:local`.
- Exports are named mguide-settings-_.json / mguide-shells-_.yml. Settings and shells exported from mXML still import.
- Theme and folded-section choices are stored under new browser keys (mguide-\*), so set them once again.

# mXML v0.1.25 (2026-12-18)

- Each open shell has Add source, Save shells and Delete this shell side by side. Its Save saves every shell
  (same as the button under the list) and keeps that shell open.
- XML shells list shows 25, 50 or all shells at a time, with Previous / Next (remembered in this browser).
- Shell status bar colours now go by hours of guide data from the last build (less the time since): green 5 hours
  or more, yellow under 5 hours, red none or no source attached, grey inactive. A legend sits above the list.
- XMLTV guides as shells moved into Add a lineup: the XMLTV source takes a URL or an uploaded file, and "Also make
  every channel a shell" turns each channel into a shell fed by that new lineup (`POST /api/lineups/xmltv`).
  The old "Create shells from an XMLTV guide" panel and `POST /api/shells/xmltv` are gone. An xmltv lineup's URL
  may also be a file path (uploaded files live in /data/xmltv).
- Guide files: "Compressed Guide:" and "Uncompressed Guide:" labels, each link with a Copy button. The Files list
  folds to a count of guides.
- "Show ticked channels that aren't in a shell" link under the shells list, with a Make shell button per row.
- Add a lineup moved above Schedule and folds to its header like Lineups and XML shells.

# mXML v0.1.22 (2026-12-17)

- Lineups list: a Refresh button on each lineup downloads just that lineup now and rebuilds the guide with the
  others' saved downloads (`POST /api/run?lineup=<id>`).
- Lineup headers show the last successful update time on the right. The URL / lineup ID details moved inside
  the lineup; a switched-off lineup shows a "not in guide" tag.

# mXML v0.1.21 (2026-12-17)

- Lineups list: a status dot in front of each lineup. Green: its last check brought back guide data. Yellow: the
  last check failed or came back empty. Red: 2 or more checks in a row did. Hover it for details. No dot until a
  lineup's first check.

# mXML v0.1.20 (2026-12-17)

- XML shells list: the left status bar now shows each shell's health from its last build. Green: every source
  matched. Yellow: a source wasn't found or had no guide data. Red: no source had guide data. Light grey: inactive.

# mXML v0.1.19 (2026-12-17)

- An inactive shell can have no sources (a placeholder to fill in later). Saving drops its rows with no channel
  picked, and importing or loading shells.yml keeps it. Active shells still need at least one source.

# mXML v0.1.18 (2026-12-16)

- Fix: the update icon showed even when you were on the latest version (since v0.1.16, a button style overrode
  the hidden attribute). Any button meant to be hidden stays hidden again.

* Fix: channels that aren't ticked no longer show up in the guide. Channels downloaded only for a shell (and
  channels left in an older saved download) feed shells but stay out of guide.xml and the per-lineup files.
* Fix: removing a shell source no longer shifts the "Last build" results onto the wrong rows (a working source
  showed another source's error). Scores now follow their own source, and Remove always removes the row clicked.

# mXML v0.1.17 (2026-12-16)

- Admin page is fast again with hundreds of shells: a shell's editor and channel lists are only built when you open
  it (clicking Active with 208 shells went from about 8 seconds to 0.2).
- XML shells list: active shells have a green left bar and tint, inactive ones red.

# mXML v0.1.16 (2026-12-16)

- Shell source channel picker: when a lineup has the same channel name more than once (two "CBS" feeds), each
  copy shows its Gracenote ID, or its own channel ID when it has none, e.g. "CBS (19580)".
- Text on the admin and guide pages is 25% larger.
- Import / export (admin page): download your settings (lineups, ticked channels, schedule) or your XML shells as a
  file, and load one back in. Imports are checked first and replace the current copy, which is kept as
  settings.previous.json / shells.previous.yml.

# mXML v0.1.15 (2026-12-15)

- Suggested shells (XML shells section): a library of ready-made shells built from channels found in more than one
  lineup (Gracenote ID first, then name match, flagged "Check") and from an imported M3U. Search by name or
  Gracenote ID and add one with a click; nothing is in the guide until you save it as a shell.
- M3U import (file or URL, Channels DVR style): channels with a real Gracenote ID (tvc-guide-stationid that isn't
  just the channel number) fill in empty channel numbers and logos on matching shells; logos on local network
  addresses are skipped.
- Shells have an Active switch: inactive shells stay saved but are left out of downloads and the guide.

# mXML v0.1.14 (2026-12-15)

- Guide order: shells first, then the other channels; each group in channel-number order (shells with no number
  after the numbered ones, A to Z).
- Admin page: the Lineups and XML shells sections fold down to their header row (with a count); click the header
  to open. Remembered in the browser.

# mXML v0.1.13 (2026-12-15)

- Plex guide downloads no longer trip Plex's rate limit: at most 2 channels at a time, requests spaced 0.2 s apart,
  and a 429 pauses all Plex requests (honouring Retry-After, else 2, 4, 8, 16 s) and retries.
- Gracenote grid requests get the same back-off on 429/503.
- When a download still has gaps (a channel or day failed), the channel keeps the matching programmes from the
  last good download instead of going empty, so shells score it fairly.

# mXML v0.1.12 (2026-12-15)

- "Rebuild from cache" button next to Build guide now: rewrites guide.xml, the per-lineup files and shells from the
  last downloads without fetching anything (handy after editing shells, or when a source is rate-limiting).
  API: `POST /api/run?cache=1`.

# mXML v0.1.11 (2026-12-15)

- Channels a shell uses are left out of the per-lineup XML files too (not just guide.xml).
- Shell channels come first in guide.xml (A to Z), before the regular channels.
- Renaming a lineup (Name box in its panel) updates the shells that use it.
- Shells are listed A to Z in the admin page.
- Light/dark switch at the top right of the admin and guide pages, remembered in the browser.

# mXML v0.1.10 (2026-12-15)

- Shells screen: editable ID per shell (e.g. type a Gracenote station ID like 128066). Read-only while the shell is
  locked; letters, numbers, "\_", "-" and "." only; must be unique. Leave it empty on a new shell to set it automatically.

# mXML v0.1.9 (2026-12-15)

- Shells screen: fixed sources disappearing on save. After picking a lineup, the channel box showed a channel
  that wasn't actually chosen, so the source saved with no channel and was dropped. The box now says
  "pick a channel…" until you pick one, and Save refuses (and names the row) instead of dropping anything.
- A shell can use any channel in a lineup, ticked or not; channels shells use are downloaded with the lineup.

# mXML v0.1.8 (2026-12-15)

- Admin page: XML shells section to add, edit and delete shells, assign lineup channels or XMLTV URLs/files to
  them, set Whole/Blended and per-source offsets, and lock checked shells. Shows each source's hours ahead,
  richness and whether it was used in the last build. Saving keeps shell IDs and the previous file
  (`shells.previous.yml`).

# mXML v0.1.7 (2026-12-15)

- Shells: a new shell's ID is only saved into `shells.yml` once all its lineup sources are found, so a mistyped
  lineup or channel name no longer locks in a name-based ID where a Gracenote one was meant.

# mXML v0.1.6 (2026-12-15)

- XML shells: one guide channel from several sources (lineup channels, extra XMLTV URLs or files), set in
  `/data/shells.yml` (see `shells.example.yml`). Best source by hours ahead, then richness; Whole (default) or
  Blended per shell; per-source time offset; failed downloads fall back to the last good copy or the next source;
  shell IDs are written once and kept; `locked` flag. Output in `guide.xml` and `shells.xml`.

# (2025-08-18)

- Changed URL pull to match output from page when stopped working
- Added Display Name with Channel Number and Call Sign to mirror previous Perl Script
- Added `--nextpvr` option to list Channel Number Call Sign first

# (2025-08-09)

- Restored `<episode-num system="dd_progid">` tag that Plex uses that was missing.
- Fixed Sorting so output is listed by Channel ID (common station/gracenote id) then by date/time.

# (2025-08-07)

- Reordered Program fields to match original Perl script output
- `--postalCode` not required as long as Country and lineup Id correct except Over the Air
- Moved `<date>` above `<category>` to match original Perl output. Corrected where Movie Release Year is properly displayed.
- Added `<length>` tag.
- Updated channel logo no longer has fixed width so can display in better quality

## (2025-08-06)

- Added Valid Country Codes that can be used
- Added `--mediaportal` option to use `<episode-num system="xmltv_ns">` before others so Media Portal will display Season/Episode properly

## (2025-08-05)

### Changes since previous release

These changes are currently on the [jesmannstl/zap2xml](https://github.com/jesmannstl/zap2xml) fork

- Added Category if available (Movie, Sports, News, Talk, Family etc)
- Added Category "Series" to all programs that did not return a category
- Added additional Season Episode formats for various players
- Added year as Season for programs that only list an episode number like daily cable news
- Added <date> tag to all programs without an aired date normalized to America/New York
- Added xmltv_ns with the date aired as Season YYYY Episode MMYY to Non Movie or Sports with no other Season/Episode like local news so would have the ability to record as Series is most players.
- Added URL to program details from old Perl function.
- Added --appendAsterisk to add \* to title on programs that are New and/or Live
- Added <previously-shown /> tag to programs that are not <New> and/or <Live>
- Updated affiliateId after orbebb stopped working
- Updated Docker with these changes use APPEND_ASTERISK: TRUE for the --appendAsterisk option

## [2.2.1](https://github.com/jesmannstl/zap2xml/compare/v2.2.0...v2.2.1) (2025-08-10)

### Bug Fixes

- series and episode info ([6e6fa26](https://github.com/jesmannstl/zap2xml/commit/6e6fa26b75c3b47f9e29f3131daabac0401144c0))

## [2.2.0](https://github.com/jef/zap2xml/compare/v2.1.1...v2.2.0) (2025-07-22)

### Features

- update rating, new, stereo, and cc ([e077f27](https://github.com/jef/zap2xml/commit/e077f2721c78d278db14037776ebdeb4cdee660d))

### Bug Fixes

- add thumbnails for programs ([3ab0370](https://github.com/jef/zap2xml/commit/3ab0370d725c029d64441febb981eeec04f2e1ef))
- args work now ([#54](https://github.com/jef/zap2xml/issues/54)) ([ad7aa8e](https://github.com/jef/zap2xml/commit/ad7aa8e5815b80f6fcb5ae118f29281d481e03d1))
- headendId when OTA, add tests ([1696b15](https://github.com/jef/zap2xml/commit/1696b15712753039d896a6fcbe3145331f9b5b76))

### Continuous Integration

- clean up and conventions ([#52](https://github.com/jef/zap2xml/issues/52)) ([60321a3](https://github.com/jef/zap2xml/commit/60321a37e6410f120be4c8198d39896b8ebea017))

### Documentation

- add FAQ ([4ac37de](https://github.com/jef/zap2xml/commit/4ac37de08e6e4adaeb060465a246558bdc6c2bb7))
- include so links to wiki, update SLEEP_TIME default ([b5cec7c](https://github.com/jef/zap2xml/commit/b5cec7c951da794041820407860bcee8e0c5b24a))

## [2.1.1](https://github.com/jef/zap2xml/compare/v2.1.0...v2.1.1) (2025-07-19)

### Documentation

- fix defaults ([a655a3e](https://github.com/jef/zap2xml/commit/a655a3e84c2bc7191803d48d581c20b340f3c4e6))
- make ref to historical perl ([2756b07](https://github.com/jef/zap2xml/commit/2756b0766f9e62c85cd8b25178763819cfe8cc51))

## [2.1.0](https://github.com/jef/zap2xml/compare/v2.0.0...v2.1.0) (2025-07-19)

### Features

- support upto 15 days of listings ([ee8c32d](https://github.com/jef/zap2xml/commit/ee8c32dfbb319225b181e8c0d956a56e8473d8cd))

## [2.0.0](https://github.com/jef/zap2xml/compare/v1.0.3...v2.0.0) (2025-07-19)

### ⚠ BREAKING CHANGES

- uses TypeScript, better API usage ([#38](https://github.com/jef/zap2xml/issues/38))

### Features

- add country for customization ([801b3cf](https://github.com/jef/zap2xml/commit/801b3cf725a077c1f6136f1100c751d833d654f1))
- make user agent configurable ([9aae5cd](https://github.com/jef/zap2xml/commit/9aae5cd1e5575e12d56cf04bb550c20fc63e636d))

### Miscellaneous

- remove node-fetch, fix lint issues ([4c22bfa](https://github.com/jef/zap2xml/commit/4c22bfa9e22273893622f476b33319901bd1c810))
- update configs, signify version bump ([5e00aa2](https://github.com/jef/zap2xml/commit/5e00aa2dfc642d3c8a33fb2254178986bedd87a8))

### Continuous Integration

- add release-type ([f8549b0](https://github.com/jef/zap2xml/commit/f8549b00b63aefe3593188ef16e86bf0b06a00dc))
- fix closed quote ([#34](https://github.com/jef/zap2xml/issues/34)) ([81ae3ac](https://github.com/jef/zap2xml/commit/81ae3ac3f6a94c67f8fb908f75e4c120e8fbe08f))
- fix indent ([6fa9aee](https://github.com/jef/zap2xml/commit/6fa9aee5ee907e5b433cfb84c5b881c58247b7eb))
- fix release ([3e16649](https://github.com/jef/zap2xml/commit/3e166499360470c611a1d09d374cfe8cfd9db4e5))
- fixes nightly release ([2e32c0d](https://github.com/jef/zap2xml/commit/2e32c0d78e5b8f3bd2a7205b4706b615178432cb))
- use v3, update changelog-types ([19b49a0](https://github.com/jef/zap2xml/commit/19b49a0c4fb9d0f0a6e841055c888d558652dc86))

### Documentation

- add build for easier arg additions ([dada5b3](https://github.com/jef/zap2xml/commit/dada5b3154a2cb0ad7c4f3dcf2a71dcfc34c3705))
- better descriptions ([bc74ac6](https://github.com/jef/zap2xml/commit/bc74ac6f06664ce8df8db14e5d6a01c46c51b4be)), closes [#8](https://github.com/jef/zap2xml/issues/8)
- update lineup id info ([206be57](https://github.com/jef/zap2xml/commit/206be57e8fc44ca33de683dd8776a9e164ef404f))

### Refactoring

- uses TypeScript, better API usage ([#38](https://github.com/jef/zap2xml/issues/38)) ([fb28b7d](https://github.com/jef/zap2xml/commit/fb28b7d6e6b7316e76637005cc38bee1a44ec8b0))

### [1.0.3](https://www.github.com/jef/zap2xml/compare/v1.0.2...v1.0.3) (2025-07-15)

### Bug Fixes

- command line errors ([#11](https://www.github.com/jef/zap2xml/issues/11)) ([ac2fd43](https://www.github.com/jef/zap2xml/commit/ac2fd43215f474b051cfeb94d0845752aa4c5ced))
- update AffiliateID param ([2809b27](https://www.github.com/jef/zap2xml/commit/2809b27975c44717cd0c6f40bde6283dcb921a96))

### [1.0.2](https://www.github.com/jef/zap2xml/compare/v1.0.1...v1.0.2) (2025-04-02)

### Bug Fixes

- gracenote.com local URLs throughout code ([#17](https://www.github.com/jef/zap2xml/issues/17)) ([ec67964](https://www.github.com/jef/zap2xml/commit/ec67964282b3b1a391b7fe2190181c562701b89b))

### [1.0.1](https://www.github.com/jef/zap2xml/compare/v1.0.0...v1.0.1) (2025-04-02)

### Bug Fixes

- update zap2it URL ([#13](https://www.github.com/jef/zap2xml/issues/13)) ([a41eab9](https://www.github.com/jef/zap2xml/commit/a41eab9f222f1625c4e20a29068bf81562a38829))

## 1.0.0 (2021-04-24)

### Features

- update docker and pipeline ([e31071b](https://www.github.com/jef/zap2xml/commit/e31071bda880b57cabc174591e6b92a639735436))
