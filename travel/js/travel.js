(() => {
    "use strict";

    // =========================================================
    // State
    // =========================================================
    const state = {
        locations: [],
        world: null,
        svg: null,
        mapLayer: null,
        countriesLayer: null,
        pinsLayer: null,
        projection: null,
        pathGen: null,
        zoom: null,
        width: 0,
        height: 0,
        currentTransform: d3.zoomIdentity,

        // Tooltip hover state
        tooltipLoc: null,
        tooltipHideTimer: null,

        // Search state
        searchMatches: [],
        searchSelectedIdx: -1,
        hoveredSearchLoc: null,

        // Lightbox state
        activeLocation: null,
        activeIndex: 0,
        isZoomed: false,
        preloaded: new Set(),
        touchStartX: 0,
        touchStartY: 0,
    };

    // DOM refs
    const els = {
        stage: document.getElementById("map-stage"),
        svg: document.getElementById("world-map"),
        loader: document.getElementById("map-loader"),
        hint: document.getElementById("map-hint"),

        searchDock: document.getElementById("search-dock"),
        searchPill: document.getElementById("search-pill"),
        searchInput: document.getElementById("search-input"),
        searchClear: document.getElementById("search-clear"),
        searchResults: document.getElementById("search-results"),

        statCountries: document.getElementById("stat-countries"),
        statPlaces: document.getElementById("stat-places"),
        statPhotos: document.getElementById("stat-photos"),

        btnZoomIn: document.getElementById("btn-zoom-in"),
        btnZoomOut: document.getElementById("btn-zoom-out"),
        btnFitPins: document.getElementById("btn-fit-pins"),
        btnReset: document.getElementById("btn-reset"),

        tooltip: document.getElementById("map-tooltip"),
        tooltipAccent: document.getElementById("tooltip-accent"),
        tooltipThumb: document.getElementById("tooltip-thumb"),
        tooltipCount: document.getElementById("tooltip-count"),
        tooltipTitle: document.getElementById("tooltip-title"),
        tooltipMeta: document.getElementById("tooltip-meta"),

        lightbox: document.getElementById("lightbox"),
        lbBackdrop: document.getElementById("lb-backdrop"),
        lbAccentDot: document.getElementById("lb-accent-dot"),
        lbLocationName: document.getElementById("lb-location-name"),
        lbRegion: document.getElementById("lb-region"),
        lbCoords: document.getElementById("lb-coords"),
        lbCoordsText: document.getElementById("lb-coords-text"),
        lbDownloadBtn: document.getElementById("lb-download-btn"),
        lbZoomBtn: document.getElementById("lb-zoom-btn"),
        lbFullscreenBtn: document.getElementById("lb-fullscreen-btn"),
        lbCloseBtn: document.getElementById("lb-close-btn"),
        lbStage: document.getElementById("lb-stage"),
        lbFrame: document.getElementById("lb-frame"),
        lbShimmer: document.getElementById("lb-shimmer"),
        lbImgBlur: document.getElementById("lb-img-blur"),
        lbImgMain: document.getElementById("lb-img-main"),
        lbPrev: document.getElementById("lb-prev"),
        lbNext: document.getElementById("lb-next"),
        lbPhotoTitle: document.getElementById("lb-photo-title"),
        lbPhotoDate: document.querySelector("#lb-photo-date span"),
        lbPhotoCamera: document.querySelector("#lb-photo-camera span"),
        lbCounter: document.getElementById("lb-counter"),
        lbFilmstrip: document.getElementById("lb-filmstrip"),
    };

    // =========================================================
    // Helpers
    // =========================================================
    function hexToRgba(hex, alpha) {
        const clean = hex.replace("#", "");
        const num = parseInt(clean, 16);
        const r = (num >> 16) & 255;
        const g = (num >> 8) & 255;
        const b = num & 255;
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }

    function formatCoords([lon, lat]) {
        const latDir = lat >= 0 ? "N" : "S";
        const lonDir = lon >= 0 ? "E" : "W";
        return `${Math.abs(lat).toFixed(4)}° ${latDir}, ${Math.abs(lon).toFixed(4)}° ${lonDir}`;
    }

    function dismissHint() {
        if (els.hint && !els.hint.classList.contains("is-faded")) {
            els.hint.classList.add("is-faded");
        }
    }

    // =========================================================
    // Initialize & Load Data
    // =========================================================
    async function init() {
        try {
            const [worldData, tripsData] = await Promise.all([
                d3.json("data/countries-50m.json"),
                d3.json("data/trips.json?v=4"),
            ]);

            state.world = worldData;
            state.locations = tripsData.locations || [];

            updateStats();
            setupMap();
            bindTooltip();
            bindSearch();
            bindControls();
            bindLightboxEvents();

            els.loader.classList.add("is-hidden");

            // Support direct deep link via URL hash (e.g., /travel/#cradle-mountain)
            const initialHash = window.location.hash.replace("#", "");
            if (initialHash) {
                const match = state.locations.find((l) => l.id === initialHash);
                if (match) {
                    openLightbox(match, 0);
                }
            }
        } catch (err) {
            console.error("Failed to initialize travel map:", err);
            els.loader.innerHTML = `<span>Could not load map data. Please refresh.</span>`;
        }
    }

    function updateStats() {
        const countries = new Set(state.locations.map((l) => l.country)).size;
        const places = state.locations.length;
        const photos = state.locations.reduce((acc, l) => acc + l.photos.length, 0);

        els.statCountries.textContent = countries;
        els.statPlaces.textContent = places;
        els.statPhotos.textContent = photos;
    }

    // =========================================================
    // Predictive Search Bar
    // =========================================================
    function escapeHtml(str) {
        return str.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    }

    function highlightMatch(text, query) {
        if (!query) return escapeHtml(text);
        const safe = escapeHtml(text);
        const q = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return safe.replace(new RegExp(`(${q})`, "ig"), "<mark>$1</mark>");
    }

    function computeSearchMatches(rawQuery) {
        const q = rawQuery.trim().toLowerCase();
        if (!q) {
            // Default quick predictive suggestions (first 6 places)
            return state.locations.slice(0, 6).map((loc) => ({
                loc,
                photoIndex: 0,
                subtitle: loc.region,
                score: 0,
            }));
        }

        const results = [];
        state.locations.forEach((loc) => {
            const nameL = loc.name.toLowerCase();
            const regionL = loc.region.toLowerCase();
            const countryL = loc.country.toLowerCase();

            let score = 0;
            let matchedPhotoIdx = 0;
            let subtitle = loc.region;

            if (nameL.startsWith(q)) score = 100;
            else if (nameL.includes(q)) score = 80;
            else if (countryL.startsWith(q)) score = 70;
            else if (regionL.includes(q) || countryL.includes(q)) score = 60;

            // Also search inside individual photo titles (e.g. "Wineglass Bay", "Marina Bay")
            const photoHit = loc.photos.findIndex((p) => p.title.toLowerCase().includes(q));
            if (photoHit !== -1) {
                matchedPhotoIdx = photoHit;
                if (score < 75) {
                    score = 75;
                    subtitle = `${loc.photos[photoHit].title} · ${loc.country}`;
                }
            }

            if (score > 0) {
                results.push({ loc, photoIndex: matchedPhotoIdx, subtitle, score });
            }
        });

        results.sort((a, b) => b.score - a.score || a.loc.name.localeCompare(b.loc.name));
        return results.slice(0, 6);
    }

    function renderSearchDropdown(query) {
        const matches = computeSearchMatches(query);
        state.searchMatches = matches;
        state.searchSelectedIdx = matches.length ? 0 : -1;

        els.searchResults.innerHTML = "";
        if (!matches.length) {
            els.searchResults.innerHTML = `<div class="search-empty">No matching places found</div>`;
        } else {
            matches.forEach((item, idx) => {
                const { loc, photoIndex, subtitle } = item;
                const thumb = loc.photos[photoIndex]?.thumb || loc.photos[0]?.thumb || "";
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = `search-option${idx === 0 ? " is-selected" : ""}`;
                btn.setAttribute("role", "option");
                btn.setAttribute("aria-selected", idx === 0 ? "true" : "false");
                btn.style.setProperty("--opt-accent", loc.accent);
                btn.innerHTML = `
                    <span class="search-opt-dot"></span>
                    <div class="search-opt-thumb"><img src="${thumb}" alt="" loading="lazy" /></div>
                    <div class="search-opt-info">
                        <div class="search-opt-title">${highlightMatch(loc.name, query.trim())}</div>
                        <div class="search-opt-sub">${highlightMatch(subtitle, query.trim())}</div>
                    </div>
                    <span class="search-opt-count">${loc.photos.length}</span>
                `;

                btn.addEventListener("mouseenter", () => {
                    setSearchSelection(idx);
                    if (state.hoveredSearchLoc && state.hoveredSearchLoc !== loc) {
                        highlightLocation(state.hoveredSearchLoc, false);
                    }
                    state.hoveredSearchLoc = loc;
                    highlightLocation(loc, true);
                });

                btn.addEventListener("mouseleave", () => {
                    if (state.hoveredSearchLoc === loc) {
                        highlightLocation(loc, false);
                        state.hoveredSearchLoc = null;
                    }
                });

                btn.addEventListener("click", () => selectSearchMatch(item));
                els.searchResults.appendChild(btn);
            });
        }

        els.searchResults.classList.add("is-open");
        els.searchInput.setAttribute("aria-expanded", "true");
    }

    function setSearchSelection(idx) {
        state.searchSelectedIdx = idx;
        els.searchResults.querySelectorAll(".search-option").forEach((el, i) => {
            const active = i === idx;
            el.classList.toggle("is-selected", active);
            el.setAttribute("aria-selected", active ? "true" : "false");
        });
    }

    function closeSearchDropdown() {
        els.searchResults.classList.remove("is-open");
        els.searchInput.setAttribute("aria-expanded", "false");
        if (state.hoveredSearchLoc) {
            highlightLocation(state.hoveredSearchLoc, false);
            state.hoveredSearchLoc = null;
        }
    }

    function selectSearchMatch(item) {
        if (!item) return;
        dismissHint();
        hideTooltip();
        closeSearchDropdown();
        els.searchInput.blur();
        flyToLocation(item.loc, () => openLightbox(item.loc, item.photoIndex));
    }

    function bindSearch() {
        els.searchInput.addEventListener("focus", () => {
            renderSearchDropdown(els.searchInput.value);
        });

        els.searchInput.addEventListener("input", () => {
            const val = els.searchInput.value;
            els.searchPill.classList.toggle("has-value", val.length > 0);
            renderSearchDropdown(val);
        });

        els.searchInput.addEventListener("keydown", (e) => {
            const len = state.searchMatches.length;
            if (e.key === "ArrowDown" && len) {
                e.preventDefault();
                setSearchSelection((state.searchSelectedIdx + 1) % len);
            } else if (e.key === "ArrowUp" && len) {
                e.preventDefault();
                setSearchSelection((state.searchSelectedIdx - 1 + len) % len);
            } else if (e.key === "Enter" && len && state.searchSelectedIdx >= 0) {
                e.preventDefault();
                selectSearchMatch(state.searchMatches[state.searchSelectedIdx]);
            } else if (e.key === "Escape") {
                closeSearchDropdown();
                els.searchInput.blur();
            }
        });

        els.searchClear.addEventListener("click", () => {
            els.searchInput.value = "";
            els.searchPill.classList.remove("has-value");
            els.searchInput.focus();
            renderSearchDropdown("");
        });

        // Close dropdown when clicking outside
        document.addEventListener("click", (e) => {
            if (!els.searchDock.contains(e.target)) {
                closeSearchDropdown();
            }
        });

        // Press "/" anywhere on map to focus search
        document.addEventListener("keydown", (e) => {
            if (
                e.key === "/" &&
                !state.activeLocation &&
                document.activeElement !== els.searchInput
            ) {
                e.preventDefault();
                els.searchInput.focus();
            }
        });
    }

    // =========================================================
    // World Map Rendering (D3 + TopoJSON)
    // =========================================================
    function setupMap() {
        state.svg = d3.select(els.svg);
        state.svg.selectAll("*").remove();

        state.mapLayer = state.svg.append("g").attr("class", "map-layer");
        state.countriesLayer = state.mapLayer.append("g").attr("class", "countries-layer");
        state.pinsLayer = state.mapLayer.append("g").attr("class", "pins-layer");

        // Zoom behavior
        state.zoom = d3
            .zoom()
            .scaleExtent([1, 14])
            .on("zoom", (event) => {
                state.currentTransform = event.transform;
                state.mapLayer.attr("transform", event.transform);
                updatePinScales(event.transform.k);
                hideTooltip();
                if (event.sourceEvent) dismissHint();
            });

        state.svg.call(state.zoom);

        renderGeometry();

        // Responsive resize
        let resizeTimer;
        window.addEventListener("resize", () => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                renderGeometry();
                state.svg.call(state.zoom.transform, d3.zoomIdentity);
            }, 140);
        });
    }

    function renderGeometry() {
        const rect = els.stage.getBoundingClientRect();
        state.width = rect.width;
        state.height = rect.height;

        state.svg.attr("viewBox", `0 0 ${state.width} ${state.height}`);

        // Fit flat 2D Equirectangular projection cleanly across the viewport
        const padX = Math.max(20, state.width * 0.035);
        const padTop = state.width < 900 ? 78 : 100;
        const padBottom = state.width < 900 ? 86 : 92;

        const countries = topojson.feature(state.world, state.world.objects.countries);
        // Filter out Antarctica (id 010) for a sleek, wide flat 2D world framing
        countries.features = countries.features.filter((f) => String(f.id) !== "010");

        state.projection = d3.geoEquirectangular().fitExtent(
            [
                [padX, padTop],
                [state.width - padX, state.height - padBottom],
            ],
            countries
        );
        state.pathGen = d3.geoPath(state.projection);

        // Clear and redraw base layers
        state.countriesLayer.selectAll("*").remove();
        state.pinsLayer.selectAll("*").remove();

        // Subtle flat 2D lat/lon graticule grid
        const graticule = d3.geoGraticule().step([30, 30]).extent([[-180, -60], [180, 84]]);
        state.countriesLayer
            .append("path")
            .datum(graticule())
            .attr("class", "map-graticule")
            .attr("d", state.pathGen);

        // Country polygons (uniform dark slate by default; dynamically tinted on pin hover)
        state.countriesLayer
            .selectAll("path.country")
            .data(countries.features)
            .join("path")
            .attr("class", "country")
            .attr("data-country-id", (d) => String(d.id))
            .attr("d", state.pathGen);

        // Render location pins
        const pinGroups = state.pinsLayer
            .selectAll("g.map-pin")
            .data(state.locations, (d) => d.id)
            .join("g")
            .attr("class", "map-pin")
            .attr("tabindex", "0")
            .attr("role", "button")
            .attr("aria-label", (d) => `${d.name}, ${d.photos.length} photos`)
            .attr("data-id", (d) => d.id)
            .attr("transform", (d) => {
                const [x, y] = state.projection(d.coordinates);
                return `translate(${x}, ${y})`;
            })
            .each(function (d, i) {
                this.style.setProperty("--pin-accent", d.accent);
                this.style.setProperty("--pin-delay", `${160 + i * 110}ms`);
            });

        const inner = pinGroups
            .append("g")
            .attr("class", "pin-scale-wrap is-entering")
            .on("animationend", function () {
                this.classList.remove("is-entering");
            });

        // Generous invisible click target
        inner.append("circle").attr("class", "pin-hit").attr("r", 15);
        // Animated expanding pulse halo
        inner.append("circle").attr("class", "pin-pulse").attr("r", 7);
        // Crisp white ring
        inner.append("circle").attr("class", "pin-halo").attr("r", 7.5);
        // Colored core
        inner.append("circle").attr("class", "pin-core").attr("r", 5.2);
        // Tiny glossy highlight
        inner.append("circle").attr("class", "pin-shine").attr("cx", -1.6).attr("cy", -1.6).attr("r", 1.5);

        pinGroups
            .on("mouseenter", function (event, d) {
                cancelTooltipHide();
                if (state.tooltipLoc && state.tooltipLoc !== d) {
                    highlightLocation(state.tooltipLoc, false);
                }
                d3.select(this).raise();
                highlightLocation(d, true);
                showTooltip(d, this);
            })
            .on("mouseleave", function (event, d) {
                scheduleTooltipHide(d);
            })
            .on("click", function (event, d) {
                event.stopPropagation();
                dismissHint();
                hideTooltip(true);
                openLightbox(d, 0);
            })
            .on("keydown", function (event, d) {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    hideTooltip();
                    openLightbox(d, 0);
                }
            });

        updatePinScales(state.currentTransform.k);
    }

    function updatePinScales(k) {
        // Keep pins crisp and readable at any zoom level
        const inv = 1 / Math.pow(k, 0.78);
        state.pinsLayer.selectAll("g.map-pin").attr("transform", (d) => {
            const [x, y] = state.projection(d.coordinates);
            return `translate(${x}, ${y}) scale(${inv})`;
        });
    }

    function highlightLocation(loc, isActive) {
        // Highlight pin
        const pin = state.pinsLayer.select(`g.map-pin[data-id="${loc.id}"]`);
        pin.classed("is-active", isActive);
        if (isActive) pin.raise();

        // Dynamically tint host country in the hovered pin's accent color
        if (loc.countryId) {
            const countryPaths = state.countriesLayer.selectAll(
                `path.country[data-country-id="${loc.countryId}"]`
            );
            if (isActive) {
                countryPaths.each(function () {
                    this.style.setProperty("--country-fill-hover", hexToRgba(loc.accent, 0.3));
                    this.style.setProperty("--country-stroke", hexToRgba(loc.accent, 0.88));
                    this.style.setProperty("--country-glow", hexToRgba(loc.accent, 0.5));
                });
            }
            countryPaths.classed("is-highlighted", isActive);
        }
    }

    // =========================================================
    // Camera / Zoom Helpers
    // =========================================================
    function fitAllVisited(duration = 750) {
        if (!state.locations.length || !state.projection) return;
        const pts = state.locations.map((l) => state.projection(l.coordinates));
        const xs = pts.map((p) => p[0]);
        const ys = pts.map((p) => p[1]);
        const minX = Math.min(...xs);
        const maxX = Math.max(...xs);
        const minY = Math.min(...ys);
        const maxY = Math.max(...ys);

        const dx = Math.max(maxX - minX, 80);
        const dy = Math.max(maxY - minY, 80);
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;

        const scale = Math.min(5.2, 0.62 / Math.max(dx / state.width, dy / state.height));
        const tx = state.width / 2 - scale * cx;
        const ty = state.height / 2 - scale * cy;

        state.svg
            .transition()
            .duration(duration)
            .ease(d3.easeCubicInOut)
            .call(state.zoom.transform, d3.zoomIdentity.translate(tx, ty).scale(scale));
    }

    function flyToLocation(loc, onDone) {
        const [x, y] = state.projection(loc.coordinates);
        const targetScale = Math.max(state.currentTransform.k, 3.2);
        const tx = state.width / 2 - targetScale * x;
        const ty = state.height / 2 - targetScale * y;

        state.svg
            .transition()
            .duration(520)
            .ease(d3.easeCubicInOut)
            .call(state.zoom.transform, d3.zoomIdentity.translate(tx, ty).scale(targetScale))
            .on("end", () => {
                if (typeof onDone === "function") onDone();
            });
    }

    function bindControls() {
        els.btnZoomIn.addEventListener("click", () => {
            dismissHint();
            state.svg.transition().duration(320).call(state.zoom.scaleBy, 1.55);
        });
        els.btnZoomOut.addEventListener("click", () => {
            dismissHint();
            state.svg.transition().duration(320).call(state.zoom.scaleBy, 1 / 1.55);
        });
        els.btnFitPins.addEventListener("click", () => {
            dismissHint();
            fitAllVisited(700);
        });
        els.btnReset.addEventListener("click", () => {
            dismissHint();
            state.svg
                .transition()
                .duration(650)
                .ease(d3.easeCubicInOut)
                .call(state.zoom.transform, d3.zoomIdentity);
        });
    }

    // =========================================================
    // Interactive Hover Tooltip Card
    // =========================================================
    function cancelTooltipHide() {
        if (state.tooltipHideTimer) {
            clearTimeout(state.tooltipHideTimer);
            state.tooltipHideTimer = null;
        }
    }

    function scheduleTooltipHide(loc) {
        cancelTooltipHide();
        state.tooltipHideTimer = setTimeout(() => {
            if (loc) highlightLocation(loc, false);
            hideTooltip(false);
        }, 220);
    }

    function bindTooltip() {
        els.tooltip.addEventListener("mouseenter", () => {
            cancelTooltipHide();
            if (state.tooltipLoc) {
                highlightLocation(state.tooltipLoc, true);
            }
        });

        els.tooltip.addEventListener("mouseleave", () => {
            scheduleTooltipHide(state.tooltipLoc);
        });

        els.tooltip.addEventListener("click", (e) => {
            e.stopPropagation();
            const loc = state.tooltipLoc;
            if (!loc) return;
            dismissHint();
            hideTooltip(true);
            openLightbox(loc, 0);
        });
    }

    function showTooltip(loc, pinEl) {
        const cover = loc.photos[0];
        if (!cover) return;

        cancelTooltipHide();
        state.tooltipLoc = loc;

        els.tooltip.style.setProperty("--tooltip-accent", loc.accent);
        els.tooltipAccent.style.background = loc.accent;
        els.tooltipThumb.src = cover.thumb;
        els.tooltipThumb.alt = loc.name;
        els.tooltipTitle.textContent = loc.name;
        els.tooltipMeta.textContent = loc.date ? `${loc.region} · ${loc.date}` : loc.region;
        els.tooltipCount.textContent =
            loc.photos.length === 1 ? "1 photo" : `${loc.photos.length} photos`;

        // Measure pin screen center
        const pinRect = pinEl.getBoundingClientRect();
        const pinX = pinRect.left + pinRect.width / 2;
        const pinY = pinRect.top + pinRect.height / 2;

        const ttWidth = 248;
        const ttHeight = 232;
        const margin = 16;

        let x = pinX - ttWidth / 2;
        let y = pinY - ttHeight - 14;

        // Flip below if too close to top bar
        if (y < 76) {
            y = pinY + 14;
        }
        // Clamp horizontally inside viewport
        x = Math.max(margin, Math.min(window.innerWidth - ttWidth - margin, x));
        y = Math.max(margin, Math.min(window.innerHeight - ttHeight - margin, y));

        els.tooltip.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) scale(1)`;
        els.tooltip.setAttribute("aria-hidden", "false");
        els.tooltip.classList.add("is-visible");
    }

    function hideTooltip(clearHighlight = true) {
        cancelTooltipHide();
        if (clearHighlight && state.tooltipLoc) {
            highlightLocation(state.tooltipLoc, false);
        }
        state.tooltipLoc = null;
        els.tooltip.classList.remove("is-visible");
        els.tooltip.setAttribute("aria-hidden", "true");
    }

    // =========================================================
    // 4K Cinema Photo Carousel Lightbox
    // =========================================================
    function openLightbox(loc, index = 0) {
        state.activeLocation = loc;
        state.activeIndex = index;
        resetZoom();

        els.lightbox.style.setProperty("--lb-accent", loc.accent);
        els.lbAccentDot.style.background = loc.accent;
        els.lbAccentDot.style.color = loc.accent;
        els.lbLocationName.textContent = loc.name;
        els.lbRegion.textContent = loc.region;

        // Show/hide nav arrows & filmstrip based on photo count
        const multi = loc.photos.length > 1;
        els.lbPrev.classList.toggle("is-hidden", !multi);
        els.lbNext.classList.toggle("is-hidden", !multi);
        els.lbFilmstrip.classList.toggle("is-hidden", !multi);

        buildFilmstrip(loc);
        renderSlide(index);

        els.lightbox.classList.add("is-open");
        els.lightbox.setAttribute("aria-hidden", "false");

        // Update URL hash quietly for shareable links
        if (history.replaceState) {
            history.replaceState(null, "", `#${loc.id}`);
        }
    }

    function closeLightbox() {
        if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
        }
        resetZoom();
        els.lightbox.classList.remove("is-open");
        els.lightbox.setAttribute("aria-hidden", "true");
        state.activeLocation = null;

        if (history.replaceState) {
            history.replaceState(null, "", window.location.pathname);
        }
    }

    function buildFilmstrip(loc) {
        els.lbFilmstrip.innerHTML = "";
        loc.photos.forEach((photo, idx) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "film-thumb";
            btn.setAttribute("role", "tab");
            btn.setAttribute("aria-label", `View ${photo.title}`);
            btn.innerHTML = `<img src="${photo.thumb}" alt="${photo.title}" loading="lazy" />`;
            btn.addEventListener("click", () => {
                if (idx !== state.activeIndex) {
                    resetZoom();
                    renderSlide(idx);
                }
            });
            els.lbFilmstrip.appendChild(btn);
        });
    }

    function renderSlide(index) {
        const loc = state.activeLocation;
        if (!loc) return;

        const total = loc.photos.length;
        const safeIdx = ((index % total) + total) % total;
        state.activeIndex = safeIdx;
        const photo = loc.photos[safeIdx];

        // Update caption & metadata
        els.lbPhotoTitle.textContent = photo.title;
        const dateVal = photo.date || loc.date || "";
        els.lbPhotoDate.textContent = dateVal;
        els.lbPhotoDate.parentElement.style.display = dateVal ? "" : "none";
        const camVal = photo.camera || "";
        els.lbPhotoCamera.textContent = camVal;
        els.lbPhotoCamera.parentElement.style.display = camVal ? "" : "none";
        els.lbCounter.textContent = `${safeIdx + 1} / ${total}`;

        // Exact GPS coordinates link to Google Maps
        const coords = photo.coordinates || loc.coordinates;
        els.lbCoordsText.textContent = formatCoords(coords);
        els.lbCoords.href = `https://www.google.com/maps?q=${coords[1]},${coords[0]}`;

        // Original full-res JPG download button (hosted on Cloudflare R2)
        if (photo.original) {
            els.lbDownloadBtn.dataset.url = photo.original;
            els.lbDownloadBtn.title = photo.originalSize
                ? `Download original JPG (${photo.originalSize})`
                : "Download original JPG";
            els.lbDownloadBtn.classList.remove("is-hidden");
        } else {
            delete els.lbDownloadBtn.dataset.url;
            els.lbDownloadBtn.classList.add("is-hidden");
        }

        // Update active filmstrip thumb
        els.lbFilmstrip.querySelectorAll(".film-thumb").forEach((btn, i) => {
            const active = i === safeIdx;
            btn.classList.toggle("is-active", active);
            btn.setAttribute("aria-selected", active ? "true" : "false");
            if (active) {
                btn.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
            }
        });

        // Progressive 4K loading: instant blur-up thumb -> sharp 4K AVIF
        els.lbImgMain.classList.remove("is-loaded");
        els.lbShimmer.classList.remove("is-hidden");
        els.lbImgBlur.src = photo.thumb;
        els.lbImgBlur.classList.remove("is-hidden");

        const targetSrc = photo.src;
        const loader = new Image();
        loader.decoding = "async";
        loader.onload = () => {
            // Ensure user hasn't already switched to another slide
            if (!state.activeLocation || state.activeLocation.photos[state.activeIndex]?.src !== targetSrc) {
                return;
            }
            els.lbImgMain.src = targetSrc;
            els.lbImgMain.alt = `${photo.title} — ${loc.name}`;
            requestAnimationFrame(() => {
                els.lbImgMain.classList.add("is-loaded");
                els.lbShimmer.classList.add("is-hidden");
                els.lbImgBlur.classList.add("is-hidden");
            });
            state.preloaded.add(targetSrc);
        };
        loader.src = targetSrc;

        // Preload adjacent 4K slides in the background
        if (total > 1) {
            preloadSrc(loc.photos[(safeIdx + 1) % total].src);
            preloadSrc(loc.photos[(safeIdx - 1 + total) % total].src);
        }
    }

    function preloadSrc(src) {
        if (state.preloaded.has(src)) return;
        const img = new Image();
        img.decoding = "async";
        img.src = src;
        state.preloaded.add(src);
    }

    function stepSlide(delta) {
        if (!state.activeLocation || state.activeLocation.photos.length <= 1) return;
        resetZoom();
        renderSlide(state.activeIndex + delta);
    }

    // 2× Interactive 4K Zoom
    function toggleZoom(event) {
        state.isZoomed = !state.isZoomed;
        els.lbFrame.classList.toggle("is-zoomed", state.isZoomed);
        els.lbZoomBtn.classList.toggle("is-active", state.isZoomed);
        els.lbZoomBtn.innerHTML = state.isZoomed
            ? '<i class="fas fa-search-minus"></i>'
            : '<i class="fas fa-search-plus"></i>';

        if (state.isZoomed && event) {
            updateZoomOrigin(event);
        } else {
            els.lbImgMain.style.transformOrigin = "center center";
        }
    }

    function resetZoom() {
        state.isZoomed = false;
        els.lbFrame.classList.remove("is-zoomed");
        els.lbZoomBtn.classList.remove("is-active");
        els.lbZoomBtn.innerHTML = '<i class="fas fa-search-plus"></i>';
        els.lbImgMain.style.transformOrigin = "center center";
    }

    function updateZoomOrigin(event) {
        if (!state.isZoomed) return;
        const rect = els.lbImgMain.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const xPct = Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100));
        const yPct = Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100));
        els.lbImgMain.style.transformOrigin = `${xPct.toFixed(1)}% ${yPct.toFixed(1)}%`;
    }

    function toggleFullscreen() {
        if (!document.fullscreenElement) {
            els.lightbox.requestFullscreen?.().catch(() => {});
        } else {
            document.exitFullscreen?.().catch(() => {});
        }
    }

    function bindLightboxEvents() {
        els.lbCloseBtn.addEventListener("click", closeLightbox);
        els.lbBackdrop.addEventListener("click", closeLightbox);
        els.lbPrev.addEventListener("click", () => stepSlide(-1));
        els.lbNext.addEventListener("click", () => stepSlide(1));
        els.lbZoomBtn.addEventListener("click", () => toggleZoom());
        els.lbFullscreenBtn.addEventListener("click", toggleFullscreen);

        // Smooth original JPG download from Cloudflare R2 (fetch+blob save, fallback to new tab)
        els.lbDownloadBtn.addEventListener("click", async () => {
            const url = els.lbDownloadBtn.dataset.url;
            if (!url) return;

            const loc = state.activeLocation;
            const photo = loc?.photos[state.activeIndex];
            const cleanName =
                ((photo?.title || "photo").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "photo") + ".jpg";

            try {
                els.lbDownloadBtn.classList.add("is-downloading");
                els.lbDownloadBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
                const resp = await fetch(url, { mode: "cors" });
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                const blob = await resp.blob();
                const blobUrl = URL.createObjectURL(blob);
                const tmp = document.createElement("a");
                tmp.href = blobUrl;
                tmp.download = cleanName;
                document.body.appendChild(tmp);
                tmp.click();
                tmp.remove();
                setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);
            } catch {
                window.open(url, "_blank", "noopener,noreferrer");
            } finally {
                els.lbDownloadBtn.classList.remove("is-downloading");
                els.lbDownloadBtn.innerHTML = '<i class="fas fa-download"></i>';
            }
        });

        // Click photo to zoom in/out at cursor position
        els.lbFrame.addEventListener("click", (e) => {
            if (e.target === els.lbImgMain || e.target === els.lbFrame) {
                toggleZoom(e);
            }
        });

        els.lbFrame.addEventListener("mousemove", updateZoomOrigin);

        // Keyboard controls
        document.addEventListener("keydown", (e) => {
            if (!state.activeLocation) return;
            if (e.key === "Escape") closeLightbox();
            else if (e.key === "ArrowRight") stepSlide(1);
            else if (e.key === "ArrowLeft") stepSlide(-1);
            else if (e.key === "z" || e.key === "Z") toggleZoom();
            else if (e.key === "f" || e.key === "F") toggleFullscreen();
        });

        // Mobile touch swipe inside carousel
        els.lbStage.addEventListener(
            "touchstart",
            (e) => {
                if (e.touches.length === 1) {
                    state.touchStartX = e.touches[0].clientX;
                    state.touchStartY = e.touches[0].clientY;
                }
            },
            { passive: true }
        );

        els.lbStage.addEventListener(
            "touchend",
            (e) => {
                if (state.isZoomed || !e.changedTouches.length) return;
                const dx = e.changedTouches[0].clientX - state.touchStartX;
                const dy = e.changedTouches[0].clientY - state.touchStartY;
                if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                    stepSlide(dx < 0 ? 1 : -1);
                }
            },
            { passive: true }
        );
    }

    // Boot
    init();
})();
