// ==UserScript==
// @name         YouTube uBOL Anti-Hang Fix
// @namespace    https://github.com/saintordevil/youtube-ubol-anti-hang-fix
// @version      1.0.0
// @description  Prevents YouTube infinite loading/buffering hangs when using uBlock Origin Lite by bypassing broken channel/yahi retries and recovering SABR s:45 deadlocks.
// @author       saintordevil
// @license      MIT
// @homepageURL  https://github.com/saintordevil/youtube-ubol-anti-hang-fix
// @supportURL   https://github.com/saintordevil/youtube-ubol-anti-hang-fix/issues
// @downloadURL  https://raw.githubusercontent.com/saintordevil/youtube-ubol-anti-hang-fix/main/youtube-ubol-anti-hang-fix.user.js
// @updateURL    https://raw.githubusercontent.com/saintordevil/youtube-ubol-anti-hang-fix/main/youtube-ubol-anti-hang-fix.user.js
// @match        https://www.youtube.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
    'use strict';

    if (window.__ytUbolAntiHangFixLoaded) {
        return;
    }
    window.__ytUbolAntiHangFixLoaded = true;

    const MAX_LOGS = 60;
    let logCount = 0;
    const log = (...args) => {
        if (logCount >= MAX_LOGS) { return; }
        logCount++;
        console.log('[YT-uBOL-Fix]', ...args);
    };

    const TOKEN_RE = /; (adunit|channel|inline|yahi|oaeb|eafg|yaf4)\b/g;

    function isWatchOrEmbed() {
        const href = location.href;
        return href.includes('/watch?') || href.includes('/embed/');
    }

    function isPremiumUser() {
        return (
            window.ytInitialData?.topbar?.desktopTopbarRenderer?.logo?.topbarLogoRenderer?.iconImage?.iconType === 'YOUTUBE_PREMIUM_LOGO' ||
            document.getElementById('masthead')?.getAttribute('logo-type') === 'YOUTUBE_PREMIUM_LOGO'
        );
    }

    function markReloadReferer(obj) {
        const cpc = obj.playbackContext?.contentPlaybackContext;
        if (cpc && typeof cpc.referer === 'string') {
            cpc.referer = cpc.referer.replace(/(?:#reloadxhr)?$/, '#reloadxhr');
        }
    }

    function patchPlayerPayload(obj) {
        if (!obj || typeof obj !== 'object') { return; }
        const client = obj.context?.client;
        const ua = client?.userAgent;
        if (typeof ua !== 'string') { return; }

        if (obj.createCommentParams) {
            client.userAgent = ua.replace(TOKEN_RE, '');
            return;
        }

        if (!obj.attestationRequest) { return; }

        if (ua.includes('; channel') || client.clientScreen === 'CHANNEL') {
            client.userAgent = ua.replace('; channel', '; oaeb');
            if (client.clientScreen === 'CHANNEL') {
                client.clientScreen = 'WATCH';
            }
            obj.params = 'oAEBogYBLg';
            markReloadReferer(obj);
            log('Rewrote broken channel retry -> oaeb');
            armWatchdog();
        } else if (ua.includes('; yahi') || obj.params === 'YAHI') {
            client.userAgent = ua.replace('; yahi', '; eafg');
            obj.params = 'eAFgAQ';
            markReloadReferer(obj);
            log('Rewrote broken yahi retry -> eafg');
            armWatchdog();
        } else if (ua.includes('; eafg')) {
            obj.params = 'eAFgAQ';
            markReloadReferer(obj);
            armWatchdog();
        } else if (ua.includes('; oaeb')) {
            obj.params = 'oAEBogYBLg';
            markReloadReferer(obj);
            armWatchdog();
        }
    }

    // Hook JSON.stringify at document-start in MAIN world.
    // Works regardless of whether uBOL's JSON.stringify wrapper runs before or after ours.
    const origStringify = JSON.stringify;
    JSON.stringify = new Proxy(origStringify, {
        apply(target, thisArg, args) {
            try {
                if (args && args[0] && typeof args[0] === 'object') {
                    patchPlayerPayload(args[0]);
                }
            } catch (err) {
                log('stringify hook error:', err?.message || String(err));
            }
            return Reflect.apply(target, thisArg, args);
        }
    });

    // Event-driven bounded deadlock watchdog (zero idle CPU during normal playback).
    const CHECK_INTERVAL_MS = 400;
    const WATCHDOG_MAX_MS = 25000;
    const STUCK_THRESHOLD_MS = 2200;
    const KICK_COOLDOWN_MS = 2500;
    const MAX_KICKS_PER_VIDEO = 3;

    let timerId = null;
    let watchStartedAt = 0;
    let currentVideoId = null;
    let stuckSince = 0;
    let kickCount = 0;
    let lastKickAt = 0;

    function stopWatchdog() {
        if (timerId !== null) {
            window.clearInterval(timerId);
            timerId = null;
        }
    }

    function resetVideoState(vid) {
        currentVideoId = vid;
        stuckSince = 0;
        kickCount = 0;
        lastKickAt = 0;
    }

    function armWatchdog() {
        if (!isWatchOrEmbed()) {
            stopWatchdog();
            return;
        }
        watchStartedAt = Date.now();
        if (timerId === null) {
            timerId = window.setInterval(checkDeadlock, CHECK_INTERVAL_MS);
        }
    }

    function checkDeadlock() {
        if (!isWatchOrEmbed() || isPremiumUser()) {
            stopWatchdog();
            return;
        }

        const now = Date.now();
        if (now - watchStartedAt > WATCHDOG_MAX_MS) {
            stopWatchdog();
            return;
        }

        const mp = document.getElementById('movie_player');
        if (!mp || typeof mp.getStatsForNerds !== 'function') { return; }

        const resp = mp.getPlayerResponse?.();
        const vid = resp?.videoDetails?.videoId || new URLSearchParams(location.search).get('v');
        if (!vid) { return; }

        if (vid !== currentVideoId) {
            resetVideoState(vid);
        }

        const v = mp.querySelector('video.html5-main-video') || document.querySelector('video');
        const stats = mp.getStatsForNerds?.();
        const pstate = mp.getPlayerStateObject?.();
        const res = stats?.resolution || '';
        const bh = stats?.buffer_health_seconds || '';

        // Once media is buffered and decoded, stop polling so idle CPU stays at zero.
        if (v && v.readyState >= 2 && bh && bh !== '0.00 s') {
            stuckSince = 0;
            stopWatchdog();
            return;
        }

        const isZeroRes = res === '0x0' || res.startsWith('0x0@') || res.startsWith('0x0 ');
        const isDeadlocked = Boolean(pstate?.isBuffering) && bh === '0.00 s' && (!v || v.readyState === 0) && isZeroRes;

        if (!isDeadlocked) {
            stuckSince = 0;
            return;
        }

        if (!stuckSince) {
            stuckSince = now;
            return;
        }

        if (now - stuckSince >= STUCK_THRESHOLD_MS && now - lastKickAt >= KICK_COOLDOWN_MS) {
            if (kickCount >= MAX_KICKS_PER_VIDEO) {
                log('Max recovery attempts reached for video', vid);
                stopWatchdog();
                return;
            }
            kickCount++;
            lastKickAt = now;
            stuckSince = now;

            if (kickCount === 1) {
                log('Deadlock detected (res=' + res + ', bh=' + bh + ') -> playVideo()');
                try { mp.playVideo?.(); } catch (e) { log('playVideo error:', e?.message || String(e)); }
            } else if (kickCount === 2) {
                log('Still deadlocked (res=' + res + ') -> pauseVideo() + playVideo()');
                try {
                    mp.pauseVideo?.();
                    window.setTimeout(() => {
                        try { mp.playVideo?.(); } catch {}
                    }, 150);
                } catch (e) {
                    log('pause/play error:', e?.message || String(e));
                }
            } else {
                const client = window.ytcfg?.data_?.INNERTUBE_CONTEXT?.client;
                if (client && typeof client.userAgent === 'string') {
                    const clean = client.userAgent.replace(TOKEN_RE, '');
                    const m = clean.match(/Mozilla\/5\.0 \([^)]+/);
                    client.userAgent = m ? clean.replace(m[0], m[0] + '; inline') : clean;
                }
                const prog = mp.getProgressState?.();
                const startSec = Math.floor(prog?.current || 0);
                log('Final recovery -> loadVideoById(inline) for', vid, 'at', startSec + 's');
                try { mp.loadVideoById?.(vid, startSec); } catch (e) { log('loadVideoById error:', e?.message || String(e)); }
            }
        }
    }

    window.addEventListener('DOMContentLoaded', armWatchdog, { passive: true });
    window.addEventListener('yt-navigate-finish', armWatchdog, { passive: true });
    window.addEventListener('yt-page-data-updated', armWatchdog, { passive: true });
    window.addEventListener('popstate', armWatchdog, { passive: true });
    if (document.readyState !== 'loading') {
        armWatchdog();
    }

    log('Loaded v1.0.0');
})();
