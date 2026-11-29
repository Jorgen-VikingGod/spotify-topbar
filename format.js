// SPDX-License-Identifier: GPL-3.0-or-later
// Pure helpers (no GI imports) so they can be unit-tested with node.

const EDGE_JUNK = /^[\s\-–—|·•:]+|[\s\-–—|·•:]+$/g;
const KNOWN_TYPES = ['track', 'episode', 'local', 'ad', 'show'];

/**
 * Fill a format string such as "{artist} — {track}" with track metadata.
 * Separators left dangling by empty fields (e.g. podcasts without an
 * artist) are stripped from both ends.
 */
export function formatTrackText(format, {artist = '', title = '', album = ''} = {}) {
    return String(format ?? '')
        .replaceAll('{artist}', artist)
        .replaceAll('{track}', title)
        .replaceAll('{album}', album)
        .replace(EDGE_JUNK, '')
        .replace(/\s{2,}/g, ' ');
}

/**
 * Derive the item type from an MPRIS track id.
 *   Spotify >= 1.84: /com/spotify/track/<id>
 *   Spotify <  1.84: spotify:track:<id>
 *   ncspot:          /org/ncspot/spotify/track/<id>
 */
export function trackTypeOf(trackId) {
    const id = String(trackId ?? '');
    if (!id)
        return '';
    const parts = id.startsWith('spotify:') ? id.split(':') : id.split('/');
    return parts.find(p => KNOWN_TYPES.includes(p)) ?? '';
}

/** Format microseconds as m:ss or h:mm:ss. */
export function formatTime(us) {
    const total = Math.max(0, Math.floor(Number(us || 0) / 1e6));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Next MPRIS LoopStatus in the None → Playlist → Track cycle. */
export function nextLoopStatus(loop) {
    switch (loop) {
    case 'None': return 'Playlist';
    case 'Playlist': return 'Track';
    default: return 'None';
    }
}
