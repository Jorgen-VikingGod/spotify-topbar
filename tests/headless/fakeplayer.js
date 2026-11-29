// Fake Spotify MPRIS player used by tests/headless/run.sh.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const xml = `<node>
<interface name="org.mpris.MediaPlayer2.Player">
  <method name="Next"/><method name="Previous"/><method name="PlayPause"/>
  <method name="Seek"><arg direction="in" type="x"/></method>
  <method name="SetPosition"><arg direction="in" type="o"/><arg direction="in" type="x"/></method>
  <property name="PlaybackStatus" type="s" access="read"/>
  <property name="Metadata" type="a{sv}" access="read"/>
  <property name="Shuffle" type="b" access="readwrite"/>
  <property name="LoopStatus" type="s" access="readwrite"/>
  <property name="Position" type="x" access="read"/>
  <property name="Volume" type="d" access="readwrite"/>
  <property name="CanGoNext" type="b" access="read"/>
  <property name="CanGoPrevious" type="b" access="read"/>
  <property name="CanSeek" type="b" access="read"/>
  <signal name="Seeked"><arg type="x"/></signal>
</interface></node>`;

const tracks = [
  ['The Midnight Orchestra', 'An Exceptionally Long Song Title That Definitely Needs Scrolling (Extended Remix)', 'Night Drive Sessions'],
  ['Short', 'Fits', 'Album'],
];
let idx = 0, status = 'Playing', shuffle = true, loop = 'Playlist', volume = 0.5;
const art = ARGV[0] ?? '';
const log = m => printerr(`[fakeplayer] ${m}`);

function meta() {
  const [artist, title, album] = tracks[idx];
  return new GLib.Variant('a{sv}', {
    'mpris:trackid': new GLib.Variant('o', `/com/spotify/track/abc${idx}`),
    'mpris:length': new GLib.Variant('x', 245_000_000),
    'mpris:artUrl': new GLib.Variant('s', art),
    'xesam:title': new GLib.Variant('s', title),
    'xesam:album': new GLib.Variant('s', album),
    'xesam:artist': new GLib.Variant('as', [artist]),
  });
}
const props = {
  PlaybackStatus: () => new GLib.Variant('s', status),
  Metadata: meta,
  Shuffle: () => new GLib.Variant('b', shuffle),
  LoopStatus: () => new GLib.Variant('s', loop),
  Position: () => new GLib.Variant('x', 83_000_000),
  Volume: () => new GLib.Variant('d', volume),
  CanGoNext: () => new GLib.Variant('b', true),
  CanGoPrevious: () => new GLib.Variant('b', true),
  CanSeek: () => new GLib.Variant('b', true),
};
let impl;
function changed(...names) {
  const dict = {};
  for (const n of names) dict[n] = props[n]();
  Gio.DBus.session.emit_signal(null, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties',
    'PropertiesChanged', new GLib.Variant('(sa{sv}as)', ['org.mpris.MediaPlayer2.Player', dict, []]));
}
const obj = {
  PlayPause() { status = status === 'Playing' ? 'Paused' : 'Playing'; log(`PlayPause -> ${status}`); changed('PlaybackStatus'); },
  Next() { idx = (idx + 1) % tracks.length; log(`Next -> ${idx}`); changed('Metadata'); },
  Previous() { idx = (idx + tracks.length - 1) % tracks.length; log(`Previous -> ${idx}`); changed('Metadata'); },
  Seek(o) { log(`Seek ${o}`); },
  SetPosition(t, p) { log(`SetPosition ${t} ${p}`); },
  get PlaybackStatus() { return status; },
  get Metadata() { return meta(); },
  get Shuffle() { return shuffle; }, set Shuffle(v) { shuffle = v; log(`Shuffle=${v}`); changed('Shuffle'); },
  get LoopStatus() { return loop; }, set LoopStatus(v) { loop = v; log(`Loop=${v}`); changed('LoopStatus'); },
  get Position() { return 83_000_000; },
  get Volume() { return volume; }, set Volume(v) { volume = v; log(`Volume=${v}`); changed('Volume'); },
  get CanGoNext() { return true; }, get CanGoPrevious() { return true; }, get CanSeek() { return true; },
};
impl = Gio.DBusExportedObject.wrapJSObject(xml, obj);
impl.export(Gio.DBus.session, '/org/mpris/MediaPlayer2');
Gio.bus_own_name_on_connection(Gio.DBus.session, 'org.mpris.MediaPlayer2.spotify', 0, () => log('name acquired'), () => log('name lost'));
new GLib.MainLoop(null, false).run();
