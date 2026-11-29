import {assert, test} from './harness.js';
import {formatTime, formatTrackText, nextLoopStatus, trackTypeOf} from '../format.js';

test('formatTrackText fills placeholders', () => {
    assert.equal(
        formatTrackText('{artist} — {track} ({album})', {artist: 'A', title: 'T', album: 'L'}),
        'A — T (L)');
    assert.equal(formatTrackText('{track} {track}', {title: 'x'}), 'x x');
});

test('formatTrackText strips separators left by empty fields', () => {
    assert.equal(formatTrackText('{artist} — {track}', {artist: '', title: 'Episode 1'}), 'Episode 1');
    assert.equal(formatTrackText('{track} - {artist}', {artist: '', title: 'Song'}), 'Song');
});

test('trackTypeOf handles all known track id formats', () => {
    assert.equal(trackTypeOf('/com/spotify/track/4uLU6hMCjMI75M1A2tKUQC'), 'track');
    assert.equal(trackTypeOf('/com/spotify/episode/abc'), 'episode');
    assert.equal(trackTypeOf('/com/spotify/ad/abc'), 'ad');
    assert.equal(trackTypeOf('spotify:track:abc'), 'track');
    assert.equal(trackTypeOf('spotify:local:a:b:c:1'), 'local');
    assert.equal(trackTypeOf('/org/ncspot/spotify/track/abc'), 'track');
    assert.equal(trackTypeOf(''), '');
    assert.equal(trackTypeOf(undefined), '');
});

test('formatTime renders m:ss and h:mm:ss', () => {
    assert.equal(formatTime(0), '0:00');
    assert.equal(formatTime(65_000_000), '1:05');
    assert.equal(formatTime(3_725_000_000), '1:02:05');
    assert.equal(formatTime(undefined), '0:00');
});

test('nextLoopStatus cycles None → Playlist → Track → None', () => {
    assert.equal(nextLoopStatus('None'), 'Playlist');
    assert.equal(nextLoopStatus('Playlist'), 'Track');
    assert.equal(nextLoopStatus('Track'), 'None');
});
