UUID := spotify-topbar@jorgen-vikinggod.github.com
EXT_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
SOURCES := extension.js indicator.js marquee.js mpris.js format.js prefs.js stylesheet.css metadata.json LICENSE

.PHONY: all schemas test test-headless install uninstall zip clean

all: schemas

schemas:
	glib-compile-schemas --strict schemas/

test: schemas
	gjs -m tests/run.js

# Symlink the working tree for development.
install: schemas
	mkdir -p $(dir $(EXT_DIR))
	ln -sfn $(CURDIR) $(EXT_DIR)
	@echo "Installed. Log out/in (Wayland) then: gnome-extensions enable $(UUID)"

uninstall:
	rm -f $(EXT_DIR)

zip:
	rm -f $(UUID).shell-extension.zip
	gnome-extensions pack --force \
		--extra-source=indicator.js \
		--extra-source=marquee.js \
		--extra-source=mpris.js \
		--extra-source=format.js \
		--extra-source=LICENSE \
		--schema=schemas/org.gnome.shell.extensions.spotify-topbar.gschema.xml \
		.

clean:
	rm -f schemas/gschemas.compiled *.zip

# Isolated headless GNOME Shell end-to-end test (does not touch your session).
test-headless:
	tests/headless/run.sh
