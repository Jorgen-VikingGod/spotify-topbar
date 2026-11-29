// Minimal test harness for gjs (available on every GNOME system).
import GLib from 'gi://GLib';

export const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(
    GLib.filename_from_uri(import.meta.url)[0]));

const decoder = new TextDecoder();

export function read(relPath) {
    const [, bytes] = GLib.file_get_contents(GLib.build_filenamev([ROOT, relPath]));
    return decoder.decode(bytes);
}

export function listDir(relPath = '.') {
    const dir = GLib.Dir.open(GLib.build_filenamev([ROOT, relPath]), 0);
    const names = [];
    let name;
    while ((name = dir.read_name()) !== null)
        names.push(name);
    dir.close();
    return names.sort();
}

const tests = [];
export function test(name, fn) {
    tests.push({name, fn});
}

class AssertionError extends Error {}

export const assert = {
    ok(value, message = 'expected truthy value') {
        if (!value)
            throw new AssertionError(message);
    },
    equal(actual, expected, message) {
        if (actual !== expected)
            throw new AssertionError(message ?? `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    },
    deepEqual(actual, expected, message) {
        const a = JSON.stringify(actual), e = JSON.stringify(expected);
        if (a !== e)
            throw new AssertionError(message ?? `expected ${e}, got ${a}`);
    },
    match(string, regex, message) {
        if (!regex.test(string))
            throw new AssertionError(message ?? `expected match for ${regex}`);
    },
    doesNotMatch(string, regex, message) {
        if (regex.test(string))
            throw new AssertionError(message ?? `unexpected match for ${regex}`);
    },
};

export async function run() {
    let failed = 0;
    for (const {name, fn} of tests) {
        try {
            await fn();
            print(`ok     ${name}`);
        } catch (e) {
            failed++;
            print(`FAIL   ${name}\n       ${e.message}`);
        }
    }
    print(`\n${tests.length - failed}/${tests.length} passed`);
    return failed;
}
