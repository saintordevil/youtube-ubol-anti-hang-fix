# YouTube uBOL Anti-Hang Fix

A lightweight Tampermonkey patch that fixes random infinite loading and buffering hangs on YouTube when using **uBlock Origin Lite (uBOL)** in Chromium browsers. It runs alongside the stock Chrome Web Store copy of uBOL so automatic extension updates stay intact.

**[Install userscript](https://raw.githubusercontent.com/saintordevil/youtube-ubol-anti-hang-fix/main/youtube-ubol-anti-hang-fix.user.js)** · **[What it fixes](#what-it-fixes)** · **[How it works](#how-it-works)** · **[License](LICENSE)**

## Start here

1. Install [Tampermonkey](https://www.tampermonkey.net/) in desktop Chrome (or another Chromium browser) and enable [userscript permission](https://www.tampermonkey.net/faq.php#Q209) if prompted.
2. Open the **[raw userscript](https://raw.githubusercontent.com/saintordevil/youtube-ubol-anti-hang-fix/main/youtube-ubol-anti-hang-fix.user.js)** and click **Install** in Tampermonkey.
3. Close any stuck YouTube tabs and open a fresh tab. In the uBlock Origin Lite popup on `www.youtube.com`, **Optimal** mode is recommended (the patch works in both **Optimal** and **Complete** modes).

Future updates use the same raw GitHub URL via `@updateURL` and `@downloadURL`.

## What it fixes

When YouTube serves an anti-adblock SABR backoff packet (`SABR_CONTEXT_UPDATE` + `SNACKBAR_MESSAGE` + `NEXT_REQUEST_POLICY` with zero media chunks), uBOL's built-in recovery scriptlet attempts a fallback chain (`channel` -> `yahi` -> `inline` -> `oaeb`) via `movie_player.loadVideoById()`:

- YouTube rejects the `channel` (`clientScreen: "CHANNEL"`) retry with `playabilityStatus: "UNPLAYABLE"`, and the `yahi` retry can leave the player stuck in a deadlocked state (`s:45`, `readyState: 0`, `buffer_health_seconds: "0.00 s"`) even after SABR media bytes finish downloading.
- In that deadlocked state, YouTube reports `stats.resolution` as `0x0@30 / 854x480@30` (or similar `0x0@...`) instead of literal `0x0`. Because uBOL checks exact string equality (`"0x0" === stats.resolution`), it stops retrying and the player spins indefinitely until the page is reloaded multiple times.

Because Manifest V3 prevents uBOL from pulling dynamic filter updates without a full Chrome Web Store release, this patch bridges the gap in the page without modifying uBOL's signed extension files.

## How it works

<table align="center" width="100%">
<tr><th width="50%">Rewrites broken player retries</th><th width="50%">Recovers SABR s:45 deadlocks</th></tr>
<tr>
<td width="50%" valign="top">Hooks <code>JSON.stringify</code> at <code>document-start</code> and upgrades uBOL's broken <code>channel</code> retry directly to <code>oaeb</code> (<code>params: "oAEBogYBLg"</code>, <code>clientScreen: "WATCH"</code>) and <code>yahi</code> to <code>eafg</code> (<code>params: "eAFgAQ"</code>), avoiding the <code>UNPLAYABLE</code> response that corrupts player state.</td>
<td width="50%" valign="top">Runs an event-driven watchdog on watch and embed pages that detects <code>isBuffering</code> with <code>0.00 s</code> buffer and <code>0x0</code> or <code>0x0@...</code> resolution. After 2.2 seconds, it calls <code>playVideo()</code> to flush already-downloaded SABR buffers into <code>MediaSource</code> without reloading, with bounded fallback steps if still stalled.</td>
</tr>
</table>

- **Zero idle CPU:** The watchdog arms on page load, YouTube SPA navigation (`yt-navigate-finish`, `yt-page-data-updated`, `popstate`), or rewritten retries, and clears its interval immediately once video media buffers (`readyState >= 2`) or after 25 seconds.
- **Comment safe:** Strips temporary retry tags from `createCommentParams` payloads so posting comments is unaffected.
- **Premium safe:** Automatically stands down when a YouTube Premium header is detected.

<details>
<summary><strong>Technical details, permissions &amp; diagnostics</strong></summary>

- **Permissions:** `@grant none`, `@run-at document-start`, matched only on `https://www.youtube.com/*`.
- **Network & privacy:** No external servers, no `@require` dependencies, no analytics, no telemetry, and no cookies or account data read or logged. GitHub is contacted only when Tampermonkey checks `@updateURL`.
- **Bounded retries:** At most 3 recovery kicks per video ID (`playVideo()` -> `pauseVideo()` + `playVideo()` -> single `loadVideoById()` fallback with `inline`), so genuinely offline or broken videos never loop indefinitely.
- **Console diagnostics:** Open DevTools Console and filter by `[YT-uBOL-Fix]` to see rewritten retries and deadlock recoveries (capped at 60 log entries per tab).

</details>

## License

Created by **[saintordevil](https://github.com/saintordevil)** and licensed under the [MIT License](LICENSE).
