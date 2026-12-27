APP_HOME ?= ${HOME}/.config/herdr-app

# The app home is created by Herdr on first run; run `make init` after that.
# Only personal files are tracked: settings, keys, the cloned layout, the
# catppuccin theme and the custom mods. App-written state (view.json,
# shared.json, installed.json, layouts/.state, jsconfig.json, *.d.ts inside
# mods) stays out of the repo. Herdr writes settings.json and the shown
# layout through these symlinks, so the repo follows live changes.

.PHONY: init
init:
	mkdir -p ${APP_HOME}/themes ${APP_HOME}/layouts
	ln -svf ${CURDIR}/keys.json ${APP_HOME}/keys.json
	ln -svf ${CURDIR}/settings.json ${APP_HOME}/settings.json
	ln -svf ${CURDIR}/themes/catppuccin.json ${APP_HOME}/themes/catppuccin.json
	ln -svf ${CURDIR}/layouts/my-main.json ${APP_HOME}/layouts/my-main.json
	ln -svf ${CURDIR}/layouts/agent-conductor.json ${APP_HOME}/layouts/agent-conductor.json
	mkdir -p ${APP_HOME}/mods/my-picker ${APP_HOME}/mods/my-tabs ${APP_HOME}/mods/my-pane ${APP_HOME}/mods/my-sessions ${APP_HOME}/mods/agent-conductor
	ln -svf ${CURDIR}/mods/my-pane/main.js ${APP_HOME}/mods/my-pane/main.js
	ln -svf ${CURDIR}/mods/my-pane/mod.json ${APP_HOME}/mods/my-pane/mod.json
	ln -svf ${CURDIR}/mods/my-picker/main.js ${APP_HOME}/mods/my-picker/main.js
	ln -svf ${CURDIR}/mods/my-picker/mod.json ${APP_HOME}/mods/my-picker/mod.json
	ln -svf ${CURDIR}/mods/my-sessions/main.js ${APP_HOME}/mods/my-sessions/main.js
	ln -svf ${CURDIR}/mods/my-sessions/mod.json ${APP_HOME}/mods/my-sessions/mod.json
	ln -svf ${CURDIR}/mods/agent-conductor/main.js ${APP_HOME}/mods/agent-conductor/main.js
	ln -svf ${CURDIR}/mods/agent-conductor/mod.json ${APP_HOME}/mods/agent-conductor/mod.json
	mkdir -p ${HOME}/.local/bin
	ln -svf $(abspath ${CURDIR}/..)/coding-agent/skills/agent-conductor/scripts/spawn ${HOME}/.local/bin/conductor-spawn
	ln -svf ${CURDIR}/mods/my-tabs/main.js ${APP_HOME}/mods/my-tabs/main.js
	ln -svf ${CURDIR}/mods/my-tabs/mod.json ${APP_HOME}/mods/my-tabs/mod.json
	ln -svf ${CURDIR}/mods/my-tabs/win-close.svg ${APP_HOME}/mods/my-tabs/win-close.svg
	ln -svf ${CURDIR}/mods/my-tabs/win-max.svg ${APP_HOME}/mods/my-tabs/win-max.svg
	ln -svf ${CURDIR}/mods/my-tabs/win-min.svg ${APP_HOME}/mods/my-tabs/win-min.svg
	ln -svf ${CURDIR}/mods/my-tabs/win-restore.svg ${APP_HOME}/mods/my-tabs/win-restore.svg

.PHONY: clean
clean:
	for f in keys.json settings.json themes/catppuccin.json layouts/my-main.json layouts/agent-conductor.json \
		mods/my-picker/main.js mods/my-picker/mod.json \
		mods/my-pane/main.js mods/my-pane/mod.json \
		mods/my-sessions/main.js mods/my-sessions/mod.json \
		mods/agent-conductor/main.js mods/agent-conductor/mod.json \
		mods/my-tabs/main.js mods/my-tabs/mod.json \
		mods/my-tabs/win-close.svg mods/my-tabs/win-max.svg \
		mods/my-tabs/win-min.svg mods/my-tabs/win-restore.svg; do \
		if [ -L ${APP_HOME}/$$f ]; then unlink ${APP_HOME}/$$f; fi; \
	done
	if [ -L ${HOME}/.local/bin/conductor-spawn ]; then unlink ${HOME}/.local/bin/conductor-spawn; fi
