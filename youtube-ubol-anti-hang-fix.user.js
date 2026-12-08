// ==UserScript==
// @name         YouTube uBOL Anti-Hang Fix
// @namespace    https://github.com/saintordevil/youtube-ubol-anti-hang-fix
// @version      1.1.0
// @description  Prevents YouTube infinite loading/buffering hangs when using uBlock Origin Lite by bypassing broken channel/yahi retries, rotating working player tokens across SPA navigations, and recovering SABR deadlocks.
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

    const MAX_LOGS = 100;
    let logCount = 0;
    const log = (...args) => {
        if (logCount >= MAX_LOGS) { return; }
        logCount++;
        console.log('[YT-uBOL-Fix]', ...args);
    };

    const TOKEN_RE = /; (adunit|channel|inline|yahi|oaeb|eafg|yaf4)\b/g;
    const WORKING_TOKENS = ['oaeb', 'eafg', 'inline', 'yaf4'];
    const MAX_TRACKED_VIDEOS = 25;
    const triedByVideo = new Map();

    function getUrlVideoId() {
        try {
            if (location.pathname.startsWith('/embed/')) {
                return location.pathname.split('/')[2] || null;
            }
            return new URLSearchParams(location.search).get('v');
        } catch {
            return null;
        }
    }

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

    function getTriedSet(vid) {
        const key = vid || '__unknown__';
        let set = triedByVideo.get(key);
        if (!set) {
            if (triedByVideo.size >= MAX_TRACKED_VIDEOS) {
                const oldest = triedByVideo.keys().next().value;
                triedByVideo.delete(oldest);
            }
            set = new Set();
            triedByVideo.set(key, set);
        }
        return set;
    }

    function nextWorkingToken(vid, preferred) {
        const tried = getTriedSet(vid);
        if (preferred && !tried.has(preferred)) {
            tried.add(preferred);
            return preferred;
        }
        for (const tok of WORKING_TOKENS) {
            if (!tried.has(tok)) {
                tried.add(tok);
                return tok;
            }
        }
        return preferred || 'oaeb';
    }

    function cleanYtcfgUserAgent() {
        const client = window.ytcfg?.data_?.INNERTUBE_CONTEXT?.client;
        if (client && typeof client.userAgent === 'string' && TOKEN_RE.test(client.userAgent)) {
            TOKEN_RE.lastIndex = 0;
            client.userAgent = client.userAgent.replace(TOKEN_RE, '');
        }
        TOKEN_RE.lastIndex = 0;
    }

    function setYtcfgToken(tok) {
        const client = window.ytcfg?.data_?.INNERTUBE_CONTEXT?.client;
        if (!client || typeof client.userAgent !== 'string') { return; }
        const clean = client.userAgent.replace(TOKEN_RE, '');
        if (!tok) {
            client.userAgent = clean;
            return;
        }
        const m = clean.match(/Mozilla\/5\.0 \([^)]+/);
        client.userAgent = m ? clean.replace(m[0], m[0] + '; ' + tok) : clean;
    }

    function markReloadReferer(obj) {
        const cpc = obj.playbackContext?.contentPlaybackContext;
        if (cpc && typeof cpc.referer === 'string') {
            cpc.referer = cpc.referer.replace(/(?:#reloadxhr)?$/, '#reloadxhr');
        }
    }

    function applyTokenToPayload(obj, tok) {
        const client = obj.context?.client;
        if (!client || typeof client.userAgent !== 'string') { return; }
        const cleanUA = client.userAgent.replace(TOKEN_RE, '');
        const m = cleanUA.match(/Mozilla\/5\.0 \([^)]+/);
        client.userAgent = m ? cleanUA.replace(m[0], m[0] + '; ' + tok) : cleanUA;

        if (client.clientScreen === 'CHANNEL' || client.clientScreen === 'ADUNIT') {
            client.clientScreen = 'WATCH';
        }
        if (tok === 'oaeb') {
            obj.params = 'oAEBogYBLg';
        } else if (tok === 'eafg') {
            obj.params = 'eAFgAQ';
        } else if (tok === 'yaf4') {
            obj.params = 'YAF4AaIGAS4';
        } else if (tok === 'inline') {
            if (obj.params === 'YAHI' || obj.params === 'oAEBogYBLg' || obj.params === 'eAFgAQ' || obj.params === 'YAF4AaIGAS4') {
                delete obj.params;
            }
            if (obj.playbackContext?.contentPlaybackContext) {
                obj.playbackContext.contentPlaybackContext.isInlinePlaybackNoAd = true;
            }
        }
        markReloadReferer(obj);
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

        const vid = obj.videoId || getUrlVideoId();
        const isBrokenChannel = ua.includes('; channel') || client.clientScreen === 'CHANNEL';
        const isBrokenYahi = ua.includes('; yahi') || obj.params === 'YAHI';
        const isOaeb = ua.includes('; oaeb');
        const isEafg = ua.includes('; eafg');
        const isInline = ua.includes('; inline');
        const isYaf4 = ua.includes('; yaf4');

        if (isBrokenChannel) {
            const tok = nextWorkingToken(vid, 'oaeb');
            applyTokenToPayload(obj, tok);
            log('Rewrote broken channel retry ->', tok, 'for', vid || '?');
            armWatchdog();
        } else if (isBrokenYahi) {
            const tok = nextWorkingToken(vid, 'eafg');
            applyTokenToPayload(obj, tok);
            log('Rewrote broken yahi retry ->', tok, 'for', vid || '?');
            armWatchdog();
        } else if (isOaeb || isEafg || isInline || isYaf4) {
            const requested = isOaeb ? 'oaeb' : isEafg ? 'eafg' : isInline ? 'inline' : 'yaf4';
            const tok = nextWorkingToken(vid, requested);
            applyTokenToPayload(obj, tok);
            if (tok !== requested) {
                log('Deduplicated', requested, 'retry ->', tok, 'for', vid || '?');
            }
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
    const WATCHDOG_MAX_MS = 30000;
    const STUCK_THRESHOLD_MS = 2200;
    const KICK_COOLDOWN_MS = 2500;
    const MAX_KICKS_PER_VIDEO = 4;

    const boundVideos = new WeakSet();
    let timerId = null;
    let watchStartedAt = 0;
    let currentVideoId = null;
    let stuckSince = 0;
    let kickCount = 0;
    let lastKickAt = 0;
    let lastTimeVal = -1;
    let lastTimeAt = 0;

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
        lastTimeVal = -1;
        lastTimeAt = Date.now();
    }

    function bindVideoListeners(v) {
        if (!v || boundVideos.has(v)) { return; }
        boundVideos.add(v);
        const wake = () => {
            if (isWatchOrEmbed() && !document.hidden) {
                armWatchdog();
            }
        };
        v.addEventListener('waiting', wake, { passive: true });
        v.addEventListener('stalled', wake, { passive: true });
        v.addEventListener('emptied', wake, { passive: true });
    }

    function armWatchdog() {
        if (!isWatchOrEmbed()) {
            stopWatchdog();
            return;
        }
        if (document.hidden) {
            return;
        }
        watchStartedAt = Date.now();
        if (timerId === null) {
            timerId = window.setInterval(checkDeadlock, CHECK_INTERVAL_MS);
        }
    }

    function parseBufferSeconds(bh) {
        if (typeof bh !== 'string') { return 0; }
        const n = parseFloat(bh);
        return Number.isFinite(n) ? n : 0;
    }

    function isSpinnerVisible() {
        const sp = document.querySelector('.ytp-spinner');
        if (!sp) { return false; }
        const st = window.getComputedStyle(sp);
        return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    }

    function checkDeadlock() {
        if (!isWatchOrEmbed() || isPremiumUser()) {
            stopWatchdog();
            return;
        }
        if (document.hidden) {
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

        const v = mp.querySelector('video.html5-main-video') || document.querySelector('video');
        if (v) { bindVideoListeners(v); }

        const urlVid = getUrlVideoId();
        const resp = mp.getPlayerResponse?.();
        const playerVid = resp?.videoDetails?.videoId || null;
        const vid = urlVid || playerVid;
        if (!vid) { return; }

        if (vid !== currentVideoId) {
            resetVideoState(vid);
        }

        // Wait until movie_player has switched to the URL's video before treating old video buffers as healthy.
        const videoMatched = !urlVid || !playerVid || playerVid === urlVid;
        const stats = mp.getStatsForNerds?.();
        const pstate = mp.getPlayerStateObject?.();
        const playerState = mp.getPlayerState?.();
        const res = stats?.resolution || '';
        const bh = stats?.buffer_health_seconds || '';
        const bhSec = parseBufferSeconds(bh);
        const curTime = v ? v.currentTime : 0;

        if (Math.abs(curTime - lastTimeVal) > 0.05) {
            lastTimeVal = curTime;
            lastTimeAt = now;
        }

        // Video is healthy and actively playing (or intentionally paused with real buffer on the right video).
        const isPlaying = playerState === 1 && v && !v.paused && v.readyState >= 3 && bhSec > 0.5 && !pstate?.isBuffering;
        const isPausedWithBuffer = playerState === 2 && v && v.readyState >= 3 && bhSec > 0.5 && !pstate?.isBuffering && !isSpinnerVisible();
        if (videoMatched && (isPlaying || isPausedWithBuffer)) {
            stuckSince = 0;
            stopWatchdog();
            return;
        }

        // Detect stuck/deadlocked player:
        // 1. Classic s:45 / 0x0 / 0x0@... zero-buffer deadlock
        // 2. Any active buffering / visible spinner with <=0.1s buffer and readyState < 3
        // 3. Unstarted (ps=-1) with buffered media sitting at 0.00 right after a recovery kick
        const isZeroRes = res === '' || res === '0x0' || res.startsWith('0x0@') || res.startsWith('0x0 ');
        const isBufferingNow = Boolean(pstate?.isBuffering) || playerState === 3 || isSpinnerVisible();
        const timeStalled = (now - lastTimeAt) >= 1800;

        const isZeroBufHang = isBufferingNow && bhSec <= 0.05 && (!v || v.readyState <= 2) && (isZeroRes || timeStalled);
        const isUnstartedAfterKick = kickCount > 0 && playerState === -1 && v && v.readyState >= 3 && bhSec > 0.5 && curTime < 0.05;

        if (isUnstartedAfterKick && now - lastKickAt >= 600) {
            lastKickAt = now;
            log('Buffer flushed but player stayed unstarted (ps=-1) -> playVideo()');
            try { mp.playVideo?.(); } catch {}
            return;
        }

        if (!isZeroBufHang) {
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
                log('Deadlock detected (res=' + (res || 'empty') + ', bh=' + bh + ', rs=' + (v?.readyState ?? -1) + ') -> playVideo()');
                try { mp.playVideo?.(); } catch (e) { log('playVideo error:', e?.message || String(e)); }
            } else if (kickCount === 2) {
                log('Still stalled (res=' + (res || 'empty') + ', bh=' + bh + ') -> pauseVideo() + playVideo()');
                try {
                    mp.pauseVideo?.();
                    window.setTimeout(() => {
                        try { mp.playVideo?.(); } catch {}
                    }, 150);
                } catch (e) {
                    log('pause/play error:', e?.message || String(e));
                }
            } else {
                const tok = nextWorkingToken(vid, kickCount === 3 ? 'eafg' : 'inline');
                setYtcfgToken(tok);
                const prog = mp.getProgressState?.();
                const startSec = Math.floor(curTime || prog?.current || 0);
                log('Recovery #' + kickCount + ' -> loadVideoById(' + tok + ') for', vid, 'at', startSec + 's');
                try { mp.loadVideoById?.(vid, startSec); } catch (e) { log('loadVideoById error:', e?.message || String(e)); }
            }
        }
    }

    function onSpaNavigate() {
        cleanYtcfgUserAgent();
        const vid = getUrlVideoId();
        if (vid && vid !== currentVideoId) {
            resetVideoState(vid);
        }
        armWatchdog();
    }

    window.addEventListener('DOMContentLoaded', armWatchdog, { passive: true });
    window.addEventListener('yt-navigate-start', onSpaNavigate, { passive: true });
    window.addEventListener('yt-navigate-finish', onSpaNavigate, { passive: true });
    window.addEventListener('yt-page-data-updated', armWatchdog, { passive: true });
    window.addEventListener('popstate', onSpaNavigate, { passive: true });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            armWatchdog();
        } else {
            stopWatchdog();
        }
    }, { passive: true });

    if (document.readyState !== 'loading') {
        armWatchdog();
    }

    log('Loaded v1.1.0');
})();
