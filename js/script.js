/* ============================================================
   ShadowFinder Web – script.js
   ============================================================ */

const $ = id => document.getElementById(id);
const canvas    = $('image-canvas');
const ctx       = canvas.getContext('2d');
const container = $('image-container');
const overlay   = $('drop-overlay');

// localStorage, without throwing where the browser blocks storage (the app then just forgets).
const prefs = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

// ---- MENU CARDS ----

// Opens or closes a button's card, and says so to screen readers.
function setCard(name, open) {
    $(`${name}-card`).style.display = open ? 'block' : 'none';
    $(`btn-${name}`).setAttribute('aria-expanded', String(open));
}
const cardOpen = name => $(`${name}-card`).style.display !== 'none';
// A click elsewhere or Esc closes it.
function autoCloseCard(name) {
    document.addEventListener('click', e => { if (!$(`${name}-wrap`).contains(e.target)) setCard(name, false); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') setCard(name, false); });
}

// ---- TOAST ----

// A toast: the message as text (never markup) and a close button.
function toastItem(msg, cls) {
    const item = document.createElement('div');
    item.className = 'toast-item' + cls;
    const text = document.createElement('span');
    text.textContent = msg;
    const close = document.createElement('button');
    close.className = 'toast-close';
    close.textContent = '×';
    item.append(text, close);
    return item;
}

const toastCounts = new Map();
const TOAST_DURATION = 4500;
const TOAST_MAX_STACK = 3;

function showToast(msg, type = 'error') {
    const count = toastCounts.get(msg) || 0;
    if (count >= TOAST_MAX_STACK) return;
    toastCounts.set(msg, count + 1);
    const tc = $('toast-container');
    const item = toastItem(msg, type === 'success' ? ' toast-success' : '');
    item.querySelector('.toast-close').onclick = () => dismissToast(item, msg);
    tc.appendChild(item);
    requestAnimationFrame(() => item.classList.add('toast-visible'));
    setTimeout(() => dismissToast(item, msg), TOAST_DURATION);
}

function dismissToast(item, msg) {
    if (item.dataset.closing) return;   // closed by hand, and its time is up during the fade
    item.dataset.closing = '1';
    item.classList.add('toast-hiding');
    // a timer, not transitionend: a page in the background runs no transitions
    setTimeout(() => {
        item.remove();
        const n = toastCounts.get(msg) || 1;
        if (n <= 1) toastCounts.delete(msg); else toastCounts.set(msg, n - 1);
    }, 400);
}

// A single toast that lingers until dismissed (used for the angle warning). It is updated in
// place, and once dismissed stays away until its type changes or it is cleared (msg null).
let stickyToast = null, stickyDismissed = '';
function setStickyToast(msg, type) {
    if (!msg) {
        if (stickyToast) { stickyToast.remove(); stickyToast = null; }
        stickyDismissed = '';
        return;
    }
    if (type === stickyDismissed) return;
    stickyDismissed = '';
    const tc = $('toast-container');
    if (stickyToast) {
        stickyToast.firstChild.textContent = msg;
        stickyToast.classList.toggle('toast-warn', type === 'warn');
        stickyToast.dataset.type = type;
        return;
    }
    const item = toastItem(msg, type === 'warn' ? ' toast-warn' : '');
    item.dataset.type = type;
    item.querySelector('.toast-close').onclick = () => {
        item.remove();
        stickyDismissed = item.dataset.type;
        if (stickyToast === item) stickyToast = null;
    };
    tc.appendChild(item);
    requestAnimationFrame(() => item.classList.add('toast-visible'));
    stickyToast = item;
}

// ---- CONSTANTS ----

const POINT_LABELS = ['Base', 'Top', 'Shadow tip'];
const POINT_HINTS  = ['Click the base of the object', 'Click the top of the object', 'Click the tip of the shadow'];
const POINT_COLORS = ['#ffb300', '#00aaff', '#ff4d6d'];

// Two observations give a fix with a two-point ambiguity; a third resolves it. Beyond three,
// extra bands can only shrink the overlap and risk excluding the true spot, so it is capped.
const MAX_OBS = 3;

// ---- MAP ----

// MapLibre GL (bundled in vendor/, exposed by js/maplibre-global.js). Globe or flat
// (Web Mercator), switched in the map bar and remembered.
const PROJECTIONS = ['globe', 'mercator'];
let projection = PROJECTIONS.includes(prefs.get('sf-projection')) ? prefs.get('sf-projection') : 'globe';
// The latitude a fresh load centres on: the globe tipped a little toward the north, where most land is.
const START_LAT = 20;

// Without WebGL 2 there is no map, and nothing below would run: say so instead of a dead page.
function createMap(options) {
    try { return new maplibregl.Map(options); } catch (err) {
        let webgl = false;
        try { webgl = !!document.createElement('canvas').getContext('webgl2'); } catch {}
        const note = document.createElement('div');
        note.id = 'start-error';
        note.setAttribute('role', 'alert');
        note.textContent = webgl
            ? 'ShadowFinder Web could not start its map. Update your browser, then reload the page.'
            : 'ShadowFinder Web needs WebGL 2 to draw its map, and this browser does not provide it. Switch on hardware acceleration (in a virtual machine: 3D acceleration) or use another browser, then reload the page.';
        document.body.appendChild(note);
        throw err;
    }
}
const map = createMap({
    container: 'map-container',
    style: {
        version: 8,
        projection: { type: projection },
        sources: {},
        layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#111' } }],
    },
    center: [0, START_LAT],
    zoom: 1.4,
    attributionControl: { compact: true },
});
// Resolves once the style is ready for sources and layers to be added.
const mapReady = new Promise(resolve => map.once('load', resolve));
// A narrow camera lens. MapLibre's default (≈37°) is a close-up perspective that shows only
// about 80° around the centre of the globe, so a sun-ring (radius 90° minus the sun's altitude)
// ends up squeezed against the edge. At 10° the view is nearly orthographic: almost the whole
// hemisphere is visible and the ring keeps its shape.
const CAMERA_FOV = 10;
map.setVerticalFieldOfView(CAMERA_FOV);

// Compass only (zoom is scroll / pinch). With visualizePitch, clicking it resets both
// bearing and tilt, and the needle shows the tilt.
map.addControl(new maplibregl.NavigationControl({ showZoom: false, showCompass: true, visualizePitch: true }), 'top-right');

// The zoom at which the whole globe fits the map panel, with ~40 px to spare top and bottom, when
// the view is centred on latitude `lat`. The globe's radius is 512·2^z / (2π·cos lat) px: MapLibre
// keeps the scale at the centre as on a Mercator map, so the same zoom shows a bigger globe the
// further the centre is from the equator. Seen from the camera (cam px in front of it) its edge
// appears at cam·tan(asin(R / (cam + R))).
function globeFitZoom(lat = map.getCenter().lat) {
    const H = map.getContainer().clientHeight, W = map.getContainer().clientWidth;
    const target = Math.max(80, Math.min(H - 80, W - 80) / 2);
    const cam = 0.5 * H / Math.tan(CAMERA_FOV / 2 * Math.PI / 180);
    const t = target / cam, k = t / Math.sqrt(1 + t * t);
    const R = k * cam / (1 - k);
    const cosLat = Math.cos(Math.min(89, Math.abs(lat)) * Math.PI / 180);
    return Math.log2(2 * Math.PI * R * cosLat / 512);
}
const frameZoom = lat => projection === 'globe' ? globeFitZoom(lat) : 1.2;

async function setProjection(type) {
    projection = PROJECTIONS.includes(type) ? type : 'globe';
    if (projection !== 'globe') stopSpin();   // the spin is for the globe (its button hides in 2D)
    prefs.set('sf-projection', projection);
    syncProjectionToggle();
    $('map-container').classList.toggle('space', projection === 'globe');
    await mapReady;
    map.setProjection({ type: projection });
    // Switching to the globe shows it whole, upright, around the current longitude.
    if (projection === 'globe') {
        const lat = Math.max(-30, Math.min(30, map.getCenter().lat));
        map.easeTo({ center: [map.getCenter().lng, lat], zoom: globeFitZoom(lat), bearing: 0, pitch: 0 });
    }
}
$('map-container').classList.toggle('space', projection === 'globe');
mapReady.then(() => { if (projection === 'globe') map.jumpTo({ zoom: globeFitZoom() }); });

// A starfield tile for the space behind the globe: seeded, so it is the same on every load.
(() => {
    const S = 600, c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d');
    let seed = 20240414;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < 260; i++) {
        const x = rnd() * S, y = rnd() * S, big = rnd() < 0.06;
        const r = big ? 0.9 + rnd() * 0.6 : 0.35 + rnd() * 0.45;
        const a = (big ? 0.7 + rnd() * 0.3 : 0.25 + rnd() * 0.45) * 0.82;
        const tint = rnd();
        g.fillStyle = tint < 0.12 ? `rgba(255,220,170,${a})` : tint < 0.24 ? `rgba(180,200,255,${a})` : `rgba(255,255,255,${a})`;
        g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    $('map-container').style.setProperty('--stars', `url(${c.toDataURL()})`);
})();

// ---- SPIN ----
// The globe turns slowly eastward, as the Earth does: seen from space with north up, the surface
// drifts from left to right, so the view's centre moves west.
// - Idle: while the app is just open and the globe untouched. Only the globe itself stops it (a
//   press, scroll or key on the map, or any move of it), or the first calculated band. Typing in
//   the panel, the date picker, dropping a photo and the like leave it turning. Not with a
//   restored session, nor in 2D, nor with reduced motion.
// - "Let it spin" button (top left of the globe): whenever you like, from the view as you left it
//   (zoom, tilt, bearing and latitude stay). The button again, or any move of the map that is not
//   the spin itself (a drag, a zoom, the compass, a flight to a band or a pin), stops it.
// The Earth turns about its axis under the camera: the view's centre moves along its latitude.
// Zoomed in, the turn slows in step with the zoom, so the surface crosses the screen about as fast
// as on the whole globe instead of racing past.
const SPIN_DEG_PER_SEC = 3;   // on the whole globe: one turn in two minutes
const SPIN_STOP_EVENTS = ['pointerdown', 'keydown', 'wheel'];
let spinRaf = 0, spinBtn = null, idleSpin = false;

const isSpinning = () => !!spinRaf;
function syncSpinButton() {
    if (!spinBtn) return;
    const on = isSpinning();
    spinBtn.classList.toggle('active', on);
    spinBtn.setAttribute('aria-pressed', String(on));
    spinBtn.title = on ? 'Stop the globe' : 'Let it spin: the globe turns like the Earth';
}
// Idle-spin stop: a touch of the globe itself (its canvas, or a key while the map has focus). The
// map's own buttons are left to their click: a zoom or the compass moves the map, which stops it,
// and the spin button decides for itself.
function onIdleInput(e) { if (e.target.closest?.('.maplibregl-canvas-container')) stopSpin(); }

function runSpin() {
    let last = performance.now();
    const step = now => {
        const dt = Math.min(0.1, (now - last) / 1000);   // no jump after the tab was in the background
        last = now;
        const c = map.getCenter();
        const speed = SPIN_DEG_PER_SEC * Math.min(1, 2 ** (globeFitZoom(c.lat) - map.getZoom()));
        map.jumpTo({ center: [((c.lng - speed * dt + 540) % 360) - 180, c.lat] }, { spin: true });
        spinRaf = requestAnimationFrame(step);
    };
    spinRaf = requestAnimationFrame(step);
    syncSpinButton();
}
function stopSpin() {
    cancelAnimationFrame(spinRaf);
    spinRaf = 0;
    idleSpin = false;
    SPIN_STOP_EVENTS.forEach(t => document.removeEventListener(t, onIdleInput, true));
    syncSpinButton();
}

async function startIdleSpin() {
    const still = () => projection === 'globe' && !hasWork() && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!still()) return;
    await mapReady;
    if (!still() || isSpinning()) return;
    SPIN_STOP_EVENTS.forEach(t => document.addEventListener(t, onIdleInput, { capture: true, passive: true }));
    runSpin();
    idleSpin = true;
}

// The button: the spin starts from the view as it is
function startSpin() {
    if (projection !== 'globe') return;
    stopSpin();
    runSpin();
}

// Any move that is not the spin itself stops it
map.on('movestart', e => { if (!e.spin && spinRaf) stopSpin(); });

// Top left of the map, two buttons of their own with a small gap (camera actions, as the compass
// is on the right): Centre on the ring above Let it spin. Centre on the ring stays visible, greyed
// out until there is a UTC band, like the other controls that cannot act yet; its state and click
// are set further down (syncMapBarButtons, #btn-center). Let it spin hides in 2D.
function mapButton(id, cls, label, svg) {
    let btn;
    map.addControl({
        onAdd() {
            const wrap = document.createElement('div');
            wrap.className = `maplibregl-ctrl maplibregl-ctrl-group ${cls}-ctrl`;
            btn = document.createElement('button');
            btn.type = 'button';
            if (id) btn.id = id;
            btn.className = `sf-map-btn ${cls}`;
            btn.setAttribute('aria-label', label);
            btn.innerHTML = svg;
            wrap.appendChild(btn);
            return wrap;
        },
        onRemove() {},
    }, 'top-left');
    return btn;
}
mapButton('btn-center', 'sf-centre-btn', 'Centre on the ring',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><path d="M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4"/></svg>'
).disabled = true;
// a globe, and under it an arrow running left to right, the way its surface turns
spinBtn = mapButton('', 'sf-spin-btn', 'Let it spin',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    '<circle cx="12" cy="10.5" r="6"/><ellipse cx="12" cy="10.5" rx="2.6" ry="6"/><path d="M6 10.5h12"/>' +
    '<path d="M4 17.5c4.5 3.2 11.5 3.2 16 0"/><polyline points="16.5 17.8 20 17.5 18.5 20.7"/></svg>');
spinBtn.addEventListener('click', () => (isSpinning() ? stopSpin() : startSpin()));
syncSpinButton();

function syncProjectionToggle() {
    document.querySelectorAll('#projection-toggle .toggle-btn').forEach(b =>
        b.classList.toggle('active-toggle', b.dataset.projection === projection));
}
document.querySelectorAll('#projection-toggle .toggle-btn').forEach(b =>
    b.addEventListener('click', () => setProjection(b.dataset.projection)));
syncProjectionToggle();


const TILE_SETS = [
    {
        id: 'dark',
        label: 'Esri Dark Gray Canvas',
        layers: [
            { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', attribution: 'Tiles © Esri', maxzoom: 16 },
            { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', maxzoom: 16 }
        ]
    },
    {
        id: 'osm',
        label: 'OpenStreetMap',
        layers: [{ url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '© OpenStreetMap contributors', maxzoom: 19 }]
    },
    {
        id: 'esri-sat',
        label: 'Esri World Imagery',
        layers: [
            { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', attribution: 'Tiles © Esri', maxzoom: 19 },
            { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', opacity: 0.7, maxzoom: 19 }
        ]
    }
];

let activeBaseIds = [];
async function setTileSet(id) {
    const set = TILE_SETS.find(s => s.id === id) || TILE_SETS[0];
    prefs.set('sf-tileset', set.id);
    $('basemap-name').textContent = set.label;
    document.querySelectorAll('#basemap-menu .layer-item').forEach(i =>
        i.classList.toggle('active', i.dataset.id === set.id));

    await mapReady;
    applyPalette(set.id);   // the bands' colours follow the base map
    activeBaseIds.forEach(lid => { map.removeLayer(lid); map.removeSource(lid); });
    activeBaseIds = [];
    // Basemap layers go under the daylight, band and overlap layers when they exist.
    const beforeId = map.getStyle().layers.map(l => l.id).find(id => id !== 'background' && !id.startsWith('base-'));
    set.layers.forEach((l, i) => {
        const lid = `base-${set.id}-${i}`;
        map.addSource(lid, { type: 'raster', tiles: [l.url], tileSize: 256, maxzoom: l.maxzoom, attribution: l.attribution || '' });
        map.addLayer({ id: lid, type: 'raster', source: lid, paint: { 'raster-opacity': l.opacity ?? 1 } }, beforeId);
        activeBaseIds.push(lid);
    });
}

// Base map dropdown: the map panel's title is the selector (as in TracePoint).
(() => {
    const btn  = $('btn-basemap');
    const menu = $('basemap-menu');
    const open = show => {
        menu.style.display = show ? 'block' : 'none';
        btn.setAttribute('aria-expanded', String(show));
    };
    TILE_SETS.forEach(set => {
        const item = document.createElement('div');
        item.className = 'layer-item';
        item.textContent = set.label;
        item.dataset.id = set.id;
        item.onclick = () => { setTileSet(set.id); open(false); };
        menu.appendChild(item);
    });
    btn.addEventListener('click', e => { e.stopPropagation(); open(menu.style.display === 'none'); });
    document.addEventListener('click', e => { if (!$('basemap-wrap').contains(e.target)) open(false); });
    map.on('mousedown', () => open(false));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') open(false); });
})();
setTileSet(prefs.get('sf-tileset') || 'dark');

// ---- OBSERVATIONS (one per tab) ----
//
// Every tab is one observation: a photo with three marked points, or just a typed height and
// shadow length, plus the capture time. A tab's band is recalculated whenever its input is
// complete; `observations` is the list of bands currently on the map.

const ADJUST_DEFAULT = { contrast: 100, brightness: 100, saturation: 100, invert: false };

let tabSeq = 0;
// Names a tab's photo in the autosave: a new photo gets a new one, so it is stored afresh.
const newUid = () => crypto.randomUUID ? crypto.randomUUID() : 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2);
function newTab() {
    return {
        id: ++tabSeq,
        uid: newUid(),
        img: null,          // HTMLImageElement of the photo, if any
        loading: false,     // a photo is being read into this tab
        imageFile: null,    // the photo as a file (session export with photos, autosave)
        pendingImage: '',   // restored session: the file name of the photo it waits for
        photoSaveFailed: false,   // the autosave had no room for the photo
        opacity: null,      // band opacity set in the Layers dropdown (null = default)
        gpsMarker: null,    // the photo's EXIF GPS position on the map, when shown
        bandImgFor: null,   // the result its map layer was painted for
        fileName: '',
        exif: null,
        exifDt: null,       // the capture time as EXIF gave it ({ dt, mode }), to tell an edited time
        points: [],         // up to 3: [{x,y}] in image pixels
        h: '', l: '',       // typed height / shadow length (used when there are no 3 points)
        dt: { y: '', mo: '', d: '', h: '', mi: '', s: '' },
        mode: 'utc',        // 'utc' | 'local'
        result: null,       // { id, label, baseEpochMs, mode, h, s, grid } once calculated
        noMatch: false,
        busy: false,
        failed: false,      // the last calculation broke off (e.g. the time zones did not load)
        framed: false,      // the map has already been turned to this tab's band once
        view: null,         // saved photo zoom/pan
        adjust: { ...ADJUST_DEFAULT },   // display-only contrast / brightness / saturation / invert
        timer: 0, token: 0,
    };
}

let tabs = [newTab()];
let active = tabs[0];
let observations = [];
// Bands on the map: 'all' (their overlap is the location) or 'one' (only the selected shadow's)
let showMode = 'all';

function syncObservations() {
    observations = tabs.filter(t => t.result).map(t => t.result);
}

function tabIndex(t) { return tabs.indexOf(t) + 1; }

// The tab elements stay and are only updated: a calculation starts and ends with a call to this,
// and an element replaced between press and release would lose the click.
const tabEls = new Map();   // tab id -> element
let tabAddBtn = null;

function makeTabEl(t) {
    const el = document.createElement('div');
    el.setAttribute('role', 'tab');
    el.innerHTML = '<span class="obs-dot"></span><span class="obs-name"></span>' +
        '<button class="obs-tab-close" title="Remove this shadow">×</button>';
    el.addEventListener('click', () => switchTab(t));
    el.querySelector('.obs-tab-close').addEventListener('click', e => { e.stopPropagation(); removeTab(t); });
    return el;
}

function renderTabs() {
    const wrap = $('obs-tabs');
    tabEls.forEach((el, id) => {
        if (!tabs.some(t => t.id === id)) { el.remove(); tabEls.delete(id); }
    });
    tabs.forEach((t, i) => {
        if (!tabEls.has(t.id)) tabEls.set(t.id, makeTabEl(t));
        const el = tabEls.get(t.id);
        el.className = 'obs-tab' + (t === active ? ' active' : '');
        el.setAttribute('aria-selected', String(t === active));
        el.title = t.result ? `${t.result.label}${t.fileName ? ' · ' + t.fileName : ''}`
                 : t.noMatch ? 'No place matches these inputs'
                 : 'Not complete yet';
        const state = t.busy ? 'busy' : t.result ? 'band' : t.noMatch ? 'nomatch' : '';
        el.querySelector('.obs-dot').className = `obs-dot ${state}`;
        el.querySelector('.obs-name').textContent = `Shadow ${i + 1}`;
        el.querySelector('.obs-tab-close').setAttribute('aria-label', `Remove shadow ${i + 1}`);
        if (wrap.children[i] !== el) wrap.insertBefore(el, wrap.children[i] || null);
        syncGpsLabel(t);
    });
    let add = tabAddBtn;
    if (!add) {
        add = tabAddBtn = document.createElement('button');
        add.className = 'obs-tab-add';
        add.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
        add.setAttribute('aria-label', 'New shadow');
        add.addEventListener('click', addTab);
        wrap.appendChild(add);
    }
    add.title = tabs.length >= MAX_OBS
        ? 'Three shadows is the most that helps'
        : 'New shadow: the same place at another time';
    add.disabled = tabs.length >= MAX_OBS;
    scheduleAutosave();
}

function addTab() {
    if (tabs.length >= MAX_OBS) return;
    const t = newTab();
    tabs.push(t);
    switchTab(t);
}

// Stops a tab's pending or running calculation (a running one sees the new token and drops its result).
function cancelCalc(t) {
    clearTimeout(t.timer);
    t.token++;
    t.busy = false;
}

function removeTab(t) {
    saveView();   // closing another tab leaves this photo's zoom alone
    cancelCalc(t);
    removeExifGps(t);   // its GPS pin goes with it
    if (tabs.length === 1) { resetWorkspace(); return; }   // closing the last shadow is the clear-all
    const i = tabs.indexOf(t);
    tabs.splice(i, 1);
    if (active === t) active = tabs[Math.max(0, i - 1)];
    syncObservations();
    renderBands();
    loadTabIntoUI();
}

function switchTab(t) {
    if (t === active) return;
    saveView();
    active = t;
    loadTabIntoUI();
    renderBands();   // the daylight and the centre button follow the selected shadow
}

// Shows the active tab on the left: photo, points, typed values, time and zone.
function loadTabIntoUI() {
    const t = active;
    img = t.img;
    points = t.points;
    dragIdx = -1; pendingPan = null; isPanning = false;   // a drag belongs to the tab it began in
    stickyDismissed = '';
    updateDropOverlay();
    if (img) {
        canvas.style.display = 'block';
        overlay.style.display = 'none';
        if (t.view && !t.view.fitted) { fitCanvasToContainer(); ({ scale, offsetX, offsetY } = t.view); viewFitted = false; }
        else fitImage();
    } else {
        canvas.style.display = 'none';   // the next photo redraws it
        overlay.style.display = '';
    }
    canvas.style.cursor = idleCursor();
    showOriginal = false;
    setCard('adjust', false);
    syncPhotoTools();
    drawCanvas();
    SEGS.forEach(s => { segEl[s].value = t.dt[s]; });
    syncDtValidity();
    syncModeToggle();
    $('exif-card').style.display = 'none';
    closeCalendar();
    syncExifChip();
    updateMeasureUI();
    updateGuide();
    renderTabs();
}

function saveView() {
    if (active && active.img) active.view = { scale, offsetX, offsetY, fitted: viewFitted };
}

// ---- PHOTO ----

let img = null;
let points = [];
let scale = 1, offsetX = 0, offsetY = 0;
let viewFitted = true;   // the photo is as fitImage() placed it (not zoomed or panned since)
let isPanning = false, panStartX = 0, panStartY = 0, panOffsetX = 0, panOffsetY = 0;
let spaceHeld = false;

// Loads a photo into a tab (the active one by default). A new photo is a new observation in
// that tab, so its points and band are dropped; its EXIF capture time is used when there is one.
// A photo for a restored session (from a file, the autosave, or dropped where the tab asks for
// it) keeps the tab's points, time and settings instead.
// stored: the photo comes from the session or autosave with its tab, so it keeps its autosave name.
// onReady(tab) runs once both the image and its EXIF are read.
function loadImage(file, tab = active, onReady = null, { restore = !!tab.pendingImage, stored = false } = {}) {
    const url = URL.createObjectURL(file);
    const image = new Image();
    tab.loading = true;
    const imageLoaded = new Promise((resolve, reject) => {
        image.onload = () => {
            URL.revokeObjectURL(url);   // decoded: the image draws without it
            tab.loading = false;
            if (!tabs.includes(tab)) { reject(); return; }   // closed meanwhile
            if (!stored) { tab.uid = newUid(); tab.photoSaveFailed = false; }
            if (!stored && tab.pendingImage && file.name.toLowerCase() !== tab.pendingImage.toLowerCase()) {
                showToast(tab.points.length
                    ? `This photo is "${file.name}", but the points were set on "${tab.pendingImage}". Check that they fit, or reset them.`
                    : `This photo is "${file.name}", but the saved shadow belongs to "${tab.pendingImage}". Check its time.`);
            }
            tab.img = image;
            tab.imageFile = file;
            tab.fileName = file.name || '';
            tab.pendingImage = '';
            if (!restore) {
                cancelCalc(tab);
                removeExifGps(tab);   // a new photo: the old photo's GPS pin goes
                tab.exif = null; tab.exifDt = null;
                tab.points.length = 0;
                tab.view = null;
                tab.adjust = { ...ADJUST_DEFAULT };
                tab.result = null; tab.noMatch = false; tab.framed = false;
                syncObservations();
                renderBands();
            }
            if (tab === active) loadTabIntoUI(); else renderTabs();
            resolve();
        };
        image.onerror = () => { URL.revokeObjectURL(url); tab.loading = false; showToast('Could not load image.'); reject(); };
    });
    image.src = url;

    // reviveValues off: the dates stay the text written in the file. Revived, exifr builds them
    // in this browser's time zone, which moves a time inside a daylight-saving gap by an hour.
    const exifRead = exifr.parse(file, { tiff: true, exif: true, gps: true, reviveValues: false }).catch(() => null);

    // The EXIF becomes the tab's only with the photo: one that cannot be decoded (HEIC, say)
    // leaves the tab as it was.
    Promise.all([imageLoaded, exifRead]).then(([, exif]) => {
        if (!tabs.includes(tab) || tab.img !== image) return;
        if (!stored) removeExifGps(tab);   // put there by the photo before
        tab.exif = exif || null;
        if (restore) {
            tab.exifDt = readExifTime(tab.exif);   // the chip again, without touching the kept time
            if (tab === active) { syncExifChip(); updateGuide(); }
            if (onReady) onReady(tab);
            scheduleAutosave();
            return;
        }
        applyExifDateTime(tab, { quiet: !!onReady });
        onInputChanged(tab);   // without an EXIF time too: typed values may already be complete
        if (tab === active) {
            syncExifChip(); updateGuide();
            // Flow: the time comes first; without an EXIF time, the field is where to go next.
            // (not away from a field that is being typed in meanwhile)
            if (dtEpoch(tab) == null && !isTyping(document.activeElement)) focusFirstEmptySeg();
        }
        if (onReady) onReady(tab);
    }).catch(() => {});
}

// Everything on the photo side is in CSS pixels (viewW × viewH); the canvas behind it has one
// pixel per screen pixel, so the photo stays sharp on high-DPI screens and with browser zoom.
let viewW = 0, viewH = 0, dpr = 1;
function fitCanvasToContainer() {
    viewW = container.clientWidth;
    viewH = container.clientHeight;
    dpr = window.devicePixelRatio || 1;
    const w = Math.round(viewW * dpr), h = Math.round(viewH * dpr);
    if (canvas.width !== w)  canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    canvas.style.width  = `${viewW}px`;
    canvas.style.height = `${viewH}px`;
}
// Moved to a screen with another pixel density: the panel keeps its size, so nothing else tells.
(function watchDpr() {
    matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`).addEventListener('change', () => {
        if (img && container.clientWidth) { fitCanvasToContainer(); drawCanvas(); }
        watchDpr();
    }, { once: true });
})();

function fitImage() {
    fitCanvasToContainer();
    viewFitted = true;
    const cw = viewW, ch = viewH;
    const iw = img.naturalWidth, ih = img.naturalHeight;
    scale = Math.min(cw / iw, ch / ih, 1);
    offsetX = (cw - iw * scale) / 2;
    offsetY = (ch - ih * scale) / 2;
}

function imageToCanvas(ix, iy) { return { x: offsetX + ix * scale, y: offsetY + iy * scale }; }
function canvasToImage(cx, cy) { return { x: (cx - offsetX) / scale, y: (cy - offsetY) / scale }; }

function drawCanvas() {
    if (!img) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, viewW, viewH);
    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);
    const f = photoFilter();
    if (f) ctx.filter = f;
    ctx.drawImage(img, 0, 0);
    ctx.restore();
    drawPoints();
    if (points.length >= 2) drawLine(points[0], points[1], POINT_COLORS[0]);
    if (points.length === 3) drawLine(points[0], points[2], POINT_COLORS[2]);
}

// ---- PHOTO TOOLS: fit, display adjustments, show original (as in TracePoint) ----

let showOriginal = false;
const isAdjusted = a => a.contrast !== 100 || a.brightness !== 100 || a.saturation !== 100 || a.invert;

function photoFilter() {
    const a = active.adjust;
    if (showOriginal || !isAdjusted(a)) return '';
    return `contrast(${a.contrast}%) brightness(${a.brightness}%) saturate(${a.saturation}%)${a.invert ? ' invert(1)' : ''}`;
}

function syncPhotoTools() {
    const a = active.adjust;
    scheduleAutosave();
    $('photo-tools').hidden = !active.img;
    ['contrast', 'brightness', 'saturation'].forEach(k => {
        $(`adjust-${k}`).value = a[k];
        $(`adjust-${k}-val`).textContent = a[k] + '%';
    });
    $('adjust-invert').checked = a.invert;
    $('adjust-invert-val').textContent = a.invert ? 'On' : 'Off';
    const adjusted = isAdjusted(a);
    if (!adjusted) showOriginal = false;
    $('btn-original').disabled = !adjusted;
    $('btn-original').classList.toggle('active-mode', showOriginal);
    $('btn-original').setAttribute('aria-pressed', String(showOriginal));
    $('btn-adjust').classList.toggle('active-mode', adjusted);
}

$('btn-fit').addEventListener('click', () => { if (!img) return; fitImage(); drawCanvas(); });

['contrast', 'brightness', 'saturation'].forEach(k => $(`adjust-${k}`).addEventListener('input', e => {
    active.adjust[k] = +e.target.value;
    showOriginal = false;
    syncPhotoTools(); drawCanvas();
}));
$('adjust-invert').addEventListener('change', e => {
    active.adjust.invert = e.target.checked;
    showOriginal = false;
    syncPhotoTools(); drawCanvas();
});
$('btn-adjust-reset').addEventListener('click', () => {
    active.adjust = { ...ADJUST_DEFAULT };
    syncPhotoTools(); drawCanvas();
});
$('btn-original').addEventListener('click', () => {
    showOriginal = !showOriginal;
    syncPhotoTools(); drawCanvas();
});
$('btn-adjust').addEventListener('click', e => {
    e.stopPropagation();
    setCard('adjust', !cardOpen('adjust'));
});
autoCloseCard('adjust');

function drawPoints() {
    points.forEach((p, i) => {
        const { x: cx, y: cy } = imageToCanvas(p.x, p.y);
        const color = POINT_COLORS[i];
        ctx.beginPath();
        ctx.arc(cx, cy, 6, 0, Math.PI * 2);
        ctx.fillStyle = color + '44';
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, 2, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.font = 'bold 11px system-ui';
        ctx.fillStyle = color;
        ctx.fillText(POINT_LABELS[i], cx + 9, cy + 4);
    });
}

function drawLine(a, b, color) {
    const A = imageToCanvas(a.x, a.y), B = imageToCanvas(b.x, b.y);
    ctx.beginPath();
    ctx.setLineDash([4, 3]);
    ctx.moveTo(A.x, A.y);
    ctx.lineTo(B.x, B.y);
    ctx.strokeStyle = color + 'aa';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.setLineDash([]);
}

// Points: click to place the next one, drag any placed one (while placing and afterwards); the
// band follows as soon as the drag pauses.
const HIT_RADIUS = 11;
let dragIdx = -1, suppressClick = false;

function canvasXY(e) { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
function pointAt(cx, cy) {
    for (let i = points.length - 1; i >= 0; i--) {
        const p = imageToCanvas(points[i].x, points[i].y);
        if (Math.hypot(p.x - cx, p.y - cy) <= HIT_RADIUS) return i;
    }
    return -1;
}
function clampToImage(p) {
    return { x: Math.min(img.naturalWidth, Math.max(0, p.x)), y: Math.min(img.naturalHeight, Math.max(0, p.y)) };
}
function idleCursor(cx, cy) {
    if (!img) return 'default';
    if (cx != null && pointAt(cx, cy) >= 0) return 'grab';
    return points.length < 3 ? 'crosshair' : 'default';
}

// Left button: on a point it drags the point; elsewhere a press that moves more than a few
// pixels pans the photo, and one that doesn't is a click that places the next point.
let pendingPan = null;
// A button let go outside the window never reports back: the next move ends what it was dragging
window.addEventListener('mousemove', e => {
    if (e.buttons !== 0 || (dragIdx < 0 && !pendingPan && !isPanning)) return;
    dragIdx = -1; pendingPan = null; isPanning = false;
    canvas.style.cursor = idleCursor();
}, true);
canvas.addEventListener('mousedown', e => {
    if (e.button !== 0 || spaceHeld || !img) return;
    const { x, y } = canvasXY(e);
    const i = pointAt(x, y);
    if (i < 0) { pendingPan = { x: e.clientX, y: e.clientY, ox: offsetX, oy: offsetY }; return; }
    e.preventDefault();
    dragIdx = i;
    canvas.style.cursor = 'grabbing';
});
window.addEventListener('mousemove', e => {
    if (!pendingPan || isPanning) return;
    if (Math.hypot(e.clientX - pendingPan.x, e.clientY - pendingPan.y) <= 4) return;
    isPanning = true;
    panStartX = pendingPan.x; panStartY = pendingPan.y;
    panOffsetX = pendingPan.ox; panOffsetY = pendingPan.oy;
    canvas.style.cursor = 'grabbing';
});
window.addEventListener('mouseup', () => { pendingPan = null; });
canvas.addEventListener('mousemove', e => {
    if (dragIdx >= 0 || isPanning) return;
    const { x, y } = canvasXY(e);
    canvas.style.cursor = idleCursor(x, y);
});
window.addEventListener('mousemove', e => {
    if (dragIdx < 0 || !points[dragIdx]) return;
    const { x, y } = canvasXY(e);
    points[dragIdx] = clampToImage(canvasToImage(x, y));
    drawCanvas();
    onInputChanged(active, { delay: 150, quiet: true });
});
window.addEventListener('mouseup', e => {
    if (dragIdx < 0) return;
    dragIdx = -1;
    // the click that ends a drag places no point; released off the photo, no click follows
    suppressClick = e.target === canvas;
    const { x, y } = canvasXY(e);
    canvas.style.cursor = idleCursor(x, y);
});

canvas.addEventListener('click', e => {
    if (suppressClick) { suppressClick = false; return; }
    if (!img || isPanning || spaceHeld || points.length >= 3) return;
    const { x, y } = canvasXY(e);
    const { x: ix, y: iy } = canvasToImage(x, y);
    if (ix < 0 || iy < 0 || ix > img.naturalWidth || iy > img.naturalHeight) return;
    points.push({ x: ix, y: iy });
    canvas.style.cursor = idleCursor(x, y);
    drawCanvas();
    onInputChanged(active);
    // Flow: three points done → straight on to the capture time if it is still missing.
    if (points.length === 3 && dtEpoch(active) == null) focusFirstEmptySeg();
});

// Pan / zoom
container.addEventListener('wheel', e => {
    if (!img) return;
    e.preventDefault();
    if (!e.deltaY) return;   // sideways scroll
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    // a very large photo fits at less than 10%: zooming out must not jump up to that
    const minScale = Math.min(0.1, viewW / img.naturalWidth, viewH / img.naturalHeight);
    const newScale = Math.max(minScale, Math.min(20, scale * (e.deltaY < 0 ? 1.1 : 0.9)));
    offsetX = mx - (mx - offsetX) * (newScale / scale);
    offsetY = my - (my - offsetY) * (newScale / scale);
    scale = newScale;
    viewFitted = false;
    drawCanvas();
}, { passive: false });

canvas.addEventListener('mousedown', e => {
    if (e.button === 1 || (e.button === 0 && spaceHeld)) {
        e.preventDefault();
        isPanning = true;
        panStartX = e.clientX; panStartY = e.clientY;
        panOffsetX = offsetX;  panOffsetY = offsetY;
        canvas.style.cursor = 'grab';
    }
});
window.addEventListener('mousemove', e => {
    if (!isPanning) return;
    offsetX = panOffsetX + (e.clientX - panStartX);
    viewFitted = false;
    offsetY = panOffsetY + (e.clientY - panStartY);
    drawCanvas();
});
window.addEventListener('mouseup', () => {
    if (!isPanning) return;
    // let the click that ends a pan pass without placing a point
    setTimeout(() => { isPanning = false; }, 0);
    canvas.style.cursor = idleCursor();
});

// Text fields only: a slider or switch that still has the focus is not typing.
const isTyping = el => el && ((el.tagName === 'INPUT' && !['range', 'checkbox'].includes(el.type)) ||
                              el.tagName === 'TEXTAREA' || el.isContentEditable);
// Space pans the photo, but still presses a switch, or a button reached with the keyboard (one
// merely clicked before keeps the focus too, and must not be pressed again by Space + drag).
// Not :focus-visible: Chrome matches it on a clicked button too, as soon as a key is pressed.
let tabbed = false;   // the focus was last moved with Tab, not with the pointer
window.addEventListener('keydown', e => { if (e.key === 'Tab') tabbed = true; }, true);
window.addEventListener('pointerdown', () => { tabbed = false; }, true);
const spacePresses = el => !!el?.matches?.(tabbed ? 'input[type="checkbox"], button, a' : 'input[type="checkbox"]');
window.addEventListener('keydown', e => {
    if (e.code === 'Space' && !isTyping(e.target) && !spacePresses(e.target)) { spaceHeld = true; e.preventDefault(); }
});
window.addEventListener('keyup', e => { if (e.code === 'Space') spaceHeld = false; });
// Space released in another window never reaches this one
window.addEventListener('blur', () => { spaceHeld = false; });

// A new size of the photo panel (the window, or the divider) refits a photo that was fitted; a
// zoomed or panned one keeps its zoom, with the same spot of the photo in the middle.
new ResizeObserver(() => {
    if (!img || !container.clientWidth) return;   // no photo, or the photo side is folded away
    if (viewFitted) fitImage();
    else {
        const c = canvasToImage(viewW / 2, viewH / 2);
        fitCanvasToContainer();
        offsetX = viewW / 2 - c.x * scale;
        offsetY = viewH / 2 - c.y * scale;
    }
    drawCanvas();
}).observe(container);

// Drop: see loadFiles for the tab each photo goes into.
container.addEventListener('dragover', e => { e.preventDefault(); container.classList.add('drag-active'); });
container.addEventListener('dragleave', () => container.classList.remove('drag-active'));
container.addEventListener('drop', e => {
    e.preventDefault();
    container.classList.remove('drag-active');
    const files = [...e.dataTransfer.files].filter(f => f.type.startsWith('image/'));
    if (!files.length) { showToast('Please drop an image file.'); return; }
    loadFiles(files);
});

// A file dropped anywhere else would make the browser open it and leave the app.
['dragover', 'drop'].forEach(type => window.addEventListener(type, e => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
}));

// A tab with nothing in it (the current one first), else a new one; null when all are in use.
function blankTab() {
    const blank = t => !t.loading && !tabHasWork(t);
    const found = blank(active) ? active : tabs.find(blank);
    if (found) return found;
    if (tabs.length >= MAX_OBS) return null;
    const t = newTab();
    tabs.push(t);
    return t;
}

const TABS_FULL = 'All three shadows are in use. Close one (×) to add another photo.';

// A photo never replaces another one (as in TracePoint): its points and time belong to it. It goes
// into the current tab while that has no photo, else into a blank or new one. Of several photos
// the first is shown. One still loading counts as there, so a quick second paste keeps it.
function loadFiles(files) {
    let skipped = 0;
    files.forEach((f, i) => {
        const t = !active.img && !active.loading ? active : blankTab();
        if (!t) { skipped++; return; }
        if (i === 0) switchTab(t);
        loadImage(f, t);
    });
    if (skipped) showToast(skipped === files.length ? TABS_FULL
                                                    : 'Three shadows is the most that helps; extra photos were skipped.');
    renderTabs();
}

$('file-picker').addEventListener('change', e => {
    const files = [...e.target.files].filter(f => f.type.startsWith('image/'));
    if (files.length) loadFiles(files);
    e.target.value = '';
});

// Paste anywhere on the page: a photo goes into a shadow tab, coordinates or a map link become a
// pin on the map. In a text field text is left to the field; a photo is still taken, as the date
// field gets the focus after a photo without a time, and a second one may be pasted right away.
document.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
    const text = e.clipboardData?.getData('text') || '';
    if (files.length && !(text && isTyping(e.target))) { e.preventDefault(); loadFiles(files); return; }
    if (isTyping(e.target)) return;
    const ll = parseCoordinates(text);
    if (ll) { e.preventDefault(); pinLocation(ll); }
    else if (text.trim()) showToast('That is not an image or coordinates.');
});

// ---- MEASUREMENTS & ANGLE QUALITY ----

// A typed number, with "." or "," as the decimal sign, or null. Thousands separators are read
// where they can be nothing else: "1,234.5", "1.234,5", "1,000,000". A single one is a decimal
// sign, also in "1,000" (see ambiguousNum).
function parseNum(s) {
    let t = String(s).trim();
    const seps = t.match(/[.,]/g) || [];
    if (seps.length > 1) {
        const last = seps[seps.length - 1];
        if (/^\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(t) && (last === '.' || !seps.includes('.'))) t = t.replace(/,/g, '');
        else if (/^\d{1,3}(?:\.\d{3})+(?:,\d*)?$/.test(t) && (last === ',' || !seps.includes(','))) t = t.replace(/\./g, '').replace(',', '.');
        else return null;
    }
    t = t.replace(',', '.');
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(t)) return null;
    const v = parseFloat(t);
    return v > 0 && Number.isFinite(v) ? v : null;
}

// "1,000" or "1.000": one, or a thousand?
const ambiguousNum = s => /^[1-9]\d{0,2}[.,]\d{3}$/.test(String(s).trim());

// Separators that make no number ("1,2,3"); only typed values count, not while there are three points.
const unreadableValue = t => t.points.length === 3 ? '' : [t.h, t.l].find(v => /[.,].*[.,]/.test(v) && parseNum(v) == null) || '';

// The typed value whose reading changes the result, or ''. With both ambiguous the ratio is the
// same either way.
function doubtfulValue(t) {
    const h = ambiguousNum(t.h), l = ambiguousNum(t.l);
    return h === l ? '' : h ? t.h : t.l;
}

// Height and shadow length of a tab: from its three points, else from the typed values.
function getMeasurements(t) {
    if (t.points.length === 3) {
        const [b, top, tip] = t.points;
        const vObj  = { x: top.x - b.x, y: top.y - b.y };
        const vShad = { x: tip.x - b.x, y: tip.y - b.y };
        const h = Math.hypot(vObj.x, vObj.y);
        const s = Math.hypot(vShad.x, vShad.y);
        if (s < 1 || h < 1) return null;
        const cross = Math.abs(vObj.x * vShad.y - vObj.y * vShad.x);
        const dot   = vObj.x * vShad.x + vObj.y * vShad.y;
        return { h, s, angleDeg: Math.atan2(cross, dot) * 180 / Math.PI, fromPoints: true };
    }
    const h = parseNum(t.h), s = parseNum(t.l);
    return h && s ? { h, s, fromPoints: false } : null;
}

// Angle quality based on the displayed (rounded) degrees. Asymmetric: the acute side (< 90°,
// shadow receding toward the horizon) is heavily foreshortened and unreliable; the obtuse side
// (> 90°, shadow toward the camera / foreground) is far more forgiving.
function angleQuality(angleDeg) {
    const r = Math.round(angleDeg);
    if (r >= 88 && r <= 98) return 'good';
    if ((r >= 85 && r <= 87) || (r >= 99 && r <= 109)) return 'borderline';
    return 'bad';
}

const ANGLE_MSG = {
    bad: a => a < 90
        ? `${a}° — the shadow runs away toward the horizon, where it gets heavily foreshortened, so it likely measures too short and the result can't be guaranteed accurate. A shadow running sideways across the frame (about 90°) is most reliable.`
        : `${a}° — the shadow runs steeply toward the camera, so its length may be distorted and the result can't be guaranteed accurate. A shadow running sideways across the frame (about 90°) is most reliable.`,
    borderline: a => a < 90
        ? `${a}° — the shadow angles somewhat toward the distance, so expect some foreshortening. Usable for a rough location.`
        : `${a}° — the shadow angles somewhat toward the camera. Usually still usable, with a little error.`,
    good: a => `${a}° — the shadow runs nicely sideways across the frame. This measurement is reliable.`,
};

function applyAngleWarning(angleDeg) {
    const a = Math.round(angleDeg);
    const q = angleQuality(angleDeg);
    if (q === 'bad')             setStickyToast(ANGLE_MSG.bad(a), 'error');
    else if (q === 'borderline') setStickyToast(ANGLE_MSG.borderline(a), 'warn');
    else                         setStickyToast(null);
}

// H / L fields: they show the measured pixels once three points are set (read-only), and are
// typed values otherwise.
const MAX_NUM = 40;   // characters in H or L, the same for typing and for a session file
const inputH = $('input-h'), inputL = $('input-l');
function updateMeasureUI() {
    const t = active;
    const field = $('hl-field');
    const angEl = $('measure-angle');
    const m = getMeasurements(t);
    $('btn-reset').disabled = !(t.points.length || t.h !== '' || t.l !== '');
    field.classList.remove('q-good', 'q-warn', 'q-bad', 'measured');
    if (m && m.fromPoints) {
        inputH.value = Math.round(m.h) + ' px';
        inputL.value = Math.round(m.s) + ' px';
        inputH.readOnly = inputL.readOnly = true;
        const q = angleQuality(m.angleDeg);
        const zone = q === 'good' ? 'good' : q === 'borderline' ? 'warn' : 'bad';
        field.classList.add('measured', 'q-' + zone);
        angEl.hidden = false;
        angEl.textContent = '∠' + Math.round(m.angleDeg) + '°';
        angEl.className = 'measure-angle zone-' + zone;
        angEl.title = q === 'good'
            ? 'Shadow is perpendicular to the object — measurement is reliable.'
            : 'Click to see why this angle matters.';
        applyAngleWarning(m.angleDeg);
    } else {
        inputH.readOnly = inputL.readOnly = false;
        // also while one has the focus: the shadow may have changed (typing has set both already)
        if (inputH.value !== t.h) inputH.value = t.h;
        if (inputL.value !== t.l) inputL.value = t.l;
        angEl.hidden = true;
        setStickyToast(null);
        if (unreadableValue(t)) field.classList.add('q-bad');
        else if (m && doubtfulValue(t)) field.classList.add('q-warn');
    }
}

$('measure-angle').addEventListener('click', () => {
    const m = getMeasurements(active);
    if (!m || !m.fromPoints) return;
    if (angleQuality(m.angleDeg) === 'good') showToast(ANGLE_MSG.good(Math.round(m.angleDeg)), 'success');
    else { stickyDismissed = ''; applyAngleWarning(m.angleDeg); }
});

[[inputH, 'h'], [inputL, 'l']].forEach(([el, key]) => {
    el.addEventListener('input', () => {
        if (el.readOnly) return;
        el.value = el.value.replace(/[^\d.,]/g, '').slice(0, MAX_NUM);
        active[key] = el.value;
        onInputChanged(active);
    });
    // Flow: Enter moves on — height → length → capture time.
    el.addEventListener('keydown', e => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        if (el === inputH) inputL.focus();
        else if (dtEpoch(active) == null) focusFirstEmptySeg();
        else el.blur();
    });
});

// ---- CAPTURE DATE & TIME ----
//
// Six small fields that behave as one: digits run on into the next part, ↑/↓ change the part
// under the cursor, Backspace on an empty part steps back, and a pasted date fills them all.

const SEGS = ['y', 'mo', 'd', 'h', 'mi', 's'];
const SEG_LEN = { y: 4, mo: 2, d: 2, h: 2, mi: 2, s: 2 };
const segEl = Object.fromEntries([...document.querySelectorAll('.dt-seg')].map(el => [el.dataset.seg, el]));
const pad2 = v => String(v).padStart(2, '0');
const daysInMonth = (y, mo) => new Date(Date.UTC(y, mo, 0)).getUTCDate();

// Epoch ms of a tab's capture time (wall-clock digits as UTC), or null while incomplete/invalid.
// Seconds may be left empty (= 0).
function dtEpoch(t) {
    const v = {};
    for (const s of SEGS) {
        if (t.dt[s] === '') { if (s === 's') { v.s = 0; continue; } return null; }
        v[s] = +t.dt[s];
    }
    if (String(t.dt.y).length !== 4 || v.y < 1900 || v.y > 2100) return null;
    if (v.mo < 1 || v.mo > 12 || v.d < 1 || v.d > daysInMonth(v.y, v.mo)) return null;
    if (v.h > 23 || v.mi > 59 || v.s > 59) return null;
    return Date.UTC(v.y, v.mo - 1, v.d, v.h, v.mi, v.s);
}

function dtFilled(t) { return SEGS.every(s => s === 's' || t.dt[s] !== ''); }

function syncDtValidity() {
    $('dt-field').classList.toggle('invalid', dtFilled(active) && dtEpoch(active) == null);
    $('dt-field').classList.toggle('complete', dtEpoch(active) != null);
}

function setSeg(s, value) {
    active.dt[s] = value;
    segEl[s].value = value;
}

function focusSeg(s) { const el = segEl[s]; if (el) { el.focus(); el.select(); } }
function focusFirstEmptySeg() { focusSeg(SEGS.find(s => active.dt[s] === '') || 'y'); }
const nextSeg = s => SEGS[SEGS.indexOf(s) + 1];
const prevSeg = s => SEGS[SEGS.indexOf(s) - 1];

// A first digit that can't start a two-digit value (e.g. 4 for a month) completes the part.
const SEG_FIRST_MAX = { mo: 1, d: 3, h: 2, mi: 5, s: 5 };

function onDtChanged() {
    syncDtValidity();
    syncExifChip();
    onInputChanged(active);
}

SEGS.forEach(s => {
    const el = segEl[s];
    el.addEventListener('focus', () => el.select());
    el.addEventListener('input', () => {
        // Digits beyond this part's length run on into the next parts, so fast typing or an
        // inserted "20240621" fills year, month and day.
        let digits = el.value.replace(/\D/g, '');
        let seg = s, last = s;
        while (seg) {
            const len = SEG_LEN[seg];
            let v, take;
            if (seg !== 'y' && digits.length && +digits[0] > SEG_FIRST_MAX[seg]) { v = '0' + digits[0]; take = 1; }
            else { v = digits.slice(0, len); take = v.length; }
            digits = digits.slice(take);
            setSeg(seg, v);
            last = seg;
            if (!digits.length || v.length < len) break;
            seg = nextSeg(seg);
        }
        onDtChanged();
        if (active.dt[last].length === SEG_LEN[last]) {
            const n = nextSeg(last);
            if (n) focusSeg(n); else segEl[last].blur();
        } else if (last !== s) focusSeg(last);
    });
    el.addEventListener('blur', () => {
        if (s !== 'y' && el.value.length === 1) { setSeg(s, '0' + el.value); onDtChanged(); }
    });
    el.addEventListener('keydown', e => {
        const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
        const atEnd = el.selectionStart === el.value.length;
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            stepSeg(s, e.key === 'ArrowUp' ? 1 : -1);
        } else if (e.key === 'Backspace' && el.value === '') {
            e.preventDefault();
            const p = prevSeg(s); if (p) focusSeg(p);
        } else if (e.key === 'ArrowLeft' && atStart) {
            const p = prevSeg(s); if (p) { e.preventDefault(); focusSeg(p); }
        } else if (e.key === 'ArrowRight' && atEnd) {
            const n = nextSeg(s); if (n) { e.preventDefault(); focusSeg(n); }
        } else if (['-', ':', ' ', '/', '.', 'T', 't'].includes(e.key)) {
            // a typed separator finishes the part
            e.preventDefault();
            if (s !== 'y' && el.value.length === 1) { setSeg(s, '0' + el.value); onDtChanged(); }
            const n = nextSeg(s); if (n && el.value) focusSeg(n);
        } else if (e.key === 'Enter') {
            e.preventDefault();
            el.blur();
            if (dtEpoch(active) == null) focusFirstEmptySeg();
        }
    });
    el.addEventListener('paste', e => {
        const text = e.clipboardData?.getData('text') || '';
        if (applyDateText(text)) { e.preventDefault(); onDtChanged(); segEl.s.blur(); }
        // Digits and separators run on through the parts; anything else would be half-read.
        else if (/[^\d\s:/.-]/.test(text) || DATE_AND_MORE.test(text)) {
            e.preventDefault();
            showToast('That is not a time the app can read. Paste it like 2024-06-21 09:00, with Z or an offset such as +02:00 if you know it.');
        }
    });
});

// Fills the fields from a pasted date: ISO (2024-06-21T09:00:00), EXIF (2024:06:21 09:00:00)
// or with slashes / dots, also with AM / PM; a date alone fills only the date. A time that names its
// zone (Z, UTC, GMT, +02:00, +2) is converted to UTC. The whole text has to make sense, or a part
// left out ("PM", "EST") would shift the time by hours without a word. Returns whether it did;
// nothing is changed otherwise.
const DATE_AND_MORE = /^\s*\d{4}[-:/.]\d{1,2}[-:/.]\d{1,2}\s*\S/;
const DATE_TEXT = new RegExp('^(\\d{4})[-:/.](\\d{1,2})[-:/.](\\d{1,2})' +
    '(?:(?:,?\\s+|T)(\\d{1,2})[:.](\\d{2})(?:[:.](\\d{2})(?:[.,]\\d+)?)?' +    // time
    '(?:\\s*([AP])\\.?M\\.?)?' +
    '(?:\\s*(Z|(?:UTC|GMT)?\\s*([+\\-\\u2212])(\\d{1,2}):?(\\d{2})?|UTC|GMT))?)?$', 'i');   // zone
function applyDateText(text) {
    const m = String(text).trim().match(DATE_TEXT);
    if (!m) return false;
    const [, y, mo, d, hour, mi, s, half, zone, sign, offH, offM] = m;
    let h = hour;
    if (half) {
        if (+h < 1 || +h > 12) return false;
        h = String(+h % 12 + (half.toUpperCase() === 'P' ? 12 : 0));
    }
    let dt = { y, mo: pad2(mo), d: pad2(d) };
    if (h != null) Object.assign(dt, { h: pad2(h), mi, s: s ?? '00' });
    if (zone) {
        const ms = dtEpoch({ dt });
        if (ms == null || +(offH || 0) > 14 || +(offM || 0) > 59) return false;
        const offset = (sign && sign !== '+' ? -1 : 1) * (+(offH || 0) * 60 + +(offM || 0));
        dt = utcParts(ms - offset * 60000);
        if (active.mode !== 'utc') { active.mode = 'utc'; active.framed = false; syncModeToggle(); }
    }
    Object.keys(dt).forEach(k => setSeg(k, dt[k]));
    return true;
}

// The date and time fields for a UTC instant.
function utcParts(ms) {
    const u = new Date(ms);
    return { y: String(u.getUTCFullYear()), mo: pad2(u.getUTCMonth() + 1), d: pad2(u.getUTCDate()),
             h: pad2(u.getUTCHours()), mi: pad2(u.getUTCMinutes()), s: pad2(u.getUTCSeconds()) };
}

function stepSeg(s, dir) {
    const now = new Date();
    const t = active;
    const cur = t.dt[s] === '' ? null : +t.dt[s];
    const y = +t.dt.y || now.getFullYear(), mo = +t.dt.mo || now.getMonth() + 1;
    const range = { y: [1900, 2100], mo: [1, 12], d: [1, daysInMonth(y, mo)], h: [0, 23], mi: [0, 59], s: [0, 59] }[s];
    const start = { y: now.getFullYear(), mo: now.getMonth() + 1, d: now.getDate(), h: 12, mi: 0, s: 0 }[s];
    let v = cur == null ? start : cur + dir;
    if (s === 'y') v = Math.min(range[1], Math.max(range[0], v));
    else if (v > range[1]) v = range[0];
    else if (v < range[0]) v = range[1];
    setSeg(s, s === 'y' ? String(v) : pad2(v));
    segEl[s].select();
    onDtChanged();
}

// Calendar: stays on the days of one month; the arrows change month («/» a year).
let calY = 0, calM = 0;   // month shown, M = 1..12
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function openCalendar() {
    const t = active, now = new Date();
    calY = (+t.dt.y >= 1900 && +t.dt.y <= 2100) ? +t.dt.y : now.getFullYear();
    calM = (+t.dt.mo >= 1 && +t.dt.mo <= 12) ? +t.dt.mo : now.getMonth() + 1;
    renderCalendar();
    $('cal-pop').style.display = 'block';
}
function closeCalendar() { $('cal-pop').style.display = 'none'; }

function renderCalendar() {
    const pop = $('cal-pop');
    const first = new Date(Date.UTC(calY, calM - 1, 1)).getUTCDay();   // 0 = Sunday
    const lead = (first + 6) % 7;                                       // weeks start on Monday
    const n = daysInMonth(calY, calM);
    const sel = (+active.dt.y === calY && +active.dt.mo === calM) ? +active.dt.d : 0;
    const now = new Date();
    const today = (now.getFullYear() === calY && now.getMonth() + 1 === calM) ? now.getDate() : 0;
    let cells = '';
    for (let i = 0; i < lead; i++) cells += '<span></span>';
    for (let d = 1; d <= n; d++) {
        cells += `<button type="button" class="cal-day${d === sel ? ' selected' : ''}${d === today ? ' today' : ''}" data-day="${d}">${d}</button>`;
    }
    pop.innerHTML =
        `<div class="cal-head">` +
            `<button type="button" data-nav="-12" title="Previous year">«</button>` +
            `<button type="button" data-nav="-1" title="Previous month">‹</button>` +
            `<span class="cal-title">${MONTHS[calM - 1]} ${calY}</span>` +
            `<button type="button" data-nav="1" title="Next month">›</button>` +
            `<button type="button" data-nav="12" title="Next year">»</button>` +
        `</div>` +
        `<div class="cal-grid">` +
            ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(w => `<span class="cal-wd">${w}</span>`).join('') +
            cells +
        `</div>`;
}

$('btn-calendar').addEventListener('click', e => {
    e.stopPropagation();
    if ($('cal-pop').style.display === 'none') openCalendar(); else closeCalendar();
});
$('cal-pop').addEventListener('click', e => {
    e.stopPropagation();
    const nav = e.target.closest('[data-nav]');
    if (nav) {
        const k = Math.min(2100 * 12 + 11, Math.max(1900 * 12, calY * 12 + (calM - 1) + +nav.dataset.nav));
        calY = Math.floor(k / 12); calM = k % 12 + 1;
        renderCalendar();
        return;
    }
    const day = e.target.closest('[data-day]');
    if (day) {
        setSeg('y', String(calY)); setSeg('mo', pad2(calM)); setSeg('d', pad2(+day.dataset.day));
        closeCalendar();
        onDtChanged();
        // Flow: day picked → on to the time
        if (active.dt.h === '') focusSeg('h');
    }
});
document.addEventListener('click', e => { if (!$('dt-wrap').contains(e.target)) closeCalendar(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeCalendar(); });

// UTC / Local, inside the When field
function syncModeToggle() {
    document.querySelectorAll('#tz-toggle .tz-btn').forEach(b =>
        b.classList.toggle('active-toggle', b.dataset.mode === active.mode));
}
document.querySelectorAll('#tz-toggle .tz-btn').forEach(b => b.addEventListener('click', () => {
    if (active.mode === b.dataset.mode) return;
    active.mode = b.dataset.mode;
    active.framed = false;   // a band in the other time basis is a different shape
    syncModeToggle();
    syncExifChip();
    onInputChanged(active);
}));

// ---- EXIF ----

function pick(obj, ...keys) {
    for (const k of keys) if (obj[k] != null) return obj[k];
    return null;
}

function escHtml(str) {
    return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function formatExifDate(val) {
    if (!val) return null;
    if (typeof val === 'string') {
        // the digits as written, formatted in UTC so this browser's zone cannot shift them
        const m = val.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
        if (m) return new Date(Date.UTC(+m[1], +m[2]-1, +m[3], +m[4], +m[5], +m[6]))
            .toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
    }
    return String(val);
}

function formatExposure(v) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
    // 0.3 s, 0.8 s, 2 s: as a fraction they would be rounded off
    return v > 0.25 ? `${+v.toFixed(1)} s` : `1/${Math.round(1 / v)} s`;
}

function dmsToDecimal(dms) {
    if (!dms || !Array.isArray(dms) || dms.length < 3) return null;
    return dms[0] + dms[1] / 60 + dms[2] / 3600;
}

function exifGps(e) {
    const lat = dmsToDecimal(e?.GPSLatitude), lng = dmsToDecimal(e?.GPSLongitude);
    // some files carry broken values (0/0 reads as NaN): no position, and no yellow dot
    if (lat == null || lng == null || !(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return null;
    return { lat: e.GPSLatitudeRef === 'S' ? -lat : lat, lng: e.GPSLongitudeRef === 'W' ? -lng : lng };
}

// Copies the photo's EXIF capture time into a tab's date/time and zone, and remembers it so an
// edited time can be told apart and restored. Returns true when it did.
function applyExifDateTime(tab = active, { quiet = true } = {}) {
    const ext = readExifTime(tab.exif);
    if (!ext) return false;
    tab.exifDt = ext;
    tab.dt = { ...ext.dt };
    tab.mode = ext.mode;
    if (tab === active) {
        SEGS.forEach(s => { segEl[s].value = tab.dt[s]; });
        syncDtValidity();
        syncModeToggle();
        syncExifChip();
    }
    if (!quiet) showToast(ext.offset
        ? `Date and time taken from the photo's EXIF, converted to UTC with its offset (${ext.offset}). Check them before relying on the result.`
        : "Date and time taken from the photo's EXIF, read as UTC (it has no time-zone offset). Check them before relying on the result.", 'success');
    return true;
}

// Each EXIF time with the offset tag that belongs to it. exifr calls DateTimeDigitized CreateDate.
// Its ModifyDate (EXIF DateTime) is left out: after an edit that is not when the photo was taken.
const EXIF_TIME_TAGS = [['DateTimeOriginal', 'OffsetTimeOriginal'], ['CreateDate', 'OffsetTimeDigitized']];

// The capture time in an EXIF record, as { dt, mode, offset, raw }, or null: the first valid one.
function readExifTime(ex) {
    if (!ex) return null;
    for (const tags of EXIF_TIME_TAGS) {
        const time = ex[tags[0]] != null ? parseExifTime(ex, tags) : null;
        if (time) return time;
    }
    return null;
}

function parseExifTime(ex, tags) {
    // exifr leaves dates as the text written in the file (reviveValues off), and so does a session
    const m = String(ex[tags[0]]).match(/^(\d{4})[: -](\d{2})[: -](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return null;
    const year = +m[1], month = +m[2], day = +m[3];
    const hour = +m[4], minute = +m[5], second = m[6] ? +m[6] : 0;
    // A camera whose clock was never set writes "0000:00:00 00:00:00": no time at all.
    if (year < 1900 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) ||
        hour > 23 || minute > 59 || second > 59) return null;

    // An offset tag ("+02:00") says how far the camera's clock was from UTC, so the exact UTC
    // instant follows from it: better than Local mode, which assumes the zone of every place.
    // With no offset the value is taken as already UTC (e.g. images prepared with the capture
    // time written in UTC); the user can switch to Local.
    // An unknown offset may be there as blanks ("   :  "), so the first one that can be read counts.
    const om = [tags[1], 'OffsetTimeOriginal', 'OffsetTime', 'OffsetTimeDigitized']
        .map(k => typeof ex[k] === 'string' && ex[k].match(/^\s*([+-])(\d{2}):(\d{2})/)).find(Boolean);
    let ms = Date.UTC(year, month - 1, day, hour, minute, second);
    if (om) ms -= (om[1] === '-' ? -1 : 1) * (+om[2] * 60 + +om[3]) * 60000;
    return { dt: utcParts(ms), mode: 'utc', offset: om ? om[0].trim() : '', raw: ex[tags[0]] };
}

function exifTimeEdited(t) {
    return !!t.exifDt && (SEGS.some(s => t.dt[s] !== t.exifDt.dt[s]) || t.mode !== t.exifDt.mode);
}

// The EXIF chip in the When field: "EXIF" while the time is the photo's own, "edited ↺" once
// changed (a click restores it). Its colour is about the time, its dot about the position: yellow
// with a capture time, plain without one, greyed out without any metadata; a dot means GPS.
// Hidden while there is no photo (and no metadata from a session).
function syncExifChip() {
    const t = active, chip = $('btn-exif');
    const has = exifRows(t.exif).length > 0;
    $('exif-wrap').hidden = !t.img && !has;
    if (!has) $('exif-card').style.display = 'none';
    const gps = exifGps(t.exif);
    const edited = exifTimeEdited(t);
    chip.disabled = !has;
    chip.classList.toggle('no-time', !t.exifDt);
    chip.classList.toggle('has-gps', !!gps);
    chip.classList.toggle('edited', edited);
    chip.textContent = edited ? 'edited ↺' : 'EXIF';
    const source = t.exifDt ? "Time from the photo's EXIF." : 'No capture time in the EXIF.';
    chip.title = !has   ? 'No useful metadata in this photo.'
               : edited ? `You changed the photo's EXIF time. Click to restore it.${gps ? ' The photo also has a GPS position.' : ''}`
               : gps    ? `${source} Click to ${t.gpsMarker ? 'remove its GPS pin from the map' : 'show where it was taken (GPS) on the map'}.`
               :          source;
}

// The rows of the metadata card as [name, value]; without any, the chip is greyed out.
function exifRows(e) {
    if (!e) return [];
    const gps = exifGps(e);
    // an unset camera clock ("0000:00:00 …") is no date
    return [
        ['Date',       formatExifDate(readExifTime(e)?.raw)],
        ['Camera',     [e.Make, e.Model].filter(Boolean).join(' ') || null],
        ['Lens',       e.LensModel || null],
        ['Focal len',  pick(e,'FocalLength') != null ? `${e.FocalLength} mm` : null],
        ['Aperture',   pick(e,'FNumber') != null ? `f/${e.FNumber}` : null],
        ['Shutter',    formatExposure(e.ExposureTime)],
        ['ISO',        pick(e,'ISO','ISOSpeedRatings')],
        ['GPS',        gps ? `${gps.lat.toFixed(5)}, ${gps.lng.toFixed(5)}` : null],
    ].filter(r => r[1] != null && String(r[1]).trim());   // some cameras fill a field with spaces
}

function renderExifCard() {
    const card = $('exif-card');
    const e = active.exif;
    if (!e) {
        card.innerHTML = '<p class="exif-empty">No metadata found in this image.</p>';
        return;
    }
    try {
        const gps = exifGps(e);
        const rows = exifRows(e);

        const copyIcon = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="9" height="9" rx="1"/><path d="M2 11V2h9"/></svg>`;
        const tableRows = rows.map(([k, v]) => k === 'GPS'
            ? `<tr><td>${escHtml(k)}</td><td>${escHtml(v)}<button class="exif-copy-btn" data-coords="${escHtml(v)}" title="Copy coordinates">${copyIcon}</button></td></tr>`
            : `<tr><td>${escHtml(k)}</td><td>${escHtml(v)}</td></tr>`
        ).join('');
        const crosshair = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
            <circle cx="8" cy="8" r="3"/>
            <line x1="8" y1="1" x2="8" y2="4.5"/>
            <line x1="8" y1="11.5" x2="8" y2="15"/>
            <line x1="1" y1="8" x2="4.5" y2="8"/>
            <line x1="11.5" y1="8" x2="15" y2="8"/>
        </svg>`;
        const gpsBtn = gps ? `<button class="exif-gps-btn" id="btn-exif-gps">${crosshair}${active.gpsMarker ? 'Remove from map' : 'Show on map'}</button>` : '';

        card.innerHTML =
            '<div class="exif-card-header">Photo metadata (EXIF)</div>' +
            (rows.length ? `<table class="exif-table">${tableRows}</table>` : '<p class="exif-empty">No relevant metadata found.</p>') +
            gpsBtn;

        card.querySelector('#btn-exif-gps')?.addEventListener('click', () => {
            toggleExifGps(active);
            card.style.display = 'none';
        });
        card.querySelectorAll('.exif-copy-btn').forEach(btn => {
            btn.addEventListener('click', () => navigator.clipboard.writeText(btn.dataset.coords).catch(() => {}));
        });
    } catch {
        card.innerHTML = '<p class="exif-empty">Could not read metadata.</p>';
    }
}

// The photo's GPS position as a pin on the map, one per shadow (as in TracePoint): "Show on map"
// puts it there, and with the pin there the same control reads "Remove from map". The pin goes
// with its shadow: closing the tab, a new photo in it, an imported or cleared session.
function toggleExifGps(t) {
    if (t.gpsMarker) { removeExifGps(t); return; }
    const gps = exifGps(t.exif);
    if (!gps) return;
    const { lat, lng } = gps;
    const el = document.createElement('div');
    el.className = 'exif-gps-marker';
    const exifCoords = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    // (focusAfterOpen: it opens when the flight ends, and one may be typing again by then)
    const popup = new maplibregl.Popup({ className: 'tp-popup tp-popup-exif', offset: 14, maxWidth: 'none', focusAfterOpen: false })
        .setHTML(
            `<div class="tp-popup-header">Shadow ${tabIndex(t)} · EXIF GPS position</div>` +
            `<div class="tp-popup-body">` +
            `<span>${exifCoords}</span>` +
            `<button class="tp-copy-btn" data-action="copy-coords" data-coords="${exifCoords}" title="Copy coordinates">` +
            `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">` +
            `<rect x="5" y="5" width="9" height="9" rx="1"/><path d="M2 11V2h9"/>` +
            `</svg></button>` +
            `</div>` +
            `<button class="tp-popup-link" data-action="remove-gps" data-tab="${t.id}">Remove from map</button>`
        );
    t.gpsMarker = new maplibregl.Marker({ element: el })
        .setLngLat([lng, lat])
        .setPopup(popup)
        .addTo(map);
    popup.on('open', () => syncGpsLabel(t));   // its number may have changed while it was closed
    // (listens first: with reduced motion the flight is a jump, over before flyTo returns)
    const marker = t.gpsMarker;
    map.once('moveend', () => { if (t.gpsMarker === marker && !popup.isOpen()) marker.togglePopup(); });
    map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 10) });
    if (t === active) syncExifChip();
}

// The shadow's number in its GPS popup: closing an earlier tab moves it up.
function syncGpsLabel(t) {
    const head = t.gpsMarker?.getPopup().getElement()?.querySelector('.tp-popup-header');
    if (head) head.textContent = `Shadow ${tabIndex(t)} · EXIF GPS position`;
}

function removeExifGps(t) {
    if (!t.gpsMarker) return;
    t.gpsMarker.remove();
    t.gpsMarker = null;
    if (t === active) syncExifChip();
}

document.addEventListener('click', e => {
    const btn = e.target.closest('[data-action="remove-gps"]');
    if (!btn) return;
    const t = tabs.find(t => String(t.id) === btn.dataset.tab);
    if (t) removeExifGps(t);
});

// Delegated copy handler for popup coordinate buttons
document.addEventListener('click', e => {
    const btn = e.target.closest('[data-action="copy-coords"]');
    if (btn) navigator.clipboard.writeText(btn.dataset.coords).catch(() => {});
});

// Chip: click restores an edited EXIF time, otherwise shows the GPS position; hover shows the metadata.
$('btn-exif').addEventListener('click', e => {
    e.stopPropagation();
    const t = active;
    if (exifTimeEdited(t)) {
        if (applyExifDateTime(t)) onInputChanged(t);
        return;
    }
    if (exifGps(t.exif)) { $('exif-card').style.display = 'none'; toggleExifGps(t); }
});
(() => {
    const wrap = $('exif-wrap'), card = $('exif-card');
    let hideTimer = 0;
    wrap.addEventListener('mouseenter', () => {
        clearTimeout(hideTimer);
        if ($('btn-exif').disabled) return;   // nothing to show: the tooltip says so
        renderExifCard();
        card.style.display = 'block';
    });
    wrap.addEventListener('mouseleave', () => {
        hideTimer = setTimeout(() => { card.style.display = 'none'; }, 250);
    });
})();

// ---- RESET: the measurement (points / typed H·L) and, separately, the time ----

function resetMeasurement() {
    const t = active;
    t.points.length = 0;
    t.h = ''; t.l = '';
    t.result = null; t.noMatch = false; t.framed = false;
    cancelCalc(t);
    syncObservations();
    renderBands();
    canvas.style.cursor = idleCursor();
    drawCanvas();
    updateMeasureUI();
    updateGuide();
    renderTabs();
}
$('btn-reset').addEventListener('click', resetMeasurement);

// Clears the time (the EXIF chip, if any, then reads "edited ↺" and restores it).
function resetTime() {
    const t = active;
    SEGS.forEach(s => setSeg(s, ''));
    t.result = null; t.noMatch = false; t.framed = false;
    cancelCalc(t);
    syncObservations();
    renderBands();
    onDtChanged();
    renderTabs();
    focusSeg('y');
}
$('btn-reset-time').addEventListener('click', resetTime);
function syncResetTime() { $('btn-reset-time').disabled = !SEGS.some(s => active.dt[s] !== ''); }

// ---- DEMO ----
// A demo photo whose EXIF carries the capture time; the points are for the user to set (the
// teal box and its shadow, which runs sideways across the frame, work best).
const DEMO_FILE = 'DEMO_20240414_134449138.jpg';

function loadDemo() {
    fetch('assets/' + DEMO_FILE)
        .then(r => { if (!r.ok) throw new Error(r.status); return r.blob(); })
        .then(blob => {
            // only into a blank shadow or a new one: it brings its own time
            const t = blankTab();
            if (!t) { showToast(TABS_FULL); return; }
            switchTab(t);
            loadImage(new File([blob], DEMO_FILE, { type: 'image/jpeg' }), t, () => {
                showToast('Demo loaded, with the time from its EXIF. Mark the teal box: its base, its top, then the tip of its shadow.', 'success');
            });
        })
        .catch(() => showToast('Could not load the demo image.'));
}
$('btn-demo').addEventListener('click', loadDemo);

// The photo area without a photo: the drop prompt, or, for a restored session, the photo it waits for.
function updateDropOverlay() {
    const t = active;
    overlay.innerHTML = t.pendingImage
        ? `<span class="drop-restored-title">Session restored</span>` +
          `<span class="drop-restore">drop <b>${escHtml(t.pendingImage)}</b> to see the photo again</span>` +
          `<button id="btn-browse" type="button">Browse</button>` +
          `<span class="drop-note">The points and the time are kept; the band is already on the map.</span>`
        : `<span class="drop-title">Drop / Paste image here</span>` +
          `<button id="btn-browse" type="button">Browse</button>` +
          `<span class="drop-or">or</span>` +
          `<button id="btn-demo-link" type="button">Try the Demo</button>` +
          `<span class="drop-note">No photo? Type the height and shadow length above.</span>`;
}
overlay.addEventListener('click', e => {
    if (e.target.id === 'btn-browse') $('file-picker').click();
    else if (e.target.id === 'btn-demo-link') loadDemo();
});

// ---- STEP GUIDE ----
// The steps as icons down the right edge of the photo, the current one lit; the bottom hint
// says what to do next (as in TracePoint).

const GUIDE_STEPS = [
    { title: 'Add a photo, or type H and L',            icon: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="M21 16l-5-5-8 8"/>' },
    { title: 'Set the capture time',                    icon: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>' },
    { title: 'Mark base, top and tip of the shadow',    icon: '<path d="M7 3v15"/><path d="M7 18h11" stroke-dasharray="2.2 2.2"/><circle cx="7" cy="18" r="2.2" fill="currentColor"/><circle cx="7" cy="4.5" r="2.2" fill="currentColor"/><circle cx="19" cy="18" r="2.2" fill="currentColor"/>' },
    { title: 'The band on the map',                     icon: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>' },
];

function guideStatus() {
    const t = active;
    const m = getMeasurements(t);
    const unreadable = unreadableValue(t);
    if (unreadable) return { idx: t.img ? 2 : 0, hint: `${unreadable} is not a number · type it like 1234.5`, cls: 'bad' };
    if (!t.img && !m) return { idx: 0, hint: 'Drop or paste an image, or browse · no photo? type H and L above' };
    if (dtEpoch(t) == null) {
        return dtFilled(t) ? { idx: 1, hint: 'That date or time does not exist · check it', cls: 'bad' }
                           : { idx: 1, hint: 'Enter the capture date and time' };
    }
    if (!m) {
        if (t.points.length < 3) return { idx: 2, hint: POINT_HINTS[t.points.length] };
        return { idx: 2, hint: 'The shadow is too short · drag the points apart', cls: 'bad' };
    }
    if (t.failed) return { idx: 3, hint: 'The calculation failed · change an input to try again', cls: 'bad' };
    if (t.busy || (!t.result && !t.noMatch)) return { idx: 3, hint: 'Calculating…' };
    if (t.noMatch) return { idx: 3, hint: 'No place on Earth matches · check the points and the time', cls: 'bad' };
    const doubt = m.fromPoints ? '' : doubtfulValue(t);
    if (doubt) {
        return { idx: GUIDE_STEPS.length, cls: 'bad',
                 hint: `${doubt} is read as ${parseNum(doubt)} · for a thousand, type ${doubt.replace(/[.,]/, '')}` };
    }
    return { idx: GUIDE_STEPS.length, hint: m.fromPoints ? 'Drag a point to refine the band' : '', cls: 'done' };
}

function buildGuide() {
    const g = $('guide');
    g.innerHTML = '<div class="guide-rail"><div class="guide-rail-fill"></div></div>';
    GUIDE_STEPS.forEach((st, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'guide-step';
        b.title = st.title;
        b.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${st.icon}</svg>`;
        b.addEventListener('click', () => guideAction(i));
        g.appendChild(b);
    });
}

// Clicking the current step does it where it can.
function guideAction(i) {
    const { idx } = guideStatus();
    if (i === 0 && idx === 0) $('file-picker').click();
    else if (i === 1 && idx === 1) focusFirstEmptySeg();
    else if (i === 3 && active.result) {
        if (showMode === 'all' && observations.length >= 2 && overlapCount() > 0) frameOverlap();
        else frameBand(active.result.grid);
    }
}

function updateGuide() {
    syncResetTime();
    updateSunReadout();
    const { idx, hint, cls } = guideStatus();
    $('guide').querySelectorAll('.guide-step').forEach((b, i) => {
        b.classList.toggle('done', i < idx);
        b.classList.toggle('current', i === idx);
    });
    $('guide').querySelector('.guide-rail-fill').style.height = `${Math.min(1, idx / (GUIDE_STEPS.length - 1)) * 100}%`;
    const h = $('image-hint');
    h.textContent = hint;
    h.className = 'step-hint' + (cls ? ' ' + cls : '');
}
buildGuide();

// ---- AUTO-CALCULATE ----

// Called after any change to a tab's input: refreshes the left side and recalculates the band
// shortly after typing (or dragging) stops, once the input is complete. A quiet update (a point
// being dragged) does not pulse the band. Once the input is incomplete or invalid, the band it
// had goes (and a calculation still running for the old input is dropped), so the map never
// shows a band for values that are no longer in the fields.
function onInputChanged(t, { delay = 350, quiet = false } = {}) {
    const complete = !!getMeasurements(t) && dtEpoch(t) != null;
    t.failed = false;
    if (!complete) {
        const wasBusy = t.busy;
        cancelCalc(t);
        if (t.result || t.noMatch || wasBusy) {
            t.result = null; t.noMatch = false;
            syncObservations();
            renderBands();
            renderTabs();
        }
    }
    if (t === active) { updateMeasureUI(); updateGuide(); }
    scheduleAutosave();
    clearTimeout(t.timer);
    if (!complete) return;
    t.quiet = quiet;
    t.timer = setTimeout(() => calculateTab(t), delay);
}

async function calculateTab(t) {
    const m = getMeasurements(t);
    const baseEpochMs = dtEpoch(t);
    if (!m || baseEpochMs == null) return;
    const quiet = t.quiet; t.quiet = false;
    const token = ++t.token;
    t.busy = true;
    if (t === active) updateGuide();
    renderTabs();
    try {
        const tzGrid = t.mode === 'local' ? await loadTzGrid(baseEpochMs) : null;
        await new Promise(r => setTimeout(r, 20));   // let "Calculating…" paint
        if (token !== t.token || !tabs.includes(t)) return;
        const { grid, count } = findShadows(baseEpochMs, m.h, m.s, t.mode, tzGrid);
        t.noMatch = !count;
        t.result = count ? {
            id: t.id, label: formatObsLabel(baseEpochMs, t.mode),
            baseEpochMs, mode: t.mode, h: m.h, s: m.s, grid,
        } : null;
        syncObservations();
        if (count && idleSpin) stopSpin();   // the first band ends the idle spin
        await renderBands();
        if (token !== t.token) return;   // changed or reset meanwhile
        if (count) {
            // The first result of a tab turns the map: to the overlap once there are two or more
            // bands, else to the ring's centre (where the sun is overhead). Local-mode bands are
            // not rings, so they, and every later update, just pulse.
            const overlap = overlapCount();
            const oneShown = showMode === 'one' || observations.length === 1;
            if (!t.framed && !oneShown && overlap > 0) frameOverlap();
            else if (!t.framed && oneShown && t.mode === 'utc') frameBand(grid);
            else if (!quiet) pulseBand(t);
            t.framed = true;
            if (overlap === 0 && !quiet) {
                showToast('These bands do not overlap. Check the times, and that every shot is the same place.');
            }
        }
    } catch (err) {
        if (token !== t.token) return;
        // no band is better than the one for the old input
        t.result = null; t.noMatch = false; t.failed = true;
        syncObservations();
        renderBands();
        showToast('Calculation failed: ' + err.message);
    } finally {
        if (token === t.token) t.busy = false;
        if (t === active) updateGuide();
        renderTabs();
    }
}

// ---- TIMEZONE GRID ----

let tzGridLoad = null;             // the download, shared by shadows calculating at the same time
let tzOffsets = { ms: null, map: null };   // the offsets of the last capture time
const tzFormats = new Map();       // one formatter per zone: making them is the slow part

// The zone grid with each zone's offset at a wall-clock time (its digits as UTC ms).
async function loadTzGrid(wallMs) {
    if (!tzGridLoad) {
        tzGridLoad = fetch('timezone_grid.json').then(r => {
            if (!r.ok) throw new Error('the time zones could not be loaded');
            return r.json();
        }).then(raw => ({ raw, zones: [...new Set(raw.timezones)] }));
        tzGridLoad.catch(() => { tzGridLoad = null; });   // the next calculation tries again
    }
    const { raw, zones } = await tzGridLoad;
    if (tzOffsets.ms !== wallMs) {
        tzOffsets = { ms: wallMs, map: new Map(zones.map(tz => [tz, getTzOffsetMinutes(tz, wallMs)])) };
    }
    return { ...raw, _offsetMap: tzOffsets.map };
}

// A zone's offset from UTC when its clocks show wallMs. The digits read as UTC can lie on the
// other side of a clock change than the moment they mean (a Saturday afternoon in Sydney before
// the change that night), so the offset is looked up again at the moment it leads to.
function getTzOffsetMinutes(tzName, wallMs) {
    try {
        return tzOffsetAt(tzName, wallMs - tzOffsetAt(tzName, wallMs) * 60000);
    } catch {
        return 0;
    }
}

// A zone's offset from UTC, in minutes, at a UTC instant.
function tzOffsetAt(tzName, ms) {
    let fmt = tzFormats.get(tzName);
    if (!fmt) {
        fmt = new Intl.DateTimeFormat('sv', {
            timeZone: tzName,
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit',
            hourCycle: 'h23'
        });
        tzFormats.set(tzName, fmt);
    }
    return Math.round((Date.parse(fmt.format(ms).replace(' ', 'T') + 'Z') - ms) / 60000);
}

// ---- SHADOW MATH ----

// The sun at one moment, by the formulas of SunCalc (github.com/mourner/suncalc, BSD-2-Clause;
// the JS twin of the original ShadowFinder's suncalc package), split into the
// part that depends only on the time and the part that depends on the place:
//   sin(altitude) = sin(lat)·sinDec + cos(lat)·cosDec·cos(theta + lng)
// theta is the sun's hour angle at longitude 0 (radians); the sun is overhead at lat = dec,
// lng = -theta.
const D2R = Math.PI / 180;
function sunAt(ms) {
    const d = ms / 86400000 - 0.5 + 2440588 - 2451545;   // days since J2000.0
    const M = D2R * (357.5291 + 0.98560028 * d);          // mean anomaly
    const C = D2R * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
    const L = M + C + D2R * 102.9372 + Math.PI;           // ecliptic longitude
    const e = D2R * 23.4397;                              // obliquity of the ecliptic
    const dec = Math.asin(Math.sin(e) * Math.sin(L));
    const ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
    const theta = D2R * (280.16 + 360.9856235 * d) - ra;  // sidereal time at Greenwich − RA
    return { dec, theta, sinDec: Math.sin(dec), cosDec: Math.cos(dec) };
}
const sinSunAlt = (sun, lat, lng) =>
    Math.sin(lat * D2R) * sun.sinDec + Math.cos(lat * D2R) * sun.cosDec * Math.cos(sun.theta + lng * D2R);

function findShadows(baseEpochMs, objectHeight, shadowLength, mode, tzGrid) {
    // Layout (GRID, MATCH_TOL) is shared with contours.js, which outlines the band.
    const { rows, cols } = GRID;
    const offsetMap = mode === 'local' ? tzGrid?._offsetMap : null;

    const sinLat = new Float64Array(rows), cosLat = new Float64Array(rows);
    for (let i = 0; i < rows; i++) {
        const lat = (GRID.minLat + i * GRID.res) * D2R;
        sinLat[i] = Math.sin(lat); cosLat[i] = Math.cos(lat);
    }
    // The sun and cos(hour angle) per column, once per clock offset: one in UTC mode, one per
    // distinct zone offset in Local mode. Everything else per cell is a multiply-add.
    const bySun = new Map();
    const sunFor = offsetMin => {
        let s = bySun.get(offsetMin);
        if (!s) {
            const sun = sunAt(baseEpochMs - offsetMin * 60000);
            const cosH = new Float64Array(cols);
            for (let j = 0; j < cols; j++) cosH[j] = Math.cos(sun.theta + (GRID.minLon + j * GRID.res) * D2R);
            s = { sinDec: sun.sinDec, cosDec: sun.cosDec, cosH };
            bySun.set(offsetMin, s);
        }
        return s;
    };
    const utcSun = sunFor(0);

    // grid holds the relative shadow-length error per cell, continuous so the band edge can be
    // interpolated between cells (Infinity = sun below the horizon). A cell is in the band
    // when its error is below MATCH_TOL. One grid per observation.
    const grid = new Float32Array(rows * cols).fill(Infinity);
    let count = 0;

    for (let i = 0; i < rows; i++) {
        for (let j = 0; j < cols; j++) {
            const idx = i * cols + j;
            const s = offsetMap ? sunFor(offsetMap.get(tzGrid.timezones[idx]) ?? 0) : utcSun;
            const sinAlt = sinLat[i] * s.sinDec + cosLat[i] * s.cosDec * s.cosH[j];
            if (sinAlt <= 0) continue;   // sun at or below the horizon

            // shadow = height / tan(altitude) = height · cos / sin
            const calcShadow = objectHeight * Math.sqrt(Math.max(0, 1 - sinAlt * sinAlt)) / sinAlt;
            const diff = Math.abs(calcShadow - shadowLength) / shadowLength;
            grid[idx] = diff;
            if (diff < MATCH_TOL) count++;
        }
    }

    return { grid, count };
}

// ---- RENDER: BANDS AND DAYLIGHT ----

// Bands and the daylight wash are painted into images pinned to lat/lon boxes, which MapLibre
// drapes over the globe (or flat map) like any other layer. MapLibre stretches an image evenly
// in Web Mercator between its corners, so image rows are spaced in Mercator y.
const DAY_LAYER = 'daylight';
const MERC_MAX_LAT = 85.05112878;
const mercY = lat => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
const latOfMercY = y => Math.atan(Math.sinh(y)) * 180 / Math.PI;

const BAND_IMG_W  = 1440;   // 2 px per 0.5° grid column
const BAND_MERC_TOP = mercY(GRID.maxLat), BAND_MERC_BOT = mercY(GRID.minLat);
const BAND_IMG_H  = Math.round((BAND_MERC_TOP - BAND_MERC_BOT) / (2 * Math.PI) * BAND_IMG_W);

// Grid row / column nearest to a latitude / longitude. A grid value was sampled exactly at its
// coordinate, so it is drawn centred there (as the GeoJSON outline and the pin read it), not over
// the cell north-east of it. Longitude wraps: +180 is column 0 again.
const nearestRow = lat => Math.min(GRID.rows - 1, Math.max(0, Math.round((lat - GRID.minLat) / GRID.res)));
const nearestCol = lon => ((Math.round((lon - GRID.minLon) / GRID.res) % GRID.cols) + GRID.cols) % GRID.cols;

// Grid row / column for each image row / column.
const BAND_ROW_GI = new Int32Array(BAND_IMG_H);
for (let py = 0; py < BAND_IMG_H; py++) {
    BAND_ROW_GI[py] = nearestRow(latOfMercY(BAND_MERC_TOP - (py + 0.5) / BAND_IMG_H * (BAND_MERC_TOP - BAND_MERC_BOT)));
}
const BAND_COL_GJ = new Int32Array(BAND_IMG_W);
for (let px = 0; px < BAND_IMG_W; px++) {
    BAND_COL_GJ[px] = nearestCol(GRID.minLon + (px + 0.5) / BAND_IMG_W * (GRID.maxLon - GRID.minLon));
}

// ---- Layers on the map ----
// Every shadow's band is a layer of its own, the overlap of all bands (in Overlap mode) one more
// on top, and the daylight wash of the selected shadow's moment underneath. Each has its own
// opacity (the Layers dropdown in the map bar); an image is repainted only when its result changes.

const BAND_COORDS = [[GRID.minLon, GRID.maxLat], [GRID.maxLon, GRID.maxLat], [GRID.maxLon, GRID.minLat], [GRID.minLon, GRID.minLat]];
const DAY_COORDS  = [[-180, MERC_MAX_LAT], [180, MERC_MAX_LAT], [180, -MERC_MAX_LAT], [-180, -MERC_MAX_LAT]];
const OVERLAP_LAYER = 'overlap';
const bandLayerId = t => `band-${t.id}`;

// Opacity of each layer: what the user set, or a default (null). A band on its own is at 85%;
// once the overlap is shown, the single bands step back to 25% so the overlap stands out.
const layerOpacity = { overlap: null, daylight: null };
const overlapShown = () => showMode === 'all' && observations.length >= 2;
// (a single band next to the overlap needs more opacity on a light map or imagery than on the dark map)
const bandOpacity    = t => t.opacity ?? (overlapShown() ? palette.besideOverlap : 0.85);
const overlapOpacity = () => layerOpacity.overlap ?? 0.85;
const dayOpacity     = () => layerOpacity.daylight ?? 0.85;

// ---- Colours per base map ----
// Amber reads well on the dark map but sinks into a light map or into desert imagery, and a
// faint golden "day" wash vanishes on a near-white map. So each base map has its own palette:
// the band's colour from an exact match (t = 0) to the 20% edge (t = 1), and a day/night shade,
// either brightening the daylit side (dark map) or darkening the night side (light and imagery).
const mixRgb = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const PALETTES = {
    'dark':     { band: t => [255, 179 * (1 - t), 0, 220 * (1 - t)],                          besideOverlap: 0.25, shade: { day: true,  rgb: [255, 179, 0], a: 21 } },
    'osm':      { band: t => [...mixRgb([214, 58, 0], [150, 0, 70], t), 230 * (1 - t)],       besideOverlap: 0.4,  shade: { day: false, rgb: [20, 30, 70],  a: 50 } },
    'esri-sat': { band: t => [...mixRgb([255, 40, 220], [120, 70, 255], t), 230 * (1 - t)],   besideOverlap: 0.45, shade: { day: false, rgb: [0, 4, 28],    a: 95 } },
};
let paletteId = '', palette = null, bandLut = null;
function setPalette(id) {
    paletteId = PALETTES[id] ? id : 'dark';
    palette = PALETTES[paletteId];
    bandLut = new Uint8ClampedArray(256 * 4);   // the band colour for 256 steps of t
    for (let k = 0; k < 256; k++) bandLut.set(palette.band(k / 255).map(Math.round), k * 4);
}
setPalette(prefs.get('sf-tileset') || 'dark');
const shadeName = () => palette.shade.day ? 'Daylight' : 'Night';

// One band pixel at match error fraction t (0 exact … 1 the tolerance edge).
function putBand(d, o, t) {
    const q = ((t <= 0 ? 0 : t >= 1 ? 1 : t) * 255 | 0) * 4;
    d[o] = bandLut[q]; d[o+1] = bandLut[q+1]; d[o+2] = bandLut[q+2]; d[o+3] = bandLut[q+3];
}
// One day/night pixel, k = how far the sun is up (0 night … 1 day, soft across the terminator).
function putShade(d, o, k) {
    const s = palette.shade, w = s.day ? k : 1 - k;
    if (w <= 0) return;
    d[o] = s.rgb[0]; d[o+1] = s.rgb[1]; d[o+2] = s.rgb[2]; d[o+3] = (s.a * w) | 0;
}

// A new base map brings its colours: every band, the overlap and the shade are repainted.
function applyPalette(id) {
    if (id === paletteId) return;
    setPalette(id);
    tabs.forEach(t => { t.bandImgFor = null; });
    overlapImgFor = '';
    dayImgFor = null;
    renderBands();
}

// One band: bright where the shadow matches exactly, fading toward the 20% tolerance edge.
function paintBandImage(grids) {
    const img = new ImageData(BAND_IMG_W, BAND_IMG_H);
    const d = img.data;
    const n = grids.length;
    for (let py = 0; py < BAND_IMG_H; py++) {
        const base = BAND_ROW_GI[py] * GRID.cols;
        for (let px = 0; px < BAND_IMG_W; px++) {
            const idx = base + BAND_COL_GJ[px];
            // the overlap (n > 1) is where every band matches, graded by their mean error
            let sum = 0, all = true;
            for (let k = 0; k < n; k++) {
                const dff = grids[k][idx];
                if (!(dff < MATCH_TOL)) { all = false; break; }
                sum += dff;
            }
            if (!all) continue;
            putBand(d, (py * BAND_IMG_W + px) * 4, (sum / n) / MATCH_TOL);
        }
    }
    return img;
}

// Daylight wash for one UTC moment, over the whole map (not just the band's 60°S–85°N grid), so
// polar day and polar night show with the seasons. Sun altitude is sampled every degree and
// interpolated per pixel; the edge fades across ±0.5° of altitude.
const DAY_IMG_W = 720, DAY_IMG_H = 720;   // Mercator from +85.05° to −85.05° is square
let dayImgFor = null;
function paintDaylightImage(epochMs) {
    const sun = sunAt(epochMs);
    const NLAT = 181, NLON = 361;   // 1° samples, -90..90 × -180..180
    const alt = new Float32Array(NLAT * NLON);
    for (let a = 0; a < NLAT; a++) {
        for (let o = 0; o < NLON; o++) {
            alt[a * NLON + o] = Math.asin(sinSunAlt(sun, a - 90, o - 180)) / D2R;
        }
    }
    const img = new ImageData(DAY_IMG_W, DAY_IMG_H);
    const d = img.data;
    const top = Math.PI;   // mercY(MERC_MAX_LAT)
    for (let py = 0; py < DAY_IMG_H; py++) {
        const lat = latOfMercY(top - (py + 0.5) / DAY_IMG_H * 2 * top);
        const fa = lat + 90, a0 = Math.floor(fa), ta = fa - a0;
        for (let px = 0; px < DAY_IMG_W; px++) {
            const fo = (px + 0.5) / DAY_IMG_W * 360, o0 = Math.floor(fo), to = fo - o0;
            const i00 = a0 * NLON + o0;
            const v = (alt[i00] * (1 - to) + alt[i00 + 1] * to) * (1 - ta) +
                      (alt[i00 + NLON] * (1 - to) + alt[i00 + NLON + 1] * to) * ta;
            putShade(d, (py * DAY_IMG_W + px) * 4, Math.min(1, Math.max(0, v + 0.5)));
        }
    }
    return img;
}

// Adds or updates an image layer. New layers go below `beforeId` when that exists.
function setImageLayer(id, coords, image, beforeId, resampling = 'nearest') {
    const src = map.getSource(id);
    if (src) {
        src.updateImage({ image });
    } else {
        map.addSource(id, { type: 'image', coordinates: coords });
        map.getSource(id).updateImage({ image });
        map.addLayer({
            id, type: 'raster', source: id,
            paint: { 'raster-opacity': 0.85, 'raster-fade-duration': 0, 'raster-resampling': resampling },
        }, beforeId && map.getLayer(beforeId) ? beforeId : undefined);
    }
}
const showLayer = (id, on) => { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); };
const setOpacity = (id, v) => { if (map.getLayer(id)) map.setPaintProperty(id, 'raster-opacity', v); };
const removeImageLayer = id => { if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); };

// The lowest of the result layers, for a new layer that has to go underneath them all.
function firstResultLayer() {
    return map.getStyle().layers.map(l => l.id).find(id => id.startsWith('band-') || id === OVERLAP_LAYER);
}

let overlapImgFor = '';
async function renderBands() {
    // two bands to choose between, or a band that Selected hides: it must be possible to show it again
    $('show-toggle').hidden = observations.length < 2 && !(showMode === 'one' && observations.length && !active.result);
    syncShowToggle();
    syncMapBarButtons();
    await mapReady;

    // bands of shadows that no longer exist go
    map.getStyle().layers.map(l => l.id).filter(id => /^band-\d+$/.test(id))
        .forEach(id => { if (!tabs.some(t => t.result && bandLayerId(t) === id)) removeImageLayer(id); });

    // one layer per shadow with a result, below the overlap
    for (const t of tabs) {
        if (!t.result) continue;
        const id = bandLayerId(t);
        if (t.bandImgFor !== t.result || !map.getLayer(id)) {
            setImageLayer(id, BAND_COORDS, paintBandImage([t.result.grid]), map.getLayer(OVERLAP_LAYER) ? OVERLAP_LAYER : undefined);
            t.bandImgFor = t.result;
        }
        showLayer(id, showMode === 'all' || t === active);
        setOpacity(id, bandOpacity(t));
    }

    // the overlap of all bands
    if (overlapShown()) {
        const key = observations.map(o => `${o.id}:${o.baseEpochMs}:${o.mode}:${o.h}:${o.s}`).join('|');
        if (key !== overlapImgFor || !map.getLayer(OVERLAP_LAYER)) {
            setImageLayer(OVERLAP_LAYER, BAND_COORDS, paintBandImage(observations.map(o => o.grid)));
            overlapImgFor = key;
        }
        showLayer(OVERLAP_LAYER, true);
        setOpacity(OVERLAP_LAYER, overlapOpacity());
    } else {
        showLayer(OVERLAP_LAYER, false);
    }

    // daylight of the selected shadow's moment (only a UTC time is one moment for the whole Earth);
    // before there is any band, the day and night of this moment, to the minute
    const day = dayObservation();
    const dayMs = day ? day.baseEpochMs : !observations.length ? Math.floor(Date.now() / 60000) * 60000 : null;
    if (dayMs != null) {
        if (dayImgFor !== dayMs || !map.getLayer(DAY_LAYER)) {
            setImageLayer(DAY_LAYER, DAY_COORDS, paintDaylightImage(dayMs), firstResultLayer(), 'linear');
            dayImgFor = dayMs;
        }
        showLayer(DAY_LAYER, true);
        setOpacity(DAY_LAYER, dayOpacity());
    } else {
        showLayer(DAY_LAYER, false);
    }
    if ($('layers-card').style.display !== 'none') renderLayersCard();
    refreshPinPopup();
}

function dayObservation() {
    const r = active.result || (observations.length === 1 ? observations[0] : null);
    return r && r.mode === 'utc' ? r : null;
}

// A short glow on a band (or the overlap), to show it was updated without moving the map.
let pulseRaf = 0, endPulse = () => {};
function pulseBand(t) {
    endPulse();   // one cut short (on another layer, say) must not leave it bright
    const id = overlapShown() ? OVERLAP_LAYER : bandLayerId(t);
    if (!map.getLayer(id)) return;
    // read each time: the opacity can change during the pulse
    const opacity = () => id === OVERLAP_LAYER ? overlapOpacity() : bandOpacity(t);
    endPulse = () => {
        cancelAnimationFrame(pulseRaf);
        endPulse = () => {};
        if (!map.getLayer(id)) return;
        map.setPaintProperty(id, 'raster-opacity', opacity());
        map.setPaintProperty(id, 'raster-brightness-min', 0);
    };
    const t0 = performance.now(), dur = 650;
    const step = now => {
        if (!map.getLayer(id)) return;   // its shadow was closed mid-pulse
        // a frame's timestamp can lie just before t0: clamp, or k dips below 0 and MapLibre rejects it
        const k = Math.sin(Math.min(1, Math.max(0, (now - t0) / dur)) * Math.PI);
        const base = opacity();
        map.setPaintProperty(id, 'raster-opacity', base + (1 - base) * k);
        map.setPaintProperty(id, 'raster-brightness-min', 0.35 * k);
        if (now - t0 < dur) pulseRaf = requestAnimationFrame(step);
        else endPulse();
    };
    pulseRaf = requestAnimationFrame(step);
}

// ---- LAYERS DROPDOWN (map bar): an opacity slider per band, the overlap and the daylight ----

function renderLayersCard() {
    const card = $('layers-card');
    card.innerHTML = '<div class="panel-title">Opacity</div>';
    const row = (label, value, enabled, onInput, onReset, title) => {
        const r = document.createElement('div');
        r.className = 'adjust-row' + (enabled ? '' : ' disabled');
        if (title) r.title = title;
        const pct = Math.round(value * 100);
        r.innerHTML = `<label>${label}</label><input type="range" min="0" max="100" step="5" value="${pct}" ${enabled ? '' : 'disabled'}><span class="adjust-val">${pct}%</span>`;
        const input = r.querySelector('input'), val = r.querySelector('.adjust-val');
        input.addEventListener('input', () => { val.textContent = input.value + '%'; onInput(input.value / 100); });
        input.addEventListener('dblclick', () => { onReset(); renderLayersCard(); });
        card.appendChild(r);
    };
    tabs.forEach(t => {
        if (!t.result) return;
        row(`Shadow ${tabIndex(t)}`, bandOpacity(t), showMode === 'all' || t === active,
            v => { t.opacity = v; setOpacity(bandLayerId(t), v); scheduleAutosave(); },
            () => { t.opacity = null; renderBands(); scheduleAutosave(); },
            showMode === 'all' || t === active ? 'Double-click to reset' : 'Hidden while only the selected shadow is shown');
    });
    if (observations.length >= 2) {
        row('Overlap', overlapOpacity(), overlapShown(),
            v => { layerOpacity.overlap = v; setOpacity(OVERLAP_LAYER, v); },
            () => { layerOpacity.overlap = null; renderBands(); },
            overlapShown() ? 'Where every band matches. Double-click to reset' : 'Shown in Overlap mode');
    }
    const day = dayObservation();
    row(shadeName(), dayOpacity(), !!day,
        v => { layerOpacity.daylight = v; setOpacity(DAY_LAYER, v); },
        () => { layerOpacity.daylight = null; renderBands(); },
        day ? `${palette.shade.day ? 'Where the sun was up' : 'Where the sun was down'} at that moment. Double-click to reset` : 'Shown for a UTC time');
    const foot = document.createElement('div');
    foot.className = 'adjust-foot';
    foot.innerHTML = '<span>Double-click a slider to reset it</span><button type="button">Reset all</button>';
    foot.querySelector('button').addEventListener('click', () => {
        tabs.forEach(t => { t.opacity = null; });
        layerOpacity.overlap = layerOpacity.daylight = null;
        renderBands();
        scheduleAutosave();
    });
    card.appendChild(foot);
}

$('btn-layers').addEventListener('click', e => {
    e.stopPropagation();
    if (!cardOpen('layers')) renderLayersCard();
    setCard('layers', !cardOpen('layers'));
});
autoCloseCard('layers');

// ---- CENTRE ON THE RING (map bar) ----
// A UTC band is a ring around the point where the sun stood straight overhead; this turns the map
// there. A Local band has no single such point (every place has its own clock), so it stays off.

// The subsolar point, from the same sun model as the bands, so it is the exact centre of the ring.
function subsolarPoint(ms) {
    const sun = sunAt(ms);
    return { lat: sun.dec / D2R, lng: ((-sun.theta / D2R) % 360 + 540) % 360 - 180 };
}

function syncMapBarButtons() {
    const r = active.result;
    const btn = $('btn-center');
    btn.disabled = !(r && r.mode === 'utc');
    btn.title = !r ? 'Centre the map on the ring (once there is a band)'
              : r.mode === 'utc' ? 'Centre the map on the ring: where the sun stood straight overhead'
              : 'Only for UTC times: a Local band is not a single ring';
    $('btn-layers').disabled = !observations.length;
    $('btn-export').disabled = !observations.length;
}

$('btn-center').addEventListener('click', () => {
    const r = active.result;
    if (!r || r.mode !== 'utc') return;
    const s = subsolarPoint(r.baseEpochMs);
    map.flyTo({ center: [s.lng, s.lat], zoom: frameZoom(s.lat), bearing: 0, pitch: 0 });
});

// Turns the map to face a new band: the centre of its matching cells, averaged as 3D unit
// vectors so a band across the antimeridian or around a pole still gets a sensible centre.
// Each cell is weighted by its area (cos lat): grid cells shrink toward the poles, and an
// unweighted average would pull a ring's centre poleward.
function frameBand(grid) { frameCells(idx => grid[idx] < MATCH_TOL); }

// With two or more bands, the overlap is what matters: turn the map to its centre.
function frameOverlap() {
    frameCells(idx => observations.every(o => o.grid[idx] < MATCH_TOL));
}

function frameCells(inside) {
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < GRID.rows; i++) {
        const lat = (GRID.minLat + i * GRID.res) * Math.PI / 180;
        const cl = Math.cos(lat), sl = Math.sin(lat);
        for (let j = 0; j < GRID.cols; j++) {
            if (!inside(i * GRID.cols + j)) continue;
            const lon = (GRID.minLon + j * GRID.res) * Math.PI / 180;
            x += cl * cl * Math.cos(lon); y += cl * cl * Math.sin(lon); z += cl * sl;
        }
    }
    if (!x && !y && !z) return;
    const lon = Math.atan2(y, x) * 180 / Math.PI;
    const lat = Math.atan2(z, Math.hypot(x, y)) * 180 / Math.PI;
    map.flyTo({ center: [lon, lat], zoom: frameZoom(lat), bearing: 0, pitch: 0 });
}

function formatObsLabel(baseEpochMs, mode) {
    const dt = new Date(baseEpochMs);
    const p = pad2;
    return `${dt.getUTCFullYear()}-${p(dt.getUTCMonth() + 1)}-${p(dt.getUTCDate())} ` +
           `${p(dt.getUTCHours())}:${p(dt.getUTCMinutes())} ${mode === 'local' ? 'Local' : 'UTC'}`;
}

// number of cells that fall inside every band (the intersection); -1 when < 2 observations
function overlapCount() {
    if (observations.length < 2) return -1;
    const N = observations[0].grid.length;
    let c = 0;
    for (let idx = 0; idx < N; idx++) {
        let all = true;
        for (let k = 0; k < observations.length; k++) {
            if (!(observations[k].grid[idx] < MATCH_TOL)) { all = false; break; }
        }
        if (all) c++;
    }
    return c;
}

// ---- SHOW THIS / ALL BANDS ----

function syncShowToggle() {
    document.querySelectorAll('#show-toggle .toggle-btn').forEach(b =>
        b.classList.toggle('active-toggle', b.dataset.show === showMode));
}
document.querySelectorAll('#show-toggle .toggle-btn').forEach(b => b.addEventListener('click', () => {
    if (showMode === b.dataset.show) return;
    showMode = b.dataset.show;
    renderBands();
    scheduleAutosave();
}));

// ---- COORDINATE PIN (map bar, or Ctrl+V anywhere) ----
// One pin at a time, to see whether a roughly known place lies in the bands.

const RAD = 180 / Math.PI;
const validLatLng = (lat, lng) =>
    Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;

// "52.39, 13.06", "52.39° N, 13.06° E", "52°23'24"N 13°03'36"E", Web Mercator metres, and links
// from Google Maps, Apple, Bing, OpenStreetMap, Yandex or anything with lat=/lon=.
// After TracePoint's parser. Returns { lat, lng } or null.
function parseCoordinates(text) {
    const s = String(text || '').trim();
    if (!s || s.length > 2000) return null;

    if (/^https?:\/\//i.test(s)) {
        const known = parseCoordinateUrl(s);
        if (known !== undefined) return known;
        // Google: @ is the middle of the map view, !3d…!4d the place itself. In Street View
        // (@…,3a,…) the @ is where the camera stands.
        // With several places the view decides. Coordinates can also be what was searched for
        // ("/search/52.1,+13.2"), but only with the comma: "12+34" is any text.
        const view = s.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
        if (/^https?:\/\/([a-z0-9-]+\.)*google\.[a-z.]+\//i.test(s) && !/@-?[\d.]+,-?[\d.]+,3a\b/.test(s)) {
            const places = new Map([...s.replace(/%21/g, '!').matchAll(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g)].map(p => [p[0], p]));
            if (places.size === 1) { const [p] = places.values(); return validLatLng(+p[1], +p[2]); }
            let typed = '';
            try {
                if (!places.size) typed = decodeURIComponent((/\/maps\/(?:search|place)\/([^/?#]+)/.exec(s)?.[1] || '').replace(/\+/g, ' '));
            } catch {}   // a broken address
            const pair = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(typed);
            if (pair) return validLatLng(+pair[1], +pair[2]);
        }
        const m = view ||
                  s.match(/[?&](?:q|ll|query|center|viewpoint)=(-?\d+(?:\.\d+)?)(?:,|%2C)\s*(-?\d+(?:\.\d+)?)/i);
        return m ? validLatLng(+m[1], +m[2]) : null;
    }

    const merc = s.match(/^@?\s*([-+]?\d+(?:\.\d+)?)\s*[,;\s]\s*([-+]?\d+(?:\.\d+)?)$/);
    if (merc) {
        const x = +merc[1], y = +merc[2], R = 6378137, MAX = Math.PI * R;
        if (Math.max(Math.abs(x), Math.abs(y)) > 1000 && Math.abs(x) <= MAX && Math.abs(y) <= MAX) {
            return validLatLng(Math.atan(Math.sinh(y / R)) * RAD, x / R * RAD);
        }
    }

    // typographic quotes, degree look-alikes and minus signs (a "−74" must not turn into 74);
    // then the labels, remembering when longitude comes first
    const norm = s.replace(/[″“”]|''/g, '"').replace(/[′‘’]/g, "'").replace(/[º˚]/g, '°')
        .replace(/(^|[\s,;:=(])[−–]\s?(?=\d)/g, '$1-');
    const latAt = norm.search(/\blat/i), lngAt = norm.search(/\b(?:lon|lng)/i);
    const lngFirst = latAt >= 0 && lngAt >= 0 && lngAt < latAt;
    const bare = norm.replace(/\b(?:lat(?:itude)?|lon(?:g(?:itude)?)?|lng|coord(?:inate)?s?|gps|geo|location|position)\b["']?\s*[:=]?/gi, ' ');

    // The letters stand either before both numbers or after them: in "N 40.7 W 74.0" the W
    // belongs to the 74, not to the 40.7.
    const NUMBER = `([-+]?\\d+(?:\\.\\d+)?)\\s*°?\\s*(?:(\\d+(?:\\.\\d+)?)\\s*'\\s*)?(?:(\\d+(?:\\.\\d+)?)\\s*"\\s*)?`;
    const before = /^[^\d]*[NSEW]\s*[-+]?\d/i.test(bare);
    const PART = before ? new RegExp(`(?:(?<![A-Za-z])([NSEW])\\s*)?${NUMBER}`, 'gi')
                        : new RegExp(`()${NUMBER}([NSEW](?![A-Za-z]))?`, 'gi');
    // anything else in the text means it is not coordinates ("meeting 5 at 12", "10:30")
    if (!/^[\s,;|/()[\]{}"'@]*$/.test(bare.replace(PART, ' '))) return null;
    const parts = [];
    for (const m of bare.matchAll(PART)) {
        const [, pre, deg, min, sec, post] = m;
        if ((min && +min >= 60) || (sec && +sec >= 60)) return null;
        const hemi = (pre || post || '').toUpperCase();
        let v = Math.abs(+deg) + (min ? +min / 60 : 0) + (sec ? +sec / 3600 : 0);
        if (deg.startsWith('-') || hemi === 'S' || hemi === 'W') v = -v;
        parts.push({ v, hemi });
    }
    if (parts.length !== 2) return null;
    let [a, b] = parts;
    const axis = p => /[NS]/.test(p.hemi) ? 'lat' : p.hemi ? 'lng' : '';
    if (axis(a) && axis(a) === axis(b)) return null;   // two latitudes or two longitudes
    if (axis(a) === 'lng' || axis(b) === 'lat') [a, b] = [b, a];
    else if (!a.hemi && !b.hemi && lngFirst) [a, b] = [b, a];
    else if (!a.hemi && !b.hemi && Math.abs(a.v) > 90 && Math.abs(b.v) <= 90) [a, b] = [b, a];
    return validLatLng(a.v, b.v);
}

// A known map service is read by its own rules (Yandex writes longitude first); undefined means
// "not a known service", so the generic rules get their turn.
function parseCoordinateUrl(s) {
    let url;
    try { url = new URL(s); } catch { return null; }
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const q = url.searchParams, hash = new URLSearchParams(url.hash.slice(1));
    const NUM = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)';
    const pair = (text, sep = ',', lngFirst = false) => {
        const m = (text || '').match(new RegExp(`^\\s*(${NUM})\\s*${sep}\\s*(${NUM})\\s*$`));
        return m ? validLatLng(+m[lngFirst ? 2 : 1], +m[lngFirst ? 1 : 2]) : null;
    };
    if (host === 'maps.apple.com') return pair(q.get('coordinate') ?? q.get('ll') ?? q.get('q'));
    if (host === 'bing.com')       return pair(q.get('cp'), '~');
    if (/^yandex\.[a-z.]+$/.test(host)) return pair(q.get('ll'), ',', true);
    if (host === 'openstreetmap.org' || host === 'osm.org') {
        if (q.has('mlat') && q.has('mlon')) return pair(`${q.get('mlat')},${q.get('mlon')}`);
        const view = hash.get('map')?.split('/');
        return view?.length === 3 ? pair(`${view[1]},${view[2]}`) : null;
    }
    if (q.has('lat') && (q.has('lon') || q.has('lng'))) return pair(`${q.get('lat')},${q.get('lon') ?? q.get('lng')}`);
    return undefined;
}

// ---- SUN READOUT (map bar) ----
// For the selected shadow: how high the sun stood (from the height / shadow ratio) and the ring's
// radius, the distance from the point where the sun was straight overhead to the band.

function updateSunReadout() {
    const el = $('sun-readout');
    const r = active.result;
    if (!r) { el.hidden = true; return; }
    const alt = Math.atan2(r.h, r.s) * RAD;
    const radiusKm = Math.round((90 - alt) * 111.2 / 10) * 10;   // 1° of arc ≈ 111.2 km
    const parts = [
        ['<em>Sun </em>elevation', `${alt.toFixed(1)}°`, 'How high the sun stood above the horizon, from the height / shadow ratio'],
    ];
    // a Local band is not a single ring
    if (r.mode === 'utc') parts.push(['<em>Ring </em>radius', `${radiusKm.toLocaleString('en')} km`, 'Distance from the point where the sun stood straight overhead to the band']);
    el.innerHTML = parts.map(([k, v, t]) => `<span title="${t}"><i>${k}</i><b>${v}</b></span>`).join('');
    el.hidden = false;
}

let coordPin = null;

// Which shadows' bands cover a spot (nearest grid cell), as text for the pin.
function bandsAt(lat, lng) {
    if (lat < GRID.minLat || lat > GRID.maxLat) return 'Outside the calculated area (60°S to 85°N)';
    const idx = nearestRow(lat) * GRID.cols + nearestCol(lng);
    const withBand = tabs.filter(t => t.result);
    if (!withBand.length) return 'No band calculated yet';
    const inside = withBand.filter(t => t.result.grid[idx] < MATCH_TOL).map(t => `Shadow ${tabIndex(t)}`);
    if (!inside.length) return 'Outside every band';
    if (inside.length === withBand.length && withBand.length > 1) return 'Inside every band';
    return 'Inside the band of ' + inside.join(', ');
}

function pinHtml(lat, lng) {
    const c = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    return `<div class="tp-popup-header">Pinned location</div>` +
        `<div class="tp-popup-body"><span>${c}</span>` +
        `<button class="tp-copy-btn" data-action="copy-coords" data-coords="${c}" title="Copy coordinates">` +
        `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="9" height="9" rx="1"/><path d="M2 11V2h9"/></svg>` +
        `</button></div>` +
        `<div class="tp-popup-note" id="pin-note">${bandsAt(lat, lng)}</div>` +
        `<button class="tp-popup-link" data-action="remove-pin">Remove pin</button>`;
}

function pinLocation({ lat, lng }) {
    removePin();
    const el = document.createElement('div');
    el.className = 'coord-pin';
    const popup = new maplibregl.Popup({ className: 'tp-popup tp-popup-pin', offset: 14, maxWidth: 'none', focusAfterOpen: false }).setHTML(pinHtml(lat, lng));
    popup.on('open', refreshPinPopup);   // the bands may have changed while it was closed
    coordPin = new maplibregl.Marker({ element: el }).setLngLat([lng, lat]).setPopup(popup).addTo(map);
    const pin = coordPin;
    map.once('moveend', () => { if (coordPin === pin && !popup.isOpen()) pin.togglePopup(); });   // listens first, as above
    map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 4) });
}

function removePin() {
    if (coordPin) { coordPin.remove(); coordPin = null; }
}

// Only the text is replaced: setHTML moves the focus into an open popup, out of the field being
// typed in.
function refreshPinPopup() {
    const note = $('pin-note');
    if (!coordPin || !note) return;
    const { lat, lng } = coordPin.getLngLat();
    note.textContent = bandsAt(lat, lng);
}

document.addEventListener('click', e => {
    if (e.target.closest('[data-action="remove-pin"]')) removePin();
});

(() => {
    const input = $('coord-input');
    const PLACEHOLDER = input.placeholder;
    const tryPin = () => {
        const ll = parseCoordinates(input.value);
        if (!ll) {
            input.value = '';
            input.classList.add('search-input-error');
            input.placeholder = 'Not recognised · try 52.39, 13.06';
            return;
        }
        input.value = '';
        input.blur();
        pinLocation(ll);
    };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); tryPin(); } });
    input.addEventListener('paste', e => { if (e.clipboardData?.getData('text')) setTimeout(tryPin, 0); });
    input.addEventListener('input', () => { input.classList.remove('search-input-error'); input.placeholder = PLACEHOLDER; });
    input.addEventListener('blur', () => { input.classList.remove('search-input-error'); input.placeholder = PLACEHOLDER; });
})();

// ---- MAP RIGHT-CLICK: copy the coordinates, open the spot in other maps or in TracePoint ----
// After TracePoint's map menu. MapLibre fires 'contextmenu' only for a right-click without a drag
// (right-drag rotates). The links are plain hrefs: nothing is requested until one is clicked.

// The other services count zoom in 256 px tiles, MapLibre in 512 px: one level apart.
const CTX_LINKS = [
    ['Google Maps',   (la, ln, z) => `https://www.google.com/maps/search/?api=1&query=${la},${ln}`],
    ['Street View',   (la, ln, z) => `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${la},${ln}`],
    ['Google Earth',  (la, ln, z) => `https://earth.google.com/web/@${la},${ln},0a,2000d,35y,0h,0t,0r`],
    ['OpenStreetMap', (la, ln, z) => `https://www.openstreetmap.org/?mlat=${la}&mlon=${ln}#map=${z}/${la}/${ln}`],
];
const CTX_MORE_LINKS = [
    ['Apple Maps',  (la, ln, z) => `https://maps.apple.com/?ll=${la},${ln}&q=${la},${ln}&z=${z}`],
    ['Lookmap',     (la, ln, z) => `https://lookmap.skzk.dev/#c=${z - 1}/${la}/${ln}`],
    ['Bing Maps',   (la, ln, z) => `https://www.bing.com/maps?cp=${la}~${ln}&lvl=${z}&sp=point.${la}_${ln}_Pin`],
    ['Mapillary',   (la, ln, z) => `https://www.mapillary.com/app/?lat=${la}&lng=${ln}&z=${z - 1}`],
    ['Yandex Maps', (la, ln, z) => `https://yandex.com/maps/?ll=${ln},${la}&z=${z}&pt=${ln},${la}`],
];
// TracePoint, the sibling tool, opens a view from its URL hash (#lat,lng,zoom in MapLibre zoom).
// A shadow band narrows a search to a region; TracePoint pins the camera down inside it.
const TRACEPOINT_URL = 'https://kluter.github.io/TracePoint/';
const tracepointLink = (la, ln) => `${TRACEPOINT_URL}#${la},${ln},${Math.max(14, Math.round(map.getZoom())).toFixed(2)}`;

const ctxMenu = document.createElement('div');
ctxMenu.className = 'map-ctx-menu';
ctxMenu.style.display = 'none';
$('map-container').appendChild(ctxMenu);
// The submenu is an element of its own next to the menu (the menu clips what it contains)
const ctxSub = document.createElement('div');
ctxSub.className = 'map-ctx-menu map-ctx-sub';
ctxSub.style.display = 'none';
$('map-container').appendChild(ctxSub);
let ctxSubTimer = 0;

function hideCtxSub()  { clearTimeout(ctxSubTimer); ctxSub.style.display = 'none'; }
function hideCtxMenu() { ctxMenu.style.display = 'none'; hideCtxSub(); }
// Right of the menu, level with its "Open in…" row; left of it where the map ends
function showCtxSub(trigger) {
    clearTimeout(ctxSubTimer);
    const box = map.getContainer().getBoundingClientRect();
    const m = ctxMenu.getBoundingClientRect(), t = trigger.getBoundingClientRect();
    ctxSub.style.display = 'block';
    const w = ctxSub.offsetWidth, h = ctxSub.offsetHeight;
    const left = m.right - box.left + w > box.width ? m.left - box.left - w + 1 : m.right - box.left - 1;
    ctxSub.style.left = `${Math.max(0, left)}px`;
    ctxSub.style.top  = `${Math.max(0, Math.min(t.top - box.top, box.height - h))}px`;
}
// Leaving towards the submenu must not close it on the way
function leaveCtxSub() { clearTimeout(ctxSubTimer); ctxSubTimer = setTimeout(hideCtxSub, 250); }
ctxSub.addEventListener('mouseenter', () => clearTimeout(ctxSubTimer));
ctxSub.addEventListener('mouseleave', leaveCtxSub);

map.on('contextmenu', e => {
    e.preventDefault();
    stopSpin();   // the menu is for one spot, and the next turn would close it
    const at = e.lngLat.wrap();   // the 2D map repeats: 190° is -170°
    const la = at.lat.toFixed(6);
    const ln = at.lng.toFixed(6);
    const z  = Math.round(map.getZoom()) + 1;
    const add = (parent, tag, cls, text) => {
        const n = document.createElement(tag);
        n.className = cls;
        if (text) n.textContent = text;
        parent.appendChild(n);
        return n;
    };
    const link = (parent, text, href) => {
        const a = add(parent, 'a', 'map-ctx-item', text);
        a.href = href; a.target = '_blank'; a.rel = 'noopener';
        a.addEventListener('click', hideCtxMenu);
        return a;
    };

    ctxMenu.innerHTML = '';
    add(ctxMenu, 'div', 'map-ctx-head', `${la}, ${ln}`);
    const copy = add(ctxMenu, 'button', 'map-ctx-item', 'Copy coordinates');
    copy.type = 'button';
    copy.addEventListener('click', () => {
        hideCtxMenu();
        navigator.clipboard.writeText(`${la}, ${ln}`)
            .then(() => showToast('Coordinates copied.', 'success'))
            .catch(() => showToast('Could not copy to clipboard.'));
    });
    const tp = link(ctxMenu, 'Open in TracePoint', tracepointLink(la, ln));
    tp.classList.add('map-ctx-tracepoint');
    tp.title = 'Pin the camera position down with lines of sight, in the companion tool';
    tp.addEventListener('mouseenter', leaveCtxSub);

    add(ctxMenu, 'div', 'map-ctx-divider');
    CTX_LINKS.forEach(([label, url]) => link(ctxMenu, `Open in ${label}`, url(la, ln, z)).addEventListener('mouseenter', leaveCtxSub));

    const more = add(ctxMenu, 'button', 'map-ctx-item map-ctx-more', 'Open in…');
    more.type = 'button';
    more.setAttribute('aria-haspopup', 'true');
    more.addEventListener('mouseenter', () => showCtxSub(more));
    more.addEventListener('mouseleave', leaveCtxSub);
    more.addEventListener('click', () => { if (ctxSub.style.display === 'none') showCtxSub(more); else hideCtxSub(); });
    hideCtxSub();
    ctxSub.innerHTML = '';
    CTX_MORE_LINKS.forEach(([label, url]) => link(ctxSub, label, url(la, ln, z)));

    // at the click, flipped so it stays inside the map
    const box = map.getContainer().getBoundingClientRect();
    ctxMenu.style.display = 'block';
    const w = ctxMenu.offsetWidth, h = ctxMenu.offsetHeight;
    const x = e.point.x + w > box.width  ? e.point.x - w : e.point.x;
    const y = e.point.y + h > box.height ? e.point.y - h : e.point.y;
    ctxMenu.style.left = `${Math.max(0, x)}px`;
    ctxMenu.style.top  = `${Math.max(0, y)}px`;
});
map.on('movestart', hideCtxMenu);
map.on('click', hideCtxMenu);
document.addEventListener('mousedown', e => { if (!ctxMenu.contains(e.target) && !ctxSub.contains(e.target)) hideCtxMenu(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') hideCtxMenu(); });

// ---- EXPORT: the bands for Google Earth (KMZ) and GIS (GeoTIFF, GeoJSON) ----
// KMZ and GeoTIFF carry the bands as they look, painted straight from the 0.5° grid in plain
// latitude / longitude (equirectangular, what both formats expect); GeoJSON carries their outlines
// (contours.js). All three are written here, no library: a KMZ is a zip of doc.kml and PNGs, the
// GeoTIFF an uncompressed RGBA TIFF with the GeoTIFF tags for EPSG:4326.

const EQ_SCALE = 2;                                  // image pixels per grid cell
const EQ_W = GRID.cols * EQ_SCALE, EQ_H = GRID.rows * EQ_SCALE;
const EQ_NORTH = GRID.minLat + GRID.rows * GRID.res; // 85
const EQ_SOUTH = GRID.minLat;                        // -60

// Grid row / column for each export pixel: the nearest sample, as on the map.
const EQ_ROW_GI = Int32Array.from({ length: EQ_H }, (_, py) => nearestRow(EQ_NORTH - (py + 0.5) * GRID.res / EQ_SCALE));
const EQ_COL_GJ = Int32Array.from({ length: EQ_W }, (_, px) => nearestCol(GRID.minLon + (px + 0.5) * GRID.res / EQ_SCALE));

// A band (one grid) or the overlap (several), north up, in the map's colours.
function paintEquirect(grids) {
    const img = new ImageData(EQ_W, EQ_H);
    const d = img.data, n = grids.length;
    for (let py = 0; py < EQ_H; py++) {
        const base = EQ_ROW_GI[py] * GRID.cols;
        for (let px = 0; px < EQ_W; px++) {
            const idx = base + EQ_COL_GJ[px];
            let sum = 0, all = true;
            for (let k = 0; k < n; k++) {
                const v = grids[k][idx];
                if (!(v < MATCH_TOL)) { all = false; break; }
                sum += v;
            }
            if (!all) continue;
            putBand(d, (py * EQ_W + px) * 4, (sum / n) / MATCH_TOL);
        }
    }
    return img;
}

// The daylight of one UTC moment over the whole Earth, 0.5° per pixel.
function paintDaylightEquirect(ms) {
    const W = 720, H = 360, img = new ImageData(W, H), d = img.data, sun = sunAt(ms);
    for (let py = 0; py < H; py++) {
        const lat = 90 - (py + 0.5) * 0.5;
        for (let px = 0; px < W; px++) {
            const alt = Math.asin(sinSunAlt(sun, lat, -180 + (px + 0.5) * 0.5)) / D2R;
            putShade(d, (py * W + px) * 4, Math.min(1, Math.max(0, alt + 0.5)));
        }
    }
    return img;
}

// Layers over each other with their opacities ("over" compositing), as the map shows them.
function composite(layers) {
    const out = new ImageData(EQ_W, EQ_H), o = out.data;
    for (const { img, opacity } of layers) {
        const s = img.data;
        for (let p = 0; p < s.length; p += 4) {
            const a = s[p+3] / 255 * opacity;
            if (!a) continue;
            const b = o[p+3] / 255, outA = a + b * (1 - a);
            for (let c = 0; c < 3; c++) o[p+c] = Math.round((s[p+c] * a + o[p+c] * b * (1 - a)) / outA);
            o[p+3] = Math.round(outA * 255);
        }
    }
    return out;
}

// The layers to export, as on the map: each shadow's band, the overlap (Overlap mode, 2+ bands)
// and the daylight of the selected shadow (UTC only).
function exportLayers() {
    const list = [];
    tabs.forEach(t => {
        if (!t.result) return;
        list.push({ key: `shadow-${tabIndex(t)}`, name: `Shadow ${tabIndex(t)} · ${t.result.label}`,
            grids: [t.result.grid], opacity: bandOpacity(t), visible: showMode === 'all' || t === active });
    });
    if (observations.length >= 2) {
        list.push({ key: 'overlap', name: 'Overlap of all bands', grids: observations.map(o => o.grid),
            opacity: overlapOpacity(), visible: overlapShown() });
    }
    return list;
}

const imageDataToPng = img => new Promise((resolve, reject) => {
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    c.getContext('2d').putImageData(img, 0, 0);
    c.toBlob(b => b ? resolve(b) : reject(new Error('PNG')), 'image/png');
});

function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---- ZIP (stored, no compression: PNGs are compressed already) ----
const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
})();
function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}
// DOS date of every entry: 1980-01-01, the earliest valid one (0 is not a date, some tools object)
const ZIP_DATE = (0 << 9) | (1 << 5) | 1;
function makeZip(files) {   // files: [{ name, data: Uint8Array }]
    const enc = new TextEncoder(), parts = [], central = [];
    let offset = 0;
    for (const f of files) {
        const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
        const h = new DataView(new ArrayBuffer(30));
        h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);   // UTF-8 names
        h.setUint16(8, 0, true); h.setUint16(12, ZIP_DATE, true); h.setUint32(14, crc, true); h.setUint32(18, size, true); h.setUint32(22, size, true);
        h.setUint16(26, name.length, true);
        parts.push(new Uint8Array(h.buffer), name, f.data);
        const c = new DataView(new ArrayBuffer(46));
        c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
        c.setUint16(14, ZIP_DATE, true); c.setUint32(16, crc, true); c.setUint32(20, size, true); c.setUint32(24, size, true);
        c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
        central.push(new Uint8Array(c.buffer), name);
        offset += 30 + name.length + size;
    }
    const cdSize = central.reduce((s, p) => s + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/vnd.google-earth.kmz' });
}

// ---- KMZ: one image overlay per band, the overlap and the daylight, each with its opacity ----
async function exportKmz() {
    const layers = exportLayers();
    if (!layers.length) return showToast('No band to export yet.');
    const files = [], overlays = [];
    const kmlAlpha = v => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0') + 'ffffff';
    const box = (n, s) => `<LatLonBox><north>${n}</north><south>${s}</south><east>180</east><west>-180</west></LatLonBox>`;
    for (const l of layers) {
        const png = new Uint8Array(await (await imageDataToPng(paintEquirect(l.grids))).arrayBuffer());
        files.push({ name: `files/${l.key}.png`, data: png });
        overlays.push(`<GroundOverlay><name>${escHtml(l.name)}</name><visibility>${l.visible ? 1 : 0}</visibility>` +
            `<color>${kmlAlpha(l.opacity)}</color><Icon><href>files/${l.key}.png</href></Icon>${box(EQ_NORTH, EQ_SOUTH)}</GroundOverlay>`);
    }
    const day = dayObservation();
    if (day) {
        const png = new Uint8Array(await (await imageDataToPng(paintDaylightEquirect(day.baseEpochMs))).arrayBuffer());
        files.push({ name: 'files/daylight.png', data: png });
        overlays.push(`<GroundOverlay><name>${shadeName()} · ${escHtml(day.label)}</name><visibility>1</visibility>` +
            `<color>${kmlAlpha(dayOpacity())}</color><drawOrder>-1</drawOrder><Icon><href>files/daylight.png</href></Icon>${box(90, -90)}</GroundOverlay>`);
    }
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
<name>ShadowFinder Web · shadow bands</name>
<description>Where each shadow could fall at its capture time (sun-elevation match within ${Math.round(MATCH_TOL * 100)}%), 0.5° grid, 60°S to 85°N. Made with ShadowFinder Web, a browser port of Bellingcat's ShadowFinder.</description>
${overlays.join('\n')}
</Document></kml>`;
    files.unshift({ name: 'doc.kml', data: new TextEncoder().encode(kml) });
    downloadBlob(makeZip(files), `shadowfinder_bands_${exportStamp()}.kmz`);
    showToast('KMZ exported: open it in Google Earth.', 'success');
}

// ---- GeoTIFF: the bands as shown, composited, RGBA, EPSG:4326 ----
function makeGeoTiff(img, west, north, resDeg) {
    const W = img.width, H = img.height, pixels = img.data;
    // tag, type (3 SHORT, 4 LONG, 12 DOUBLE), values
    const entries = [
        [256, 4, [W]], [257, 4, [H]], [258, 3, [8, 8, 8, 8]], [259, 3, [1]], [262, 3, [2]],
        [273, 4, [0]],                     // StripOffsets, filled in below
        [277, 3, [4]], [278, 4, [H]], [279, 4, [pixels.length]], [284, 3, [1]],
        [338, 3, [2]],                     // ExtraSamples: unassociated alpha
        [339, 3, [1, 1, 1, 1]],
        [33550, 12, [resDeg, resDeg, 0]],                    // ModelPixelScale
        [33922, 12, [0, 0, 0, west, north, 0]],              // ModelTiepoint: pixel (0,0) → (west, north)
        [34735, 3, [1, 1, 0, 4,  1024, 0, 1, 2,  1025, 0, 1, 1,  2048, 0, 1, 4326,  2054, 0, 1, 9102]],   // GeoKeys: geographic, PixelIsArea, WGS 84, degrees
    ];
    const size = { 3: 2, 4: 4, 12: 8 };
    const ifdStart = 8, ifdSize = 2 + entries.length * 12 + 4;
    let extra = ifdStart + ifdSize;
    const extraOffsets = entries.map(([, type, vals]) => {
        const bytes = size[type] * vals.length;
        if (bytes <= 4) return null;
        const at = extra; extra += bytes + (bytes % 2);
        return at;
    });
    const dataStart = extra;
    entries.find(e => e[0] === 273)[2][0] = dataStart;
    const buf = new ArrayBuffer(dataStart + pixels.length), dv = new DataView(buf);
    dv.setUint16(0, 0x4949, true); dv.setUint16(2, 42, true); dv.setUint32(4, ifdStart, true);
    dv.setUint16(ifdStart, entries.length, true);
    const write = (at, type, vals) => vals.forEach((v, k) => {
        if (type === 3) dv.setUint16(at + k * 2, v, true);
        else if (type === 4) dv.setUint32(at + k * 4, v, true);
        else dv.setFloat64(at + k * 8, v, true);
    });
    entries.forEach(([tag, type, vals], i) => {
        const e = ifdStart + 2 + i * 12;
        dv.setUint16(e, tag, true); dv.setUint16(e + 2, type, true); dv.setUint32(e + 4, vals.length, true);
        if (extraOffsets[i] == null) write(e + 8, type, vals);
        else { dv.setUint32(e + 8, extraOffsets[i], true); write(extraOffsets[i], type, vals); }
    });
    dv.setUint32(ifdStart + 2 + entries.length * 12, 0, true);   // no next IFD
    new Uint8Array(buf, dataStart).set(pixels);
    return new Blob([buf], { type: 'image/tiff' });
}

function exportGeoTiff() {
    const layers = exportLayers().filter(l => l.visible);
    if (!layers.length) {
        return showToast(observations.length ? 'No band is shown: select a shadow that has one, or switch to Overlap.' : 'No band to export yet.');
    }
    const img = composite(layers.map(l => ({ img: paintEquirect(l.grids), opacity: l.opacity })));
    downloadBlob(makeGeoTiff(img, -180, EQ_NORTH, GRID.res / EQ_SCALE), `shadowfinder_bands_${exportStamp()}.tif`);
    showToast('GeoTIFF exported: the bands as shown, WGS 84 (EPSG:4326).', 'success');
}

// ---- GeoJSON: the outlines of each band and of the overlap ----
function exportGeoJson() {
    if (!observations.length) return showToast('No band to export yet.');
    const fc = bandsFeatureCollection(observations);
    // the observation features come in the order of `observations`, the tabs that have a band
    const withBand = tabs.filter(t => t.result);
    fc.features.forEach((f, k) => {
        if (f.properties.kind === 'observation' && withBand[k]) f.properties.shadow = `Shadow ${tabIndex(withBand[k])}`;
    });
    const blob = new Blob([JSON.stringify(fc)], { type: 'application/geo+json' });
    downloadBlob(blob, `shadowfinder_bands_${exportStamp()}.geojson`);
    showToast('GeoJSON exported: band outlines, WGS 84.', 'success');
}

function renderExportCard() {
    const card = $('export-card');
    card.innerHTML = '<div class="panel-title">Export the bands</div>';
    const entry = (label, ext, hint, run) => {
        const it = document.createElement('div');
        it.className = 'session-item export-item';
        it.innerHTML = `<span class="export-icon"><svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="1" x2="5" y2="8"/><polyline points="2,5.5 5,8.5 8,5.5"/></svg></span>` +
            `<span class="export-text"><b>${label}</b> <i>${ext}</i><small>${hint}</small></span>`;
        it.addEventListener('click', () => {
            setCard('export', false);
            setTimeout(() => run().catch?.(() => showToast('Export failed.')), 20);
        });
        card.appendChild(it);
    };
    entry('Google Earth', '.kmz', 'Each band, the overlap and the daylight as image overlays, as on the map', exportKmz);
    entry('GeoTIFF', '.tif', 'The bands as shown, one image for QGIS and other GIS', async () => exportGeoTiff());
    entry('GeoJSON', '.geojson', 'Outlines of each band and of the overlap', async () => exportGeoJson());
    const note = document.createElement('div');
    note.className = 'export-note';
    note.textContent = 'Covers 60°S to 85°N at 0.5°, the area the bands are calculated for. Opacity as set in Layers.';
    card.appendChild(note);
}

$('btn-export').addEventListener('click', e => {
    e.stopPropagation();
    if (!cardOpen('export')) renderExportCard();
    setCard('export', !cardOpen('export'));
});
autoCloseCard('export');

// ---- SESSION: import / export (photos optional) and autosave (as in TracePoint) ----
//
// A session file holds the shadows' inputs: points or typed height/length, capture time and zone,
// the photo's file name and the EXIF fields the app shows, photo adjustments and band opacity.
// Bands are recalculated on import, never stored. With "Include photos" each photo goes into the
// file unchanged (base64, EXIF and GPS included), so an import does not ask for it.
// The autosave keeps the same data in this browser (IndexedDB), photos as files next to it.

const SESSION_VERSION = 1;
const AUTOSAVE_KEY = 'sf-autosave', EXPORT_PHOTOS_KEY = 'sf-export-photos';
let autosaveOn = prefs.get(AUTOSAVE_KEY) !== '0';
let exportPhotos = prefs.get(EXPORT_PHOTOS_KEY) === '1';
let autosaveReady = false, autosaveOwner = false, autosaveTimer = 0, autosaveWarned = false;
let autosavePaused = false;        // the saved work could not be read: nothing is written over it
let autosaveBase = { live: '[]', saved: '[]' };   // the work this tab started from, here and in the store
let autosaveRestored = null;       // promise: the restore on start has finished

const finite = v => typeof v === 'number' && Number.isFinite(v);

// Only the EXIF fields the app reads, as plain values (dates are already text).
const EXIF_TIME_KEYS = ['DateTimeOriginal', 'CreateDate', 'OffsetTimeOriginal', 'OffsetTime', 'OffsetTimeDigitized'];
const EXIF_KEYS = [...EXIF_TIME_KEYS, 'Make', 'Model', 'LensModel', 'FocalLength', 'FNumber', 'ExposureTime', 'ISO',
    'ISOSpeedRatings', 'GPSLatitude', 'GPSLatitudeRef', 'GPSLongitude', 'GPSLongitudeRef'];
function exifToData(ex, keys = EXIF_KEYS) {
    if (!ex) return null;
    const o = {};
    for (const k of keys) {
        const v = ex[k];
        if (typeof v === 'string' || finite(v)) o[k] = v;
        else if (Array.isArray(v) && v.length <= 4 && v.every(finite)) o[k] = [...v];
    }
    return Object.keys(o).length ? o : null;
}
function exifFromData(o) {
    if (!o || typeof o !== 'object') return null;
    const ex = {};
    for (const k of EXIF_KEYS) {
        const v = o[k];
        if ((typeof v === 'string' && v.length < 200) || finite(v)) ex[k] = v;
        else if (Array.isArray(v) && v.length <= 4 && v.every(finite)) ex[k] = [...v];
    }
    return Object.keys(ex).length ? ex : null;
}

function tabToData(t) {
    return {
        name: `Shadow ${tabIndex(t)}`,
        imageFilename: t.fileName || t.pendingImage || null,
        points: t.points.map(p => ({ x: +p.x.toFixed(2), y: +p.y.toFixed(2) })),
        height: t.h, length: t.l,
        time: { ...t.dt }, mode: t.mode,
        exif: exifToData(t.exif),
        adjust: { ...t.adjust },
        opacity: t.opacity,
    };
}

const blobToDataURL = blob => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
});

// Without its photo, an exported shadow keeps only the EXIF times (they are its input), not the
// GPS position or the camera. The autosave, which stays in this browser, keeps them all.
async function tabToExport(t) {
    const data = tabToData(t);
    if (!(exportPhotos && t.imageFile)) data.exif = exifToData(t.exif, EXIF_TIME_KEYS);
    else {
        // (while it is still being decoded the tab has no name for it yet)
        data.image = { name: t.fileName || t.imageFile.name || t.pendingImage || 'photo', type: t.imageFile.type || 'image/jpeg', dataUrl: await blobToDataURL(t.imageFile) };
    }
    return data;
}

// The photo inside a session file, as a File; null when it is not a base64 image.
const IMAGE_DATA_URL = /^data:(image\/[a-z0-9.+-]+);base64,/i;
function embeddedImageFile(image) {
    if (!image || typeof image.dataUrl !== 'string') return null;
    const head = IMAGE_DATA_URL.exec(image.dataUrl.slice(0, 80));
    if (!head) return null;
    try {
        const bin = atob(image.dataUrl.slice(head[0].length));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const name = typeof image.name === 'string' && image.name ? image.name.slice(0, 255) : 'photo';
        return new File([bytes], name, { type: head[1].toLowerCase() });
    } catch { return null; }
}

// A tab from session data; every field is checked, anything odd is dropped.
function tabFromData(sd) {
    const t = newTab();
    if (Array.isArray(sd.points)) {
        // base, top, tip: after a damaged point the others would move up and mean something else
        const bad = sd.points.findIndex(p => !(p && finite(p.x) && finite(p.y)));
        t.points = sd.points.slice(0, bad < 0 ? 3 : Math.min(bad, 3)).map(p => ({ x: p.x, y: p.y }));
    }
    const num = v => {
        const text = finite(v) && v > 0 ? v.toLocaleString('en', { useGrouping: false, maximumFractionDigits: 20 }) : v;
        return typeof text === 'string' && text.length <= MAX_NUM && /^[\d.,]*$/.test(text) ? text : '';
    };
    t.h = num(sd.height); t.l = num(sd.length);
    if (sd.time && typeof sd.time === 'object') {
        SEGS.forEach(s => {
            const v = sd.time[s];
            if (typeof v === 'string' && new RegExp(`^\\d{0,${SEG_LEN[s]}}$`).test(v)) t.dt[s] = v;
        });
    }
    t.mode = sd.mode === 'local' ? 'local' : 'utc';
    t.exif = exifFromData(sd.exif);
    t.exifDt = readExifTime(t.exif);
    if (sd.adjust && typeof sd.adjust === 'object') {
        ['contrast', 'brightness', 'saturation'].forEach(k => {
            if (finite(sd.adjust[k])) t.adjust[k] = Math.min(200, Math.max(0, Math.round(sd.adjust[k])));
        });
        t.adjust.invert = sd.adjust.invert === true;
    }
    if (finite(sd.opacity)) t.opacity = Math.min(1, Math.max(0, sd.opacity));
    const name = typeof sd.imageFilename === 'string' && sd.imageFilename ? sd.imageFilename.slice(0, 255) : '';
    t.pendingImage = name;
    t.fileName = '';
    return t;
}

// Replaces the shadows with those of a session. images[i]: a File for shadow i, or null.
// uids (autosave only): the names the photos are stored under, so they are not stored again.
function applySession(list, images = [], activeIndex = 0, uids = []) {
    tabs.forEach(t => { cancelCalc(t); removeExifGps(t); });
    tabs = list.slice(0, MAX_OBS).map(tabFromData);
    if (!tabs.length) tabs = [newTab()];
    // the file is the tab's from the start, so an autosave while it is still decoding keeps it
    tabs.forEach((t, i) => { if (uids[i]) t.uid = uids[i]; if (images[i]) t.imageFile = images[i]; });
    active = tabs[Number.isInteger(activeIndex) && tabs[activeIndex] ? activeIndex : 0];
    syncObservations();
    loadTabIntoUI();
    renderBands();
    tabs.forEach((t, i) => {
        t.framed = t !== active;   // only the selected shadow turns the map
        if (images[i]) loadImage(images[i], t, null, { restore: true, stored: true });
        onInputChanged(t, { delay: 0, quiet: true });
    });
}

const tabHasWork = t => t.img || t.pendingImage || t.points.length || t.h || t.l || SEGS.some(s => t.dt[s]);
const hasWork = () => tabs.some(tabHasWork);

function downloadJSON(data, filename) {
    downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), filename);
}
const exportStamp = () => new Date().toISOString().slice(0, 16).replace('T', '_').replace(/:/g, '-');

async function exportShadows(list, filename, doneText) {
    if (!list.length) return showToast('Nothing to export yet.');
    let data;
    try {
        data = [];
        for (const t of list) data.push(await tabToExport(t));
        downloadJSON({ json_version: SESSION_VERSION, app: 'ShadowFinder Web', exported: new Date().toISOString(), show: showMode, shadows: data }, filename);
    } catch {
        return showToast(exportPhotos ? 'Export failed: the photos are too large for one file. Switch off "Include photos".' : 'Export failed.');
    }
    showToast(doneText + (exportPhotos && list.some(t => t.imageFile) ? ' Photos included.' : ''), 'success');
}
const exportThis = () => exportShadows([active], `shadowfinder_shadow-${tabIndex(active)}_${exportStamp()}.json`, 'Shadow exported.');
const exportAll  = () => exportShadows(tabs.filter(tabHasWork), `shadowfinder_${exportStamp()}.json`, 'Session exported.');

function importSession(file) {
    const reader = new FileReader();
    reader.onload = e => {
        let data;
        try { data = JSON.parse(e.target.result); } catch { return showToast('That is not a ShadowFinder session file.'); }
        const list = Array.isArray(data?.shadows) ? data.shadows.filter(sd => sd && typeof sd === 'object') : [];
        if (!list.length) return showToast('No shadows found in that file.');
        if ((hasWork() || tabs.some(t => t.loading)) && !confirm('Replace the current shadows with the ones in this file?')) return;
        if (data.show === 'one' || data.show === 'all') showMode = data.show;
        applySession(list, list.map(sd => embeddedImageFile(sd.image)));
        const n = Math.min(list.length, MAX_OBS);
        showToast(`${n} shadow${n > 1 ? 's' : ''} imported.` + (list.length > MAX_OBS ? ` Only the first ${MAX_OBS} were kept.` : ''), 'success');
        scheduleAutosave();
    };
    reader.onerror = () => showToast('That file could not be read.');
    reader.readAsText(file);
}
$('json-picker').addEventListener('change', e => {
    const f = e.target.files[0];
    if (f) importSession(f);
    e.target.value = '';
});

// ---- autosave (IndexedDB "shadowfinder": key "session" = the JSON, "img:<uid>" = each photo) ----
// Only one browser tab writes (the one holding the Web Lock), so two open tabs can't overwrite
// each other's photos. A second tab takes over once the first is closed; what was saved meanwhile
// is never simply written over (takeOverAutosave). As in TracePoint.

// A connection the browser closes later (site data cleared, storage trouble) is opened again on the
// next use. A first open that fails is not tried again: the restore never saw what is saved, so a
// later write could replace it.
let autosaveDb = null, autosaveDbOpen = null;   // the promise, and the database while it is open
let autosaveDbWorked = false;
function forgetAutosaveDb() { autosaveDb = autosaveDbOpen = null; }
function openAutosaveDb() {
    if (!autosaveDb) autosaveDb = new Promise((resolve, reject) => {
        const req = indexedDB.open('shadowfinder', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('autosave');
        req.onsuccess = () => {
            const db = autosaveDbOpen = req.result;
            db.onclose = forgetAutosaveDb;
            db.onversionchange = () => { db.close(); forgetAutosaveDb(); };
            autosaveDbWorked = true;
            resolve(db);
        };
        req.onerror = () => {
            if (autosaveDbWorked) forgetAutosaveDb();
            reject(req.error);
        };
    });
    return autosaveDb;
}
function autosaveTx(mode, fn) {
    const open = () => openAutosaveDb().then(db => db.transaction('autosave', mode));
    return open().catch(err => {
        if (err?.name !== 'InvalidStateError') throw err;
        forgetAutosaveDb();   // the connection was closed without a word
        return open();
    }).then(tx => new Promise((resolve, reject) => {
        const req = fn(tx.objectStore('autosave'));
        tx.oncomplete = () => resolve(req?.result);
        tx.onerror = tx.onabort = () => reject(tx.error);
    }));
}
function autosaveFailed() {
    if (autosaveWarned) return;
    autosaveWarned = true;
    showToast('Autosave failed: browser storage is full or blocked.');
}

function claimAutosave() {
    if (!navigator.locks) { autosaveOwner = true; return Promise.resolve(); }
    const hold = () => new Promise(() => {});
    return new Promise(resolve => {
        navigator.locks.request('shadowfinder-autosave', { ifAvailable: true }, lock => {
            if (!lock) { resolve(); return; }
            autosaveOwner = true; resolve();
            return hold();
        }).catch(() => { autosaveOwner = true; resolve(); });
    }).then(() => {
        if (autosaveOwner) return;
        // Another tab writes; take over once it is closed. Only a tab that is on screen waits: a
        // reload lets go of the lock for a moment, and a forgotten tab in the background must not
        // take it then.
        let waiting = null, held = false;   // waiting: cancels the request
        // (not at once: on a reload the page before may only be about to let go of the lock)
        setTimeout(() => {
            if (!held && autosaveOn) showToast('ShadowFinder is open in another tab. Autosave is paused here until that tab is closed.');
        }, 1000);
        const wait = () => {
            if (held || waiting || document.hidden) return;
            const ctrl = waiting = new AbortController();
            navigator.locks.request('shadowfinder-autosave', { signal: ctrl.signal }, async () => {
                held = true;
                // never end up saving nothing without a word
                await takeOverAutosave().catch(() => { pauseAutosave(); autosaveOwner = true; });
                return hold();
            }).catch(() => {}).finally(() => { if (waiting === ctrl) waiting = null; });
        };
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) { wait(); return; }
            if (waiting && !held) { waiting.abort(); waiting = null; }
        });
        wait();
    });
}

// What counts as work, as text to compare. Takes the stored shadows and tabToData (plus uid) alike;
// a new photo has a new uid.
function workPrint(shadows) {
    const points = s => Array.isArray(s.points) ? s.points : [];
    return JSON.stringify(shadows
        .filter(s => s && typeof s === 'object' &&
            (s.imageFilename || points(s).length || s.height || s.length || SEGS.some(k => s.time?.[k])))
        .map(s => [s.uid, s.imageFilename, points(s).map(p => [p?.x, p?.y]), s.height, s.length,
                   SEGS.map(k => s.time?.[k]), s.mode, s.opacity ?? null,
                   ['contrast', 'brightness', 'saturation', 'invert'].map(k => s.adjust?.[k])]));
}
const liveWorkPrint = () => workPrint(tabs.map(t => ({ ...tabToData(t), uid: t.uid })));

// This tab holds the lock now. Until autosaveOwner is set nothing is written. The other tab may have
// saved newer work since this one opened:
// - the saved copy is as this tab found it: this tab goes on and saves its own changes
// - nothing was changed here: the newer saved work is loaded
// - both have changed, or the saved work is gone: the user decides
async function takeOverAutosave() {
    await autosaveRestored;
    while (tabs.some(t => t.loading)) await new Promise(r => setTimeout(r, 50));   // a photo counts as a change
    const own = () => { autosaveOwner = true; if (sessionMenuOpen()) renderSessionMenu(); };
    if (!autosaveOn || autosavePaused) { own(); return; }   // nothing is written in either case
    const readJson = async () => (await autosaveTx('readonly', store => store.get('session'))) ?? null;
    let json, saved;
    try {
        json = await readJson();
        saved = json == null ? '[]' : workPrint(sessionShadows(json).list);
    } catch { pauseAutosave(); own(); return; }

    const live = liveWorkPrint();
    if (saved !== autosaveBase.saved && saved !== live) {
        const unasked = live === '[]' || (live === autosaveBase.live && saved !== '[]');
        if (unasked || await askWhichVersion(saved === '[]') === 'saved') {
            let next = null;
            try {
                // another copy than the one it was about (switched off and on meanwhile): look again
                if (autosaveOn && await readJson() !== json) return takeOverAutosave();
                next = json == null ? null : await readSaved(json);
            } catch { pauseAutosave(); own(); return; }   // never write over what cannot be read
            if (!autosaveOn) { own(); return; }
            // worked on while it was being read: look again
            if (unasked && (liveWorkPrint() !== live || tabs.some(t => t.loading))) return takeOverAutosave();
            if (next) {
                if (!showSaved(next)) { own(); return; }
            } else resetWorkspace();
            own();
            scheduleAutosave();
            showToast(next ? 'The other tab was closed or reloaded. Its saved work is loaded here, and autosave goes on in this tab.'
                           : 'This tab is empty now, and autosave goes on here.', 'success');
            return;
        }
    }
    own();
    autosaveAgain();
}

// Resolves with 'mine' or 'saved'. There is no way around an answer: until then nothing is written,
// and the saved copy stays as it is, also when the tab is closed instead.
function askWhichVersion(savedIsEmpty) {
    $('version-text').textContent = savedIsEmpty
        ? "The other ShadowFinder tab was closed or reloaded. Its saved copy is empty now, but this tab still shows work. Keeping this tab's work saves it again."
        : "The other ShadowFinder tab was closed or reloaded. It saved changes of its own, and this tab has changes too. Only one version can be kept. To have both, export this tab's work first.";
    $('btn-version-saved').textContent = savedIsEmpty ? 'Discard it' : 'Load the saved one';
    $('version-modal').style.display = 'flex';
    $('btn-version-mine').focus();
    return new Promise(resolve => {
        const answer = which => { $('version-modal').style.display = 'none'; resolve(which); };
        $('btn-version-mine').onclick = () => answer('mine');
        $('btn-version-saved').onclick = () => answer('saved');
        $('btn-version-export').onclick = exportAll;
    });
}
// Shortcuts, pasting and dropping stay out of the page behind the question
(() => {
    const modal = $('version-modal');
    ['keydown', 'paste', 'drop'].forEach(type => window.addEventListener(type, e => {
        if (modal.style.display === 'none') return;
        e.stopPropagation();
        if (type !== 'keydown') { e.preventDefault(); return; }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); return; }
        if (e.key !== 'Tab') return;
        e.preventDefault();   // Tab goes round the buttons
        const list = [...modal.querySelectorAll('button')], at = list.indexOf(document.activeElement);
        list[(at + (e.shiftKey ? -1 : 1) + list.length) % list.length].focus();
    }, true));
})();

const PAUSED_NOTE = 'Your saved work could not be read. Autosave is paused so it is not overwritten. Export any new work (Ctrl+S), then reload to try again.';

// Saved work that cannot be read or restored is kept, never deleted: nothing is written over it.
function pauseAutosave() {
    autosavePaused = true;
    clearTimeout(autosaveTimer);
    autosaveTimer = 0;
    if (sessionMenuOpen()) renderSessionMenu();
    showToast(PAUSED_NOTE);
}

const autosaveWrites = () => autosaveOn && autosaveReady && autosaveOwner && !autosavePaused;

// Saves shortly after the last change, and every 2 s while the changes go on without a pause.
let autosaveSince = 0;     // when the first change still waiting for its save was made
let autosaveRunning = 0;   // saves begun but not finished
function scheduleAutosave() {
    if (!autosaveWrites()) return;
    const now = performance.now();
    if (!autosaveTimer) autosaveSince = now;
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(autosaveWrite, Math.max(0, Math.min(400, autosaveSince + 2000 - now)));
}

// The session as stored, or null when there is nothing to keep.
function autosaveJson() {
    return hasWork()
        ? JSON.stringify({ json_version: SESSION_VERSION, active: tabs.indexOf(active), show: showMode,
                           shadows: tabs.map(t => ({ ...tabToData(t), uid: t.uid })) })
        : null;
}

function autosaveWrite() {
    clearTimeout(autosaveTimer);
    autosaveTimer = 0;
    if (!autosaveWrites()) return;
    const json = autosaveJson();
    // (a tab still waiting for its photo keeps a stored one that could not be read this time)
    const keep = new Set(tabs.filter(t => t.imageFile || t.pendingImage).map(t => 'img:' + t.uid));
    let have = new Set(), freed = false;
    autosaveRunning++;
    autosaveTx('readwrite', store => {
        if (json) store.put(json, 'session'); else store.delete('session');
        store.getAllKeys().onsuccess = e => {
            have = new Set(e.target.result);
            have.forEach(k => { if (k !== 'session' && !keep.has(k)) { store.delete(k); freed = true; } });
        };
    }).finally(() => { autosaveRunning--; }).then(() => {
        autosaveWarned = false;   // it works (again): a later failure is worth a new message
        if (freed) tabs.forEach(t => { t.photoSaveFailed = false; });   // there is room again: try once more
        // each photo in a write of its own: one that does not fit would take the session down with it
        tabs.forEach(t => { if (!have.has('img:' + t.uid) && !t.photoSaveFailed) autosavePutPhoto(t); });
    }).catch(autosaveFailed);
}

// One that failed is not tried again with every edit, only once there may be room for it.
function autosavePutPhoto(t) {
    if (!autosaveWrites() || !t.imageFile || !tabs.includes(t)) return;
    // both now: the write starts later, and by then another photo may have taken its place
    const file = t.imageFile, key = 'img:' + t.uid;
    autosaveTx('readwrite', store => { store.put(file, key); }).catch(() => {
        if (t.imageFile !== file || t.photoSaveFailed || !tabs.includes(t)) return;
        t.photoSaveFailed = true;
        showToast(`The photo of shadow ${tabIndex(t)} could not be autosaved: browser storage may be full. Its points and time are saved separately. Keep the photo file.`);
    });
}

// A change still waiting for its save, or in one still running, is saved when the page is hidden,
// reloaded or closed.
// A closing page drops unfinished transactions, so the session goes first, in one of its own that
// is committed at once; the full save (which also looks after the photos) follows if it can.
function flushAutosave() {
    if (!(autosaveTimer || autosaveRunning) || !autosaveWrites()) return;
    try {
        const tx = autosaveDbOpen.transaction('autosave', 'readwrite'), json = autosaveJson();
        if (json) tx.objectStore('autosave').put(json, 'session'); else tx.objectStore('autosave').delete('session');
        tx.commit?.();
    } catch {}   // the full save below reports a failure
    autosaveWrite();
}
document.addEventListener('visibilitychange', () => { if (document.hidden) flushAutosave(); });
window.addEventListener('pagehide', flushAutosave);

// Resolves to whether it worked; then there is nothing left to protect either.
function autosaveClearStore() {
    clearTimeout(autosaveTimer);
    autosaveTimer = 0;
    return autosaveTx('readwrite', store => { store.clear(); }).then(() => {
        autosavePaused = false;
        if (sessionMenuOpen()) renderSessionMenu();
        return true;
    }, () => false);
}

async function autosaveRestore() {
    await claimAutosave();
    if (!autosaveOn) { if (autosaveOwner) await autosaveClearStore(); autosaveReady = true; return; }
    try { await openAutosaveDb(); }
    catch { autosaveReady = true; return; }   // no IndexedDB here: work without autosave (nothing can be written either)
    let saved = null, started = [];
    try {
        const json = await autosaveTx('readonly', store => store.get('session'));
        if (json != null) saved = await readSaved(json);
    } catch { pauseAutosave(); }   // there, but not readable: the next save would replace it
    if (saved) {
        // what was begun while the saved session was still being read
        started = tabs.filter(t => t.loading || tabHasWork(t));
        showSaved(saved);
    }
    if (started.length) keepStarted(started);
    autosaveReady = true;
    scheduleAutosave();   // anything done before it was ready
}

// The shadows in a stored session, with the session itself; throws when it is not one.
function sessionShadows(json) {
    const data = JSON.parse(json);
    const list = (Array.isArray(data?.shadows) ? data.shadows : []).filter(sd => sd && typeof sd === 'object');
    if (!list.length) throw new Error('empty');
    return { data, list };
}

// Reads all a stored session needs before anything on screen changes.
async function readSaved(json) {
    const { data, list } = sessionShadows(json), images = [], uids = [];
    for (const sd of list.slice(0, MAX_OBS)) {
        const uid = typeof sd.uid === 'string' ? sd.uid : '';
        // a photo that cannot be read costs only that photo: its tab asks for it
        const f = uid ? await autosaveTx('readonly', store => store.get('img:' + uid)).catch(() => null) : null;
        images.push(f instanceof Blob ? new File([f], f.name || sd.imageFilename || 'photo', { type: f.type }) : null);
        uids.push(uid);
    }
    return { data, list, images, uids };
}

// Shows it. If that fails, for whatever reason, the saved copy is kept and autosave pauses: deleting
// it would turn an error in here into lost work. Returns whether it worked.
function showSaved({ data, list, images, uids }) {
    try {
        if (data.show === 'one' || data.show === 'all') showMode = data.show;
        applySession(list, images, data.active, uids);
        autosaveBase = { live: liveWorkPrint(), saved: workPrint(list) };
        return true;
    } catch (err) {
        console.error('ShadowFinder: the saved work could not be restored.', err);
        pauseAutosave();
        resetWorkspace();
        return false;
    }
}

// Puts shadows begun before the restore next to the restored ones, as far as there is room.
function keepStarted(started) {
    started = started.filter(t => !tabs.includes(t));
    const kept = started.slice(0, MAX_OBS - tabs.length);
    if (kept.length) {
        tabs.push(...kept);
        syncObservations();
        switchTab(kept[0]);
        kept.forEach(t => onInputChanged(t, { delay: 0, quiet: true }));
    }
    if (kept.length < started.length) {
        showToast('Your saved session came back and uses all three shadows, so what you just added was left out. Close one (×) and add it again.');
    }
}

function setAutosave(on) {
    autosaveOn = on;
    prefs.set(AUTOSAVE_KEY, on ? '1' : '0');
    if (on) {
        autosaveAgain();
        if (autosavePaused) showToast(PAUSED_NOTE);
        else showToast(autosaveOwner ? 'Autosave on: your work is kept in this browser.'
            : 'Autosave on. The other ShadowFinder tab saves its work; this tab saves once that one is closed.', 'success');
        return;
    }
    autosaveClearStore().then(ok => {
        if (autosaveOn) { autosaveWrite(); return; }   // switched on again meanwhile
        if (ok) showToast('Autosave off: the saved copy was deleted.', 'success');
        else showToast('Autosave off, but the saved copy could not be deleted. Clear this site\'s data in the browser.');
    });
}
function autosaveAgain() {
    autosaveWarned = false;
    tabs.forEach(t => { t.photoSaveFailed = false; });
    autosaveWrite();
}
// Switched in another browser tab: the tab that saves has to follow, or it would save it all again.
window.addEventListener('storage', e => {
    if (e.key !== AUTOSAVE_KEY) return;
    const on = e.newValue !== '0';
    if (on === autosaveOn) return;
    autosaveOn = on;
    if (on) autosaveAgain();
    // (paused here: the saved work was given up in the other tab, which ends the pause)
    else if (autosaveOwner || autosavePaused) autosaveClearStore().then(() => { if (autosaveOn) autosaveWrite(); });
    if (sessionMenuOpen()) renderSessionMenu();
});

// Back to one empty shadow and the view of a fresh start.
function resetWorkspace() {
    tabs.forEach(t => { cancelCalc(t); removeExifGps(t); });
    tabs = [newTab()];
    active = tabs[0];
    showMode = 'all';
    layerOpacity.overlap = layerOpacity.daylight = null;
    syncObservations();
    renderBands();
    loadTabIntoUI();
}

function clearSaved() {
    if (!autosaveOwner) return showToast('ShadowFinder is open in another tab: clear the saved session there.');
    if (!confirm((autosavePaused ? 'Your saved work could not be read. Clear deletes it for good.\n\n' : '') +
                 'Delete the saved session and start empty? This cannot be undone.')) return;
    autosaveClearStore().then(ok => {
        if (!ok) return showToast('The saved session could not be deleted.');
        resetWorkspace();
        autosaveWrite();   // a save that was still running may have put something back
        showToast('Saved session cleared.', 'success');
    });
}

// ---- the session menu (☰ at the right end of the input bar) ----

const sessionMenuOpen = () => $('session-menu').style.display !== 'none';
function renderSessionMenu() {
    const menu = $('session-menu');
    menu.innerHTML = '';
    const close = () => openSessionMenu(false);
    const section = title => { const s = document.createElement('div'); s.className = 'panel-title'; s.textContent = title; menu.appendChild(s); };
    const arrow = up => `<span class="export-icon"><svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${
        up ? '<line x1="5" y1="9" x2="5" y2="2"/><polyline points="2,4.5 5,1.5 8,4.5"/>' : '<line x1="5" y1="1" x2="5" y2="8"/><polyline points="2,5.5 5,8.5 8,5.5"/>'}</svg></span>`;
    const entry = (html, title, enabled, action) => {
        const it = document.createElement('div');
        it.className = 'session-item' + (enabled ? '' : ' disabled');
        it.setAttribute('role', 'menuitem');
        it.innerHTML = html;
        it.title = title;
        if (enabled) it.addEventListener('click', () => { close(); action(); });
        menu.appendChild(it);
    };
    const switchRow = (label, title, checked, onChange, extra = '') => {
        const r = document.createElement('div');
        r.className = 'session-switch';
        r.title = title;
        const id = 'sw-' + label.toLowerCase().replace(/\W+/g, '-');
        r.innerHTML = `<label for="${id}">${label}</label><span class="session-row-end">${extra}<input type="checkbox" id="${id}" class="adjust-switch" role="switch" ${checked ? 'checked' : ''}></span>`;
        r.querySelector('input').addEventListener('change', e => onChange(e.target.checked));
        menu.appendChild(r);
        return r;
    };

    section('File');
    entry(`${arrow(true)} Import…`, 'Open a ShadowFinder session file (.json)', true, () => $('json-picker').click());
    entry(`${arrow(false)} Export this shadow`, 'Save the selected shadow: its points or typed values, its time and settings', tabHasWork(active), exportThis);
    entry(`${arrow(false)} Export all`, 'Save every shadow as one file', tabs.some(tabHasWork), exportAll);
    switchRow('Include photos', 'Store each photo inside the exported file, unchanged, with its EXIF and GPS, so an import restores it without asking. The file gets about a third bigger than the photos. Off: the file has no GPS position or camera data.',
        exportPhotos, on => { exportPhotos = on; prefs.set(EXPORT_PHOTOS_KEY, on ? '1' : '0'); renderSessionMenu(); });
    if (exportPhotos) {
        const n = document.createElement('div');
        n.className = 'session-note';
        n.textContent = 'Photos go into the file with their GPS data; it gets much bigger.';
        menu.appendChild(n);
    }

    section('This browser');
    const row = switchRow('Autosave', 'Keep the work in this browser so a refresh does not lose it. Off deletes the saved copy.',
        autosaveOn, on => { setAutosave(on); renderSessionMenu(); },
        `<button type="button" class="btn-clear-saved" ${autosaveOn && autosaveOwner && (hasWork() || autosavePaused) ? '' : 'disabled'} title="Delete the saved session and start empty">Clear</button>`);
    row.querySelector('button').addEventListener('click', () => { close(); clearSaved(); });

    section('Demo');
    entry('Patriot, Germany', 'Load the demo photo; mark the teal box and its shadow', true, loadDemo);
}

function openSessionMenu(show) {
    if (show) renderSessionMenu();
    $('session-menu').style.display = show ? 'block' : 'none';
    $('btn-session').setAttribute('aria-expanded', String(show));
}
$('btn-session').addEventListener('click', e => { e.stopPropagation(); openSessionMenu($('session-menu').style.display === 'none'); });
document.addEventListener('click', e => { if (!$('session-wrap').contains(e.target)) openSessionMenu(false); });
document.addEventListener('keydown', e => {
    if (e.key === 'Escape') openSessionMenu(false);
    // Ctrl+S saves everything, as in TracePoint
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (!e.repeat) exportAll(); }
});

// ---- HELP ----

$('btn-help').addEventListener('click', () => {
    const card = $('help-card');
    card.style.display = card.style.display === 'none' ? 'block' : 'none';
});
$('btn-help-close').addEventListener('click', () => { $('help-card').style.display = 'none'; });

// ---- DIVIDER between photo and map (as in TracePoint) ----
// Drag the handle to resize, double-click for 50/50, arrow keys when it has focus (Shift: 10%).
// The photo side's share is a percentage in --split on #app, so it scales with the window. Each
// side keeps its minimum width: minA for the photo side (below ~560 px the shadow tabs get cut),
// minB for the map (its bars fit down to ~420 px). The share is remembered; folding the photo
// side away is not, since the input lives there and a page loading without it would look broken.
// The canvas follows through its ResizeObserver, the map through MapLibre's own.

function makeSplitter(handle, box, { cssVar, key, minA = 560, minB = 420, start = 50, enabled = () => true }) {
    let pct = start;
    const size  = () => box.clientWidth || 1;
    const clamp = p => {
        const lo = minA / size() * 100, hi = 100 - minB / size() * 100;
        // a window too narrow for both minimums splits in their proportion
        if (lo > hi) return minA / (minA + minB) * 100;
        return Math.max(lo, Math.min(hi, p));
    };
    function set(p, save) {
        pct = clamp(p);
        box.style.setProperty(cssVar, `${pct.toFixed(2)}%`);
        handle.setAttribute('aria-valuenow', Math.round(pct));
        if (save) prefs.set(key, pct.toFixed(2));
    }

    handle.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest('button') || !enabled()) return;
        handle.setPointerCapture(e.pointerId);
        handle.classList.add('dragging');
        document.body.classList.add('pane-resizing');
        e.preventDefault();
        handle.focus();
    });
    handle.addEventListener('pointermove', e => {
        if (!handle.classList.contains('dragging')) return;
        const r = box.getBoundingClientRect();
        set((e.clientX - r.left) / r.width * 100, false);
    });
    const end = () => {
        if (!handle.classList.contains('dragging')) return;
        handle.classList.remove('dragging');
        document.body.classList.remove('pane-resizing');
        set(pct, true);
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    handle.addEventListener('dblclick', e => { if (!e.target.closest('button') && enabled()) set(start, true); });
    handle.addEventListener('keydown', e => {
        if (e.target !== handle || !enabled()) return;
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        set(pct + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 10 : 1), true);
    });
    window.addEventListener('resize', () => set(pct, false));   // the pixel minimums follow the window

    const saved = parseFloat(prefs.get(key));
    set(Number.isFinite(saved) ? saved : start, false);
}

(() => {
    const app = $('app'), btn = $('btn-pane-collapse');
    const collapsed = () => app.classList.contains('photo-collapsed');
    makeSplitter($('pane-splitter'), app, { cssVar: '--split', key: 'sf-split', minA: 560, minB: 420, enabled: () => !collapsed() });
    btn.addEventListener('click', () => {
        const on = app.classList.toggle('photo-collapsed');
        const label = on ? 'Show the photo side' : 'Hide the photo side';
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.blur();
    });
})();

// ---- START ----

loadTabIntoUI();
autosaveRestored = autosaveRestore();
autosaveRestored.then(startIdleSpin);   // spins only when nothing was restored

// Until the first band, the map shows the day and night of this moment; the terminator moves
// 0.25° a minute, so a repaint each minute keeps it current (renderBands repaints only then).
// In a background tab the browser slows or freezes timers, so coming back to the tab repaints at
// once instead of waiting for the next tick.
const refreshLiveDay = () => { if (!observations.length && !document.hidden) renderBands(); };
renderBands();
setInterval(refreshLiveDay, 60000);
document.addEventListener('visibilitychange', refreshLiveDay);
window.addEventListener('pageshow', refreshLiveDay);   // restored from the back/forward cache
