UUID := sift@alphabeast97.github.io
SCHEMA := schemas/org.gnome.shell.extensions.sift.gschema.xml
PREFIX ?= $(HOME)/.local
VERSION ?= $(shell sed -n 's/.*"version-name": "\([^"]*\)".*/\1/p' extension/metadata.json)

.PHONY: test test-fmt test-gjs test-rust test-schema test-release test-lifecycle test-shell check-pack ci-image test-shell-container lint build daemon daemon-debug extension perf perf-views resources

test-fmt:
	cargo fmt --manifest-path daemon/Cargo.toml --check

test-gjs:
	gjs -m extension/tests/unit/all.js

test-rust:
	@tmp=$$(mktemp -d); trap 'rm -rf "$$tmp"' EXIT; \
	XDG_DATA_HOME="$$tmp" dbus-run-session -- cargo test --manifest-path daemon/Cargo.toml

test-schema:
	@set -e; tmp=$$(mktemp -d); trap 'rm -rf "$$tmp"' EXIT; \
	glib-compile-schemas --strict --targetdir "$$tmp" extension/schemas; \
	GSETTINGS_SCHEMA_DIR="$$tmp" GSETTINGS_BACKEND=keyfile XDG_CONFIG_HOME="$$tmp" \
		gjs -m extension/tests/unit/schema.js

test-release:
	python3 tools/test/check_release_body.py

test-lifecycle: daemon-debug
	tools/test/run-daemon-lifecycle.sh

lint:
	npx eslint extension tools

build: daemon extension

daemon:
	cargo build --release --manifest-path daemon/Cargo.toml

daemon-debug:
	cargo build --manifest-path daemon/Cargo.toml

extension:
	mkdir -p dist
	gnome-extensions pack extension --schema=$(SCHEMA) --extra-source=src --extra-source=icons -o dist --force

test-shell: build
	tools/test/run-shell-test.sh

# Regenerates the numbers in the README Performance section.
perf: extension
	cargo test --release --manifest-path daemon/Cargo.toml benchmark_query_latency -- --ignored --nocapture
	SIFT_SCRIPT="$(CURDIR)/tools/perf/shell.js" tools/test/run-shell-test.sh

# Frame intervals for opens and view switches; relative numbers, not GPU time.
perf-views: extension
	SIFT_SCRIPT="$(CURDIR)/tools/perf/view-switch.js" tools/test/run-shell-test.sh

# Measures shell resource use for the release notes.
resources: extension
	rm -f dist/resource-report.json
	SIFT_RESOURCE_REPORT="$(CURDIR)/dist/resource-report.json" \
	SIFT_SCRIPT="$(CURDIR)/tools/perf/resources.js" tools/test/run-shell-test.sh
	@test -s dist/resource-report.json
	install -Dm0644 dist/resource-report.json docs/release-notes/$(VERSION)-resources.json
	@echo "wrote docs/release-notes/$(VERSION)-resources.json"

ci-image:
	docker build -t sift-gnome51:local tools/ci/gnome51

test-shell-container:
	docker run --rm \
		--user "$$(id -u):$$(id -g)" \
		-v /etc/passwd:/etc/passwd:ro \
		-v /etc/group:/etc/group:ro \
		-e HOME=/tmp \
		-e XDG_RUNTIME_DIR=/tmp/sift-runtime \
		-v "$(CURDIR):/src" -w /src \
		sift-gnome51:local \
		sh -c 'mkdir -p /tmp/sift-runtime && chmod 700 /tmp/sift-runtime && make test-shell'

check-pack: extension
	python3 tools/test/check_pack.py

test: test-gjs test-schema test-rust test-fmt test-lifecycle test-release lint

.PHONY: release release-artifacts install prefs uninstall packages

release: build
	install -m 0755 daemon/target/release/siftd dist/siftd
	$(MAKE) release-artifacts

release-artifacts: extension
	rm -rf dist/bundle
	mkdir -p dist/bundle/dist
	install -m 0755 dist/siftd dist/bundle/dist/siftd
	install -m 0644 dist/$(UUID).shell-extension.zip dist/bundle/dist/$(UUID).shell-extension.zip
	install -m 0755 packaging/install.sh packaging/sift.sh dist/bundle/
	install -m 0644 LICENSE THIRD_PARTY_NOTICES dist/bundle/
	tar -czf dist/sift-linux-x86_64.tar.gz -C dist/bundle .
	rm -rf dist/bundle
	install -m 0755 packaging/get.sh dist/get.sh
	cd dist && ls sift-linux-x86_64.tar.gz get.sh *.deb *.rpm *.pkg.tar.zst 2>/dev/null | sort -u | xargs -r sha256sum > SHA256SUMS

packages: release
	packaging/build-packages.sh

install: release
	packaging/install.sh --prefix "$(PREFIX)"

prefs:
	gnome-extensions prefs $(UUID)

uninstall:
	packaging/install.sh --uninstall --prefix "$(PREFIX)" $(if $(filter 1,$(KEEP)),--keep-data)
