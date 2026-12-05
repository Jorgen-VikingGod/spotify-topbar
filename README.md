# Spotify Topbar

![Spotify Topbar in the GNOME top bar](media/topbar.png)

<img src="media/card.png" alt="Now-playing card with album art, progress bar and controls" width="400">

A GNOME Shell **51** extension that shows the current Spotify track in the top bar:

- **Smooth scrolling title.** Long titles scroll pixel by pixel at a constant speed and loop seamlessly. The width stays fixed, so the bar doesn't jitter.
- **Inline controls.** Previous / play-pause / next sit right next to the title.
- **Now-playing card.** Click the title to open a card with album art, title, artist and album. It also has a seekable progress bar, shuffle, repeat (off / playlist / track) and *Open Spotify*.
- **Mouse shortcuts on the title:**
  - left click opens the card
  - middle click toggles play/pause
  - right click raises Spotify, or returns to the previous window if Spotify is already focused
  - scrolling over the indicator changes Spotify's volume
- Works with the official Spotify client (native, Snap or Flatpak) and with [ncspot](https://github.com/hrkfdn/ncspot), via MPRIS.
- Styling is scoped to the extension, so it fits the default top bar as well as floating or pill top bars such as [floating-topbar](https://github.com/nilaymallikk/floating-topbar).

## Install

### From a release (recommended)

Download the zip from the [latest release](https://github.com/Jorgen-VikingGod/spotify-topbar/releases/latest) and install it:

```bash
curl -LO https://github.com/Jorgen-VikingGod/spotify-topbar/releases/latest/download/spotify-topbar@jorgen-vikinggod.github.com.shell-extension.zip
gnome-extensions install --force spotify-topbar@jorgen-vikinggod.github.com.shell-extension.zip
```

If you previously used `make install` (a symlink to your checkout), run `make uninstall` first so the install doesn't replace the symlink.

Log out and back in (on Wayland GNOME Shell only discovers new extensions at login). Then enable it, either from the Extensions app or with:

```bash
gnome-extensions enable spotify-topbar@jorgen-vikinggod.github.com
```

### From source

```bash
git clone git@github.com:Jorgen-VikingGod/spotify-topbar.git
cd spotify-topbar
make install          # compiles the schema and symlinks into ~/.local/share/gnome-shell/extensions
```

On Wayland, log out and back in so GNOME Shell discovers the new extension. Then run:

```bash
gnome-extensions enable spotify-topbar@jorgen-vikinggod.github.com
```

To build the release zip yourself, run `make zip`. It produces `spotify-topbar@jorgen-vikinggod.github.com.shell-extension.zip`.

## Preferences

```bash
gnome-extensions prefs spotify-topbar@jorgen-vikinggod.github.com
```

| Group | Settings |
|---|---|
| Position | Panel area (left / center / right), index inside that area |
| Text & Scrolling | Track and podcast formats (`{artist}`, `{track}`, `{album}`), maximum width, scrolling on/off, speed, pause between loops, stop scrolling while paused |
| Visibility & Controls | Spotify icon, inline controls, album art; hide when not running / paused / stopped |

All settings apply live.

## Development

```bash
make test             # schema check + unit/static tests (gjs, no extra tooling)
make test-headless    # end-to-end: isolated headless GNOME Shell + fake Spotify player
journalctl --user -f -o cat /usr/bin/gnome-shell   # live logs from your real session
```

`make test-headless` starts a throwaway GNOME Shell with its own D-Bus session and its own config and data directories, so your running session is never touched. It also starts a fake Spotify MPRIS player and a probe extension. The probe:

1. clicks the controls and opens the card
2. checks shuffle and repeat, then disable/enable and moving the indicator to another panel area
3. checks that the indicator hides when the player quits
4. saves screenshots along the way

The run fails if the shell logs JS errors or Clutter/St warnings.

| File | Purpose |
|---|---|
| `extension.js` | Enable/disable, places the indicator in the panel |
| `indicator.js` | Panel button, inline controls, now-playing card, album-art cache |
| `marquee.js` | Fixed-width, pixel-smooth scrolling label |
| `mpris.js` | Async MPRIS client for Spotify / ncspot |
| `format.js` | Pure helpers (text format, track type, time), unit-tested |
| `prefs.js` | Adwaita preferences window |

### GNOME 51 notes

- `PanelMenu.Button` opens its menu through a `Clutter.ClickGesture` that fires on press. That gesture would swallow clicks on buttons placed inside it, so the extension disables it and attaches its own click gesture to the title area only.
- `St.BoxLayout` uses `orientation: Clutter.Orientation.VERTICAL` (the `vertical` property is deprecated).
- All D-Bus calls are asynchronous. `remove_actor`/`add_actor`, `log()`/`logError()` and `Extension.lookupByUUID` are gone.

## Credits

- [sp-tray](https://github.com/esenliyim/sp-tray) by Emre Şenliyim (GPL-3.0). The MPRIS handling (client watching, metadata retries), window toggling and icon lookup are based on it.
- [spotify-controller](https://github.com/NarkAgni/spotify-controller) by NarkAgni was a reference for the inline controls and scroll-to-change-volume.
- [floating-topbar](https://github.com/nilaymallikk/floating-topbar) was a reference for GNOME 51 extension structure.

## Support

If Spotify Topbar is useful to you, you can buy me a beer or a coffee:

[buymeacoffee.com/jorgenvikinggod](https://buymeacoffee.com/jorgenvikinggod)

Thanks for your support! 🍺☕

## License

GPL-3.0-or-later, see [LICENSE](LICENSE).
