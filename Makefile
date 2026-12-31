UUID = floating-app-grid@shakerbr
INSTALL_DIR = $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
BUNDLE = $(UUID).shell-extension.zip

.PHONY: all check schemas pack install uninstall clean

all: install

check:
	node --check extension.js
	node --check overlay.js
	node --check tabStore.js
	node --check usageTracker.js
	node --check prefs.js

schemas:
	glib-compile-schemas schemas

pack: schemas
	gnome-extensions pack . --force \
		--extra-source=overlay.js \
		--extra-source=tabStore.js \
		--extra-source=usageTracker.js \
		--extra-source=stylesheet.css \
		-o .

install: pack
	gnome-extensions install --force $(BUNDLE)
	@echo "Installed $(UUID). Log out and back in on Wayland, then run: gnome-extensions enable $(UUID)"

uninstall:
	gnome-extensions uninstall $(UUID)

clean:
	rm -f $(BUNDLE) schemas/gschemas.compiled
