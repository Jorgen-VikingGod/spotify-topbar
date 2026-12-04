import {assert, listDir, read, test} from './harness.js';

const JS_FILES = listDir().filter(f => f.endsWith('.js'));
const SCHEMA = read('schemas/org.gnome.shell.extensions.spotify-topbar.gschema.xml');

test('metadata targets GNOME Shell 51 and matches the schema id', () => {
    const meta = JSON.parse(read('metadata.json'));
    assert.deepEqual(meta['shell-version'], ['51']);
    assert.equal(meta['settings-schema'], 'org.gnome.shell.extensions.spotify-topbar');
    assert.match(SCHEMA, new RegExp(`id="${meta['settings-schema']}"`));
});

test('no APIs removed or deprecated in GNOME 46–51 are used', () => {
    for (const file of JS_FILES) {
        const src = read(file);
        assert.doesNotMatch(src, /\b(remove|add)_actor\(/, `${file}: use add_child/remove_child`);
        assert.doesNotMatch(src, /(^|[^.\w])log(Error)?\(/m, `${file}: use console.*`);
        assert.doesNotMatch(src, /lookupByUUID/, `${file}: pass the Extension instead`);
        assert.doesNotMatch(src, /call_sync|new_for_bus_sync/, `${file}: no sync D-Bus in the shell`);
        assert.doesNotMatch(src, /vertical:\s*true/, `${file}: use orientation: Clutter.Orientation.VERTICAL`);
        assert.doesNotMatch(src, /imports\.(gi|ui|misc)/, `${file}: use ESM imports`);
    }
});

test('shell code uses no synchronous file IO (EGO-X-004)', () => {
    const SYNC_IO = /GLib\.file_get_contents|GLib\.file_set_contents|GLib\.mkdir_with_parents|\.load_contents\(|\.replace_contents\(|\.query_exists\(|\.enumerate_children\(|\.next_file\(|\.make_directory(_with_parents)?\(|\.delete\(null/;
    for (const file of JS_FILES.filter(f => f !== 'prefs.js'))
        assert.doesNotMatch(read(file), SYNC_IO, `${file}: use the async variant`);
});

test('every schema key is used by the extension or prefs', () => {
    const keys = [...SCHEMA.matchAll(/<key name="([^"]+)"/g)].map(m => m[1]);
    assert.ok(keys.length > 10, 'expected schema keys');
    const sources = JS_FILES.map(read).join('\n');
    for (const key of keys)
        assert.ok(sources.includes(`'${key}'`), `schema key "${key}" is unused`);
});

test('prefs group titles escape ampersands for Pango markup', () => {
    const src = read('prefs.js');
    for (const block of src.match(/new\s+Adw\.PreferencesGroup\(\{[\s\S]*?\}\)/g) ?? [])
        assert.doesNotMatch(block, /&(?!amp;)/, block);
});

test('indicator only lets the info area toggle the menu', () => {
    const src = read('indicator.js');
    assert.match(src, /_clickGesture\.set_enabled\(false\)/);
    assert.match(src, /new Clutter\.ClickGesture\(\)/);
});

test('follows the EGO best practices', () => {
    for (const file of JS_FILES) {
        const src = read(file);
        assert.doesNotMatch(src, /\b_init\(/, `${file}: use constructor() for GObject classes`);
        assert.doesNotMatch(src, /_destroyed\b/, `${file}: no lifecycle guard flags`);
        assert.doesNotMatch(src, /\?\.\(/, `${file}: no optional calls`);
        if (file !== 'prefs.js')
            assert.doesNotMatch(src, /gi:\/\/\w+\?version=/, `${file}: GNOME Shell already pins library versions`);
        if (file !== 'prefs.js')
            assert.doesNotMatch(src, /\.connect\('(?!notify::mapped|destroy)|connectSignal\(/, `${file}: use connectObject()`);
    }
    const meta = JSON.parse(read('metadata.json'));
    assert.ok(!('gettext-domain' in meta), 'metadata: gettext is not used');
});

test('stylesheet does not override #panel', () => {
    assert.doesNotMatch(read('stylesheet.css'), /#panel/);
});

// Shell-only imports (resource:///org/gnome/shell/…) can't resolve outside
// GNOME Shell, but the module is parsed before imports are linked, so a
// SyntaxError still surfaces here while a resolution error is expected.
test('all modules parse', async () => {
    for (const file of JS_FILES) {
        try {
            await import(`../${file}`);
        } catch (e) {
            assert.ok(!(e instanceof SyntaxError), `${file}: ${e.message}`);
        }
    }
});
