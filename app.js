(function () {
  'use strict';

  var cfg = window.ZYPP_CONFIG || {};
  var API_URL = String(cfg.API_URL || '').trim();
  var DEFAULT_TECHS = ['Irfan', 'Karan', 'Vivek', 'Narendar', 'Anas', 'Nitesh', 'Mohd Ajmal'];
  var DEFAULT_EXEC = 'Afzal Husain Ansari';

  var LS_DEVICE = 'zypp_device_id_v1';
  var LS_TOKEN = 'zypp_token_v1';
  var LS_DONE_BY = 'zypp_done_by_v1';
  var LS_CATALOG = 'zypp_catalog_v2';
  var ALLOW_LEGACY_BIN = cfg.ALLOW_LEGACY_BIN === true;

  var state = {
    screen: 'start',
    pendingBin: null,
    currentPart: null,
    partLoading: false,
    openJobs: [],
    mostRecentJob: null,
    technicians: DEFAULT_TECHS.slice(),
    hub: 'Okhla',
    executive: DEFAULT_EXEC,
    doneBy: localStorage.getItem(LS_DONE_BY) || DEFAULT_EXEC,
    token: localStorage.getItem(LS_TOKEN) || '',
    deviceId: getOrCreateDeviceId(),
    catalogMap: loadCatalogMap(),
    catalogLoaded: false,
    startError: '',
    startInput: '',
    pinInput: '',
    pinWhoMode: 'exec',
    pinOtherName: '',
    pinError: '',
    pinBusy: false,
    checkoutForm: null,
    checkoutDone: null,
    checkinForm: null,
    checkinDone: null,
    historyState: {
      days: 1,
      search: '',
      jobId: '',
      bin: '',
      entries: [],
      hasMore: false,
      loading: false,
      error: '',
      backScreen: 'start'
    },
    endJobTarget: null,
    endJobRequestId: '',
    endJobError: '',
    endJobBusy: false,
    scannerActive: false,
    scannerInstance: null,
    apiUnreachable: false
  };

  var screenRoot = document.getElementById('screen-container');
  var sheetRoot = document.getElementById('sheet-root');
  var scannerRoot = document.getElementById('scanner-root');
  var connBanner = document.getElementById('conn-banner');
  var headerHomeBtn = document.getElementById('header-home-btn');
  var headerOperatorEl = document.getElementById('header-operator');
  var toastRoot = document.getElementById('toast-root');
  var toastTimer = null;

  function getOrCreateDeviceId() {
    var existing = localStorage.getItem(LS_DEVICE);
    if (existing) return existing;
    var id = generateUuid();
    localStorage.setItem(LS_DEVICE, id);
    return id;
  }

  function generateUuid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      var v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function loadCatalogMap() {
    try {
      var raw = localStorage.getItem(LS_CATALOG);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch (ignore) {}
    return {};
  }

  function saveCatalogMap(partsList) {
    if (!Array.isArray(partsList)) return;
    var map = {};
    for (var i = 0; i < partsList.length; i++) {
      var p = partsList[i];
      if (p && p.location_code) {
        map[p.location_code] = p;
      }
    }
    state.catalogMap = map;
    state.catalogLoaded = true;
    try {
      localStorage.setItem(LS_CATALOG, JSON.stringify(map));
    } catch (ignore) {}
  }

  function updateCachedPart(part) {
    if (!part || !part.location_code) return;
    state.catalogMap[part.location_code] = part;
    try {
      localStorage.setItem(LS_CATALOG, JSON.stringify(state.catalogMap));
    } catch (ignore) {}
  }

  function normalizeLocation(raw) {
    var code = String(raw || '').trim().toUpperCase();
    if (!code) return '';
    var keys = Object.keys(state.catalogMap);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toUpperCase() === code) return keys[i];
    }
    return code;
  }

  function extractLocationFromScan(text) {
    var s = String(text || '').trim();
    if (!s) return '';
    try {
      if (s.indexOf('http://') === 0 || s.indexOf('https://') === 0) {
        var u = new URL(s);
        var loc = u.searchParams.get('loc');
        if (loc) return normalizeLocation(loc);
        if (ALLOW_LEGACY_BIN && u.searchParams.get('bin')) return normalizeLocation(u.searchParams.get('bin'));
      }
    } catch (ignore) {}
    var locMatch = s.match(/[?&]loc=([^&\s]+)/i);
    if (locMatch && locMatch[1]) return normalizeLocation(decodeURIComponent(locMatch[1]));
    if (ALLOW_LEGACY_BIN) {
      var binMatch = s.match(/[?&]bin=([^&\s]+)/i);
      if (binMatch && binMatch[1]) return normalizeLocation(decodeURIComponent(binMatch[1]));
    }
    return normalizeLocation(s);
  }

  function locationNoticeHtml(part) {
    var also = String(part.also_stocked_at || '').trim();
    if (also) {
      return '<p class="also-stocked">Also stocked at ' + escapeHtml(also.split(/\s+/).join(', ')) + '</p>';
    }
    var same = String(part.same_name_locations || '').trim();
    if (same) {
      return '<p class="same-name-warn">⚠ Same name at ' + escapeHtml(same.split(/\s+/).join(', ')) + ' – check Ref Code</p>';
    }
    return '';
  }

  function seedEmbeddedCatalog() {
    var list = window.ZYPP_LOCATIONS;
    if (!Array.isArray(list)) return;
    var map = {};
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!p || !p.location_code) continue;
      map[p.location_code] = {
        location_code: p.location_code,
        part_name: p.part_name,
        product: p.product,
        part_id: String(p.part_id),
        ref_code: p.ref_code,
        same_name_locations: p.same_name_locations || '',
        also_stocked_at: p.also_stocked_at || '',
        stock: 0,
        active: true,
        updated_at: ''
      };
    }
    var cached = state.catalogMap || {};
    var cachedKeys = Object.keys(cached);
    if (!cachedKeys.length) {
      state.catalogMap = map;
      return;
    }
    cachedKeys.forEach(function (key) {
      if (map[key]) {
        map[key] = Object.assign({}, map[key], cached[key]);
      }
    });
    state.catalogMap = map;
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isConnected() {
    return Boolean(API_URL);
  }

  function showToast(msg) {
    if (!msg) return;
    toastRoot.textContent = msg;
    toastRoot.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastRoot.classList.add('hidden');
    }, 4000);
  }

  function updateHeader() {
    headerHomeBtn.textContent = 'ZYPP · Hub ' + (state.hub || 'Okhla');
    headerOperatorEl.textContent = state.doneBy || state.executive || DEFAULT_EXEC;
  }

  function updateConnectionBanner() {
    if (!API_URL || state.apiUnreachable) {
      connBanner.textContent = !API_URL
        ? 'Not connected – set API_URL in config.js'
        : 'Not connected – unable to reach server. Check internet.';
      connBanner.classList.remove('hidden');
    } else {
      connBanner.classList.add('hidden');
    }
  }

  // ============================================================================
  // API CLIENT (POST text/plain;charset=utf-8 to avoid CORS preflight)
  // ============================================================================

  function apiPost(action, payload) {
    if (!API_URL) {
      return Promise.reject(new Error('Not connected – set API_URL in config.js'));
    }
    var body = Object.assign({}, payload || {}, {
      action: action,
      token: state.token || '',
      device_id: state.deviceId
    });

    return fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    })
      .then(function (res) {
        if (!res.ok) {
          throw new Error('Server error (' + res.status + ')');
        }
        return res.json();
      })
      .then(function (json) {
        state.apiUnreachable = false;
        updateConnectionBanner();
        if (!json || !json.ok) {
          var errMsg = (json && json.error) ? json.error : 'Request failed.';
          if (errMsg.indexOf('AUTH_REQUIRED') === 0) {
            state.token = '';
            localStorage.removeItem(LS_TOKEN);
            if (state.currentPart) {
              state.pendingBin = state.currentPart.location_code;
            }
            goToScreen('pin', { replace: true });
          }
          var err = new Error(errMsg.replace(/^AUTH_REQUIRED:\s*/, ''));
          err.isServerError = true;
          throw err;
        }
        return json.data;
      })
      .catch(function (err) {
        if (!err.isServerError) {
          err.isNetworkError = true;
        }
        throw err;
      });
  }

  function syncCatalogInBackground() {
    if (!API_URL || !state.token) return;
    apiPost('getCatalog', {})
      .then(function (data) {
        if (data.parts) saveCatalogMap(data.parts);
        if (Array.isArray(data.technicians) && data.technicians.length) {
          state.technicians = data.technicians;
        }
        if (data.hub) state.hub = data.hub;
        if (data.executive) state.executive = data.executive;
        if (Array.isArray(data.open_jobs)) {
          state.openJobs = data.open_jobs;
          state.mostRecentJob = data.most_recent_job || null;
        }
        updateHeader();
      })
      .catch(function () {});
  }

  // ============================================================================
  // NAVIGATION & HISTORY
  // ============================================================================

  function buildUrlForState(screen, locationCode) {
    var u = new URL(window.location.href);
    u.searchParams.delete('bin');
    if (locationCode && (screen === 'tray' || screen === 'checkout' || screen === 'checkout-done' || screen === 'checkin' || screen === 'checkin-done')) {
      u.searchParams.set('loc', locationCode);
    } else if (screen === 'start' || screen === 'history') {
      u.searchParams.delete('loc');
    }
    return u.pathname + u.search;
  }

  function locationFromSearch(params) {
    var loc = params.get('loc');
    if (loc) return loc;
    if (ALLOW_LEGACY_BIN) return params.get('bin') || '';
    return '';
  }

  function goToScreen(screen, opts) {
    opts = opts || {};
    state.screen = screen;
    var binForUrl = state.currentPart ? state.currentPart.location_code : state.pendingBin;
    var nextUrl = buildUrlForState(screen, binForUrl);
    var histPayload = {
      screen: screen,
      bin: binForUrl || null
    };
    if (opts.replace) {
      window.history.replaceState(histPayload, '', nextUrl);
    } else if (!opts.fromPop) {
      window.history.pushState(histPayload, '', nextUrl);
    }
    render();
    window.scrollTo(0, 0);
  }

  window.addEventListener('popstate', function (ev) {
    if (state.scannerActive) {
      stopScanner();
    }
    if (state.endJobTarget) {
      state.endJobTarget = null;
      renderSheet();
    }
    if (!state.token && isConnected()) {
      state.screen = 'pin';
      render();
      return;
    }
    var st = ev.state;
    if (st && st.screen) {
      if (st.bin && (!state.currentPart || state.currentPart.location_code !== st.bin)) {
        openBin(st.bin, { fromPop: true });
        return;
      }
      state.screen = st.screen;
      render();
    } else {
      var b = locationFromSearch(new URLSearchParams(window.location.search));
      if (b) {
        openBin(b, { fromPop: true });
      } else {
        state.screen = 'start';
        render();
      }
    }
  });

  headerHomeBtn.addEventListener('click', function () {
    if (!state.token && isConnected()) return;
    state.startError = '';
    goToScreen('start');
  });

  // ============================================================================
  // LOAD TRAY (?bin= or Manual or QR)
  // ============================================================================

  function openBin(rawBin, opts) {
    opts = opts || {};
    var binId = normalizeLocation(rawBin);
    if (!binId) {
      state.startError = 'Enter a location code.';
      render();
      return;
    }

    if (!isConnected()) {
      var localPart = state.catalogMap[binId] || null;
      if (!localPart) {
        state.startError = binId + ' not found';
        goToScreen('start', { replace: true });
        return;
      }
      state.currentPart = localPart;
      state.partLoading = false;
      state.pendingBin = binId;
      goToScreen('tray', opts);
      return;
    }

    if (!state.token) {
      state.pendingBin = binId;
      goToScreen('pin', { replace: true });
      return;
    }

    // Instant render from local catalog if present
    var cachedPart = state.catalogMap[binId] || null;
    if (cachedPart) {
      state.currentPart = cachedPart;
      state.partLoading = true;
      state.startError = '';
      goToScreen('tray', opts);
    } else {
      state.partLoading = true;
      render();
    }

    apiPost('getPart', { location: binId })
      .then(function (data) {
        state.partLoading = false;
        state.startError = '';
        state.currentPart = data.part;
        updateCachedPart(data.part);
        state.openJobs = Array.isArray(data.open_jobs) ? data.open_jobs : [];
        state.mostRecentJob = data.most_recent_job || null;
        if (Array.isArray(data.technicians) && data.technicians.length) {
          state.technicians = data.technicians;
        }
        if (data.hub) state.hub = data.hub;
        if (data.executive) state.executive = data.executive;
        updateHeader();
        if (state.screen !== 'tray') {
          goToScreen('tray', opts);
        } else {
          render();
        }
      })
      .catch(function (err) {
        state.partLoading = false;
        if (err.isNetworkError) {
          state.apiUnreachable = true;
          updateConnectionBanner();
          if (cachedPart) {
            showToast('Offline — showing cached part details');
            render();
            return;
          }
        }
        state.currentPart = null;
        state.startInput = rawBin;
        state.startError = err.message || (binId + ' not found');
        goToScreen('start', { replace: true });
      });
  }

  // ============================================================================
  // QR SCANNER (html5-qrcode, rear camera)
  // ============================================================================

  function openScanner() {
    if (typeof window.Html5Qrcode === 'undefined') {
      showToast('Camera library unavailable. Type the location code instead.');
      return;
    }
    state.scannerActive = true;
    scannerRoot.innerHTML =
      '<div class="scanner-overlay">' +
      '  <div style="display:flex;justify-content:space-between;align-items:center;padding-top:8px;">' +
      '    <span style="font-size:17px;font-weight:700;">Scan location QR</span>' +
      '    <button type="button" id="close-scanner-btn" class="btn-outline" style="width:auto;min-height:44px;padding:0 16px;border-radius:10px;font-weight:700;cursor:pointer;">Close</button>' +
      '  </div>' +
      '  <div id="qr-reader" class="scanner-box"></div>' +
      '  <p style="text-align:center;font-size:14px;color:rgba(255,255,255,0.8);margin:0 0 12px;">Point the camera at the location sticker</p>' +
      '</div>';

    document.getElementById('close-scanner-btn').addEventListener('click', stopScanner);

    var qr = new window.Html5Qrcode('qr-reader');
    state.scannerInstance = qr;
    qr.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 240, height: 240 } },
      function (decodedText) {
        var bin = extractLocationFromScan(decodedText);
        stopScanner();
        if (bin) {
          openBin(bin);
        } else {
          state.startError = 'Invalid QR code scanned';
          goToScreen('start');
        }
      },
      function () {}
    ).catch(function () {
      stopScanner();
      showToast('Camera permission denied or unavailable. Type the location code.');
    });
  }

  function stopScanner() {
    state.scannerActive = false;
    var qr = state.scannerInstance;
    state.scannerInstance = null;
    scannerRoot.innerHTML = '';
    if (qr) {
      try {
        qr.stop().then(function () { qr.clear(); }).catch(function () {});
      } catch (ignore) {}
    }
  }

  // ============================================================================
  // RENDERING ALL SCREENS (S0 - S9)
  // ============================================================================

  function render() {
    updateHeader();
    updateConnectionBanner();
    renderSheet();

    switch (state.screen) {
      case 'pin':
        renderPinScreen();
        break;
      case 'tray':
        renderTrayScreen();
        break;
      case 'checkout':
        renderCheckOutScreen();
        break;
      case 'checkout-done':
        renderCheckOutDoneScreen();
        break;
      case 'checkin':
        renderCheckInScreen();
        break;
      case 'checkin-done':
        renderCheckInDoneScreen();
        break;
      case 'history':
        renderHistoryScreen();
        break;
      default:
        renderStartScreen();
    }
  }

  // S0 — First-use PIN + Who are you?
  function renderPinScreen() {
    var disabled = !isConnected() || state.pinBusy;
    var isExec = state.pinWhoMode === 'exec';

    screenRoot.innerHTML =
      '<form id="pin-form" class="card">' +
      '  <div>' +
      '    <span class="field-label">Hub Security</span>' +
      '    <h1 class="part-title" style="margin-top:4px;">Enter hub PIN</h1>' +
      '  </div>' +
      '  <div style="display:flex;flex-direction:column;gap:8px;">' +
      '    <label class="field-label" for="pin-input">4-digit PIN</label>' +
      '    <input id="pin-input" class="qty-big-input tabular-nums" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]*" placeholder="••••" value="' + escapeHtml(state.pinInput) + '" ' + (disabled ? 'disabled' : '') + ' />' +
      '  </div>' +
      '  <div style="display:flex;flex-direction:column;gap:8px;">' +
      '    <span class="field-label">Who are you?</span>' +
      '    <div class="grid-2">' +
      '      <button type="button" id="who-exec-btn" class="chip-btn ' + (isExec ? 'is-active' : '') + '">' + escapeHtml(state.executive) + '</button>' +
      '      <button type="button" id="who-other-btn" class="chip-btn ' + (!isExec ? 'is-active' : '') + '">Other</button>' +
      '    </div>' +
      (isExec
        ? ''
        : '<input id="who-other-input" class="text-input" type="text" placeholder="Enter your full name" value="' + escapeHtml(state.pinOtherName) + '" />') +
      '  </div>' +
      (state.pinError ? '<div class="inline-error">' + escapeHtml(state.pinError) + '</div>' : '') +
      '  <button type="submit" id="pin-submit-btn" class="btn btn-navy" ' + (disabled ? 'disabled' : '') + '>' + (state.pinBusy ? 'Unlocking…' : 'Unlock') + '</button>' +
      '</form>';

    var pinInput = document.getElementById('pin-input');
    if (pinInput && isConnected()) pinInput.focus();

    pinInput.addEventListener('input', function () {
      state.pinInput = this.value.replace(/\D/g, '').slice(0, 4);
      this.value = state.pinInput;
      state.pinError = '';
    });

    document.getElementById('who-exec-btn').addEventListener('click', function () {
      state.pinWhoMode = 'exec';
      state.pinError = '';
      renderPinScreen();
    });

    document.getElementById('who-other-btn').addEventListener('click', function () {
      state.pinWhoMode = 'other';
      state.pinError = '';
      renderPinScreen();
      var el = document.getElementById('who-other-input');
      if (el) el.focus();
    });

    var otherInput = document.getElementById('who-other-input');
    if (otherInput) {
      otherInput.addEventListener('input', function () {
        state.pinOtherName = this.value;
        state.pinError = '';
      });
    }

    document.getElementById('pin-form').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!isConnected() || state.pinBusy) return;

      var pin = state.pinInput.trim();
      if (!/^\d{4}$/.test(pin)) {
        state.pinError = 'Enter a 4-digit numeric PIN.';
        renderPinScreen();
        return;
      }

      var doneBy = state.pinWhoMode === 'exec' ? state.executive : state.pinOtherName.trim();
      if (!doneBy) {
        state.pinError = 'Enter your name.';
        renderPinScreen();
        return;
      }

      state.pinBusy = true;
      state.pinError = '';
      renderPinScreen();

      apiPost('verifyPin', { pin: pin, done_by: doneBy })
        .then(function (data) {
          state.pinBusy = false;
          state.pinInput = '';
          state.token = data.token;
          state.doneBy = data.done_by || doneBy;
          state.hub = data.hub || state.hub;
          state.executive = data.executive || state.executive;
          if (Array.isArray(data.technicians) && data.technicians.length) {
            state.technicians = data.technicians;
          }
          localStorage.setItem(LS_TOKEN, state.token);
          localStorage.setItem(LS_DONE_BY, state.doneBy);
          syncCatalogInBackground();

          if (state.pendingBin) {
            var target = state.pendingBin;
            state.pendingBin = null;
            openBin(target, { replace: true });
          } else {
            goToScreen('start', { replace: true });
          }
        })
        .catch(function (err) {
          state.pinBusy = false;
          state.pinError = err.isNetworkError
            ? 'Not connected. Check internet and try again.'
            : (err.message || 'Wrong PIN.');
          renderPinScreen();
        });
    });
  }

  // S8 — Start / Not Found
  function renderStartScreen() {
    var disabled = false;
    var offline = !isConnected();
    var jobBarHtml = renderBlueJobBarHtml();

    screenRoot.innerHTML =
      jobBarHtml +
      '<form id="start-lookup-form" class="card">' +
      '  <div>' +
      '    <span class="field-label">Location</span>' +
      '    <h1 class="part-title" style="margin-top:4px;">Scan a location QR</h1>' +
      '  </div>' +
      '  <button type="button" id="start-scan-btn" class="btn btn-navy" ' + (disabled ? 'disabled' : '') + '>SCAN QR</button>' +
      '  <div style="display:flex;flex-direction:column;gap:8px;padding-top:4px;">' +
      '    <input id="start-bin-input" class="text-input" type="text" placeholder="Location code, e.g. F-9.1" autocapitalize="characters" value="' + escapeHtml(state.startInput) + '" />' +
      (state.startError ? '<div class="inline-error">' + escapeHtml(state.startError) + '</div>' : '') +
      '    <button type="submit" id="start-open-btn" class="btn btn-outline" ' + (disabled ? 'disabled' : '') + '>Open</button>' +
      '  </div>' +
      '</form>' +
      '<button type="button" id="start-history-btn" class="btn-link" ' + (offline ? 'disabled' : '') + '>History</button>';

    bindBlueJobBar();

    document.getElementById('start-scan-btn').addEventListener('click', openScanner);
    document.getElementById('start-bin-input').addEventListener('input', function () {
      state.startInput = this.value;
      if (state.startError) {
        state.startError = '';
        var errEl = screenRoot.querySelector('.inline-error');
        if (errEl) errEl.remove();
      }
    });

    document.getElementById('start-lookup-form').addEventListener('submit', function (e) {
      e.preventDefault();
      if (disabled) return;
      var val = document.getElementById('start-bin-input').value.trim();
      if (!val) {
        state.startError = 'Enter a location code.';
        renderStartScreen();
        return;
      }
      openBin(val);
    });

    document.getElementById('start-history-btn').addEventListener('click', function () {
      openHistory({ bin: '', backScreen: 'start' });
    });
  }

  function renderBlueJobBarHtml() {
    var job = state.mostRecentJob;
    if (!job) return '';
    var extra = state.openJobs.length > 1 ? ' (+' + (state.openJobs.length - 1) + ' more)' : '';
    return (
      '<div class="blue-bar">' +
      '  <span class="blue-bar-text tabular-nums">' +
      escapeHtml(job.job_id + ' · ' + job.technician + ' · ' + job.parts_count + ' ' + (job.parts_count === 1 ? 'part' : 'parts') + extra) +
      '  </span>' +
      '  <button type="button" id="bar-end-job-btn" class="blue-bar-btn">End job</button>' +
      '</div>'
    );
  }

  function bindBlueJobBar() {
    var btn = document.getElementById('bar-end-job-btn');
    if (btn && state.mostRecentJob) {
      btn.addEventListener('click', function () {
        state.endJobTarget = state.mostRecentJob;
        state.endJobRequestId = generateUuid();
        state.endJobError = '';
        renderSheet();
      });
    }
  }

  // S1 — Tray Page
  function renderTrayScreen() {
    var p = state.currentPart;
    if (!p) {
      goToScreen('start', { replace: true });
      return;
    }

    var disabled = !isConnected();
    var stockVal = Number(p.stock) || 0;
    var outDisabled = disabled || stockVal <= 0 || state.partLoading;

    screenRoot.innerHTML =
      renderBlueJobBarHtml() +
      '<div style="display:flex;flex-direction:column;gap:8px;padding-top:4px;">' +
      '  <span class="bin-pill">' + escapeHtml(p.location_code) + '</span>' +
      '  <h1 class="part-title">' + escapeHtml(p.part_name) + '</h1>' +
      '  <p class="part-meta">' + escapeHtml(String(p.product || '').toUpperCase() + ' · Part ID ' + p.part_id + ' · Ref ' + p.ref_code) + '</p>' +
      locationNoticeHtml(p) +
      '</div>' +
      '<div class="stock-card">' +
      '  <span class="field-label">IN TRAY</span>' +
      '  <span class="stock-value tabular-nums ' + (stockVal <= 0 ? 'is-zero' : '') + '">' + (state.partLoading ? '…' : stockVal) + '</span>' +
      (state.partLoading ? '<span class="helper-text">Updating live stock…</span>' : '') +
      '</div>' +
      '<div style="display:flex;flex-direction:column;gap:12px;">' +
      '  <button type="button" id="tray-checkout-btn" class="btn btn-red" ' + (outDisabled ? 'disabled' : '') + '>CHECK OUT</button>' +
      '  <button type="button" id="tray-checkin-btn" class="btn btn-green" ' + (disabled || state.partLoading ? 'disabled' : '') + '>CHECK IN</button>' +
      '</div>' +
      '<button type="button" id="tray-history-btn" class="btn-link" ' + (disabled ? 'disabled' : '') + '>History</button>';

    bindBlueJobBar();

    document.getElementById('tray-checkout-btn').addEventListener('click', function () {
      if (outDisabled) return;
      var mrj = state.mostRecentJob;
      state.checkoutForm = {
        qty: 1,
        mode: mrj ? 'existing' : 'new',
        selectedJobId: mrj ? mrj.job_id : '',
        technician: mrj ? mrj.technician : state.technicians[0],
        newJobId: '',
        changeExpanded: false,
        requestId: generateUuid(),
        busy: false,
        error: ''
      };
      goToScreen('checkout');
    });

    document.getElementById('tray-checkin-btn').addEventListener('click', function () {
      if (disabled) return;
      state.checkinForm = {
        qtyStr: '',
        reason: 'New delivery',
        technician: state.technicians[0],
        jobId: state.mostRecentJob ? state.mostRecentJob.job_id : '',
        note: '',
        requestId: generateUuid(),
        busy: false,
        error: ''
      };
      goToScreen('checkin');
    });

    document.getElementById('tray-history-btn').addEventListener('click', function () {
      openHistory({ bin: p.location_code, backScreen: 'tray' });
    });
  }

  // S2 / S3 — Check Out (New Job / Job Open with Multiple Open Jobs picker)
  function renderCheckOutScreen() {
    var p = state.currentPart;
    var f = state.checkoutForm;
    if (!p || !f) {
      goToScreen('tray', { replace: true });
      return;
    }

    var stockMax = Number(p.stock) || 0;
    var hasOpenJobs = state.openJobs.length > 0;
    var selectedOpenJob = null;
    if (f.mode === 'existing') {
      for (var i = 0; i < state.openJobs.length; i++) {
        if (state.openJobs[i].job_id === f.selectedJobId) {
          selectedOpenJob = state.openJobs[i];
          break;
        }
      }
      if (!selectedOpenJob && state.openJobs.length > 0) {
        selectedOpenJob = state.openJobs[0];
        f.selectedJobId = selectedOpenJob.job_id;
        f.technician = selectedOpenJob.technician;
      }
    }

    var jobSectionHtml = '';
    if (hasOpenJobs && f.mode === 'existing' && selectedOpenJob) {
      jobSectionHtml +=
        '<div class="blue-bar">' +
        '  <span class="blue-bar-text">' + escapeHtml(selectedOpenJob.job_id + ' · ' + selectedOpenJob.technician) + '</span>' +
        '  <button type="button" id="co-change-btn" class="blue-bar-btn">' + (f.changeExpanded ? 'Close' : 'Change') + '</button>' +
        '</div>';

      if (f.changeExpanded) {
        jobSectionHtml += '<div class="card"><span class="field-label">Open jobs</span>';
        for (var j = 0; j < state.openJobs.length; j++) {
          var oj = state.openJobs[j];
          var isSel = oj.job_id === selectedOpenJob.job_id;
          jobSectionHtml +=
            '<button type="button" class="job-choice-btn ' + (isSel ? 'is-active' : '') + '" data-open-job="' + escapeHtml(oj.job_id) + '">' +
            '  <span>' + escapeHtml(oj.job_id + ' · ' + oj.technician) + '</span>' +
            '  <span class="tabular-nums">' + oj.parts_count + ' ' + (oj.parts_count === 1 ? 'part' : 'parts') + '</span>' +
            '</button>';
        }
        jobSectionHtml +=
          '<button type="button" id="co-new-job-btn" class="btn btn-outline">New job</button>' +
          '</div>';
      }
    } else {
      // S2 New Job (or switched to New job from Change)
      jobSectionHtml +=
        '<div class="card">' +
        '  <div style="display:flex;justify-content:space-between;align-items:center;">' +
        '    <span class="field-label">Technician</span>' +
        (hasOpenJobs ? '<button type="button" id="co-back-open-btn" style="background:0;border:0;color:var(--blue);font-weight:700;font-size:13px;cursor:pointer;">Back to open jobs</button>' : '') +
        '  </div>' +
        '  <div class="grid-2">' +
        state.technicians.map(function (t) {
          var active = f.technician === t;
          return '<button type="button" class="chip-btn ' + (active ? 'is-active' : '') + '" data-tech="' + escapeHtml(t) + '">' + escapeHtml(t) + '</button>';
        }).join('') +
        '  </div>' +
        '</div>' +
        '<div class="card">' +
        '  <label class="field-label" for="co-job-input">Job ID</label>' +
        '  <input id="co-job-input" class="text-input" type="text" placeholder="Job card number" value="' + escapeHtml(f.newJobId) + '" ' + (f.busy ? 'disabled' : '') + ' />' +
        '</div>';
    }

    screenRoot.innerHTML =
      '<form id="checkout-form" style="display:flex;flex-direction:column;gap:14px;">' +
      '  <div class="card">' +
      '    <span style="font-size:17px;font-weight:700;" class="tabular-nums">' + escapeHtml(p.part_name + ' · ' + stockMax + ' in tray') + '</span>' +
      '  </div>' +
      '  <div class="card">' +
      '    <span class="field-label">Quantity</span>' +
      '    <div class="stepper-row">' +
      '      <button type="button" id="co-minus" class="stepper-btn" ' + (f.busy ? 'disabled' : '') + '>−</button>' +
      '      <input id="co-qty-input" class="stepper-input tabular-nums" type="number" inputmode="numeric" min="1" max="' + stockMax + '" value="' + f.qty + '" ' + (f.busy ? 'disabled' : '') + ' />' +
      '      <button type="button" id="co-plus" class="stepper-btn" ' + (f.busy ? 'disabled' : '') + '>+</button>' +
      '    </div>' +
      '  </div>' +
      jobSectionHtml +
      (f.error ? '<div class="inline-error">' + escapeHtml(f.error) + '</div>' : '') +
      '  <button type="submit" id="co-confirm-btn" class="btn btn-red" ' + (f.busy || !isConnected() ? 'disabled' : '') + '>' + (f.busy ? 'Saving…' : 'Confirm') + '</button>' +
      '  <button type="button" id="co-cancel-btn" class="btn-link" ' + (f.busy ? 'disabled' : '') + '>Cancel</button>' +
      '</form>';

    var qtyInput = document.getElementById('co-qty-input');
    document.getElementById('co-minus').addEventListener('click', function () {
      var next = Math.max(1, (parseInt(qtyInput.value, 10) || 1) - 1);
      f.qty = next;
      qtyInput.value = next;
    });
    document.getElementById('co-plus').addEventListener('click', function () {
      var next = Math.min(stockMax, (parseInt(qtyInput.value, 10) || 1) + 1);
      f.qty = next;
      qtyInput.value = next;
    });
    qtyInput.addEventListener('input', function () {
      var raw = this.value.trim();
      if (!raw) return;
      var v = parseInt(raw, 10);
      if (!isNaN(v)) {
        if (v > stockMax) {
          v = stockMax;
          this.value = v;
        }
        if (v < 1) {
          v = 1;
          this.value = v;
        }
        f.qty = v;
      }
    });

    var changeBtn = document.getElementById('co-change-btn');
    if (changeBtn) {
      changeBtn.addEventListener('click', function () {
        f.changeExpanded = !f.changeExpanded;
        renderCheckOutScreen();
      });
    }

    screenRoot.querySelectorAll('[data-open-job]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var jid = this.getAttribute('data-open-job');
        for (var k = 0; k < state.openJobs.length; k++) {
          if (state.openJobs[k].job_id === jid) {
            f.selectedJobId = jid;
            f.technician = state.openJobs[k].technician;
            f.changeExpanded = false;
            f.error = '';
            renderCheckOutScreen();
            break;
          }
        }
      });
    });

    var newJobBtn = document.getElementById('co-new-job-btn');
    if (newJobBtn) {
      newJobBtn.addEventListener('click', function () {
        f.mode = 'new';
        f.technician = state.technicians[0];
        f.newJobId = '';
        f.error = '';
        renderCheckOutScreen();
      });
    }

    var backOpenBtn = document.getElementById('co-back-open-btn');
    if (backOpenBtn) {
      backOpenBtn.addEventListener('click', function () {
        f.mode = 'existing';
        f.changeExpanded = true;
        f.error = '';
        renderCheckOutScreen();
      });
    }

    screenRoot.querySelectorAll('[data-tech]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        f.technician = this.getAttribute('data-tech');
        f.error = '';
        renderCheckOutScreen();
      });
    });

    var jobInput = document.getElementById('co-job-input');
    if (jobInput) {
      jobInput.addEventListener('input', function () {
        f.newJobId = this.value;
        f.error = '';
      });
    }

    document.getElementById('co-cancel-btn').addEventListener('click', function () {
      if (f.busy) return;
      goToScreen('tray');
    });

    document.getElementById('checkout-form').addEventListener('submit', function (e) {
      e.preventDefault();
      if (f.busy || !isConnected()) return;

      var qtyVal = parseInt(qtyInput.value, 10);
      if (isNaN(qtyVal) || qtyVal < 1 || qtyVal > stockMax) {
        f.error = 'Enter a whole quantity from 1 to ' + stockMax + '.';
        renderCheckOutScreen();
        return;
      }

      var jobId = f.mode === 'existing' ? f.selectedJobId : f.newJobId.trim().toUpperCase();
      if (!/^[A-Z0-9-]{3,40}$/.test(jobId)) {
        f.error = 'Job ID must be 3–40 characters (letters, digits, or - only).';
        renderCheckOutScreen();
        return;
      }

      f.qty = qtyVal;
      f.busy = true;
      f.error = '';
      renderCheckOutScreen();

      apiPost('checkOut', {
        location: p.location_code,
        qty: qtyVal,
        technician: f.technician,
        jobId: jobId,
        request_id: f.requestId
      })
        .then(function (data) {
          f.busy = false;
          state.currentPart = data.part;
          updateCachedPart(data.part);
          state.openJobs = Array.isArray(data.open_jobs) ? data.open_jobs : [];
          state.mostRecentJob = data.most_recent_job || null;

          var issuedJob = null;
          for (var i = 0; i < state.openJobs.length; i++) {
            if (state.openJobs[i].job_id === jobId) {
              issuedJob = state.openJobs[i];
              break;
            }
          }
          state.checkoutDone = {
            qty: qtyVal,
            partName: data.part.part_name,
            technician: f.technician,
            remainingStock: data.part.stock,
            job: issuedJob || state.mostRecentJob
          };
          goToScreen('checkout-done');
        })
        .catch(function (err) {
          f.busy = false;
          f.error = err.isNetworkError
            ? 'Not saved. Check internet and try again'
            : (err.message || 'Unable to save.');
          renderCheckOutScreen();
        });
    });
  }

  // S4 — Check Out Done
  function renderCheckOutDoneScreen() {
    var d = state.checkoutDone;
    if (!d) {
      goToScreen('tray', { replace: true });
      return;
    }

    var job = d.job;
    // Refresh from latest openJobs if available
    if (job) {
      for (var i = 0; i < state.openJobs.length; i++) {
        if (state.openJobs[i].job_id === job.job_id) {
          job = state.openJobs[i];
          break;
        }
      }
    }

    var jobCardHtml = '';
    if (job) {
      jobCardHtml =
        '<div class="card">' +
        '  <span style="font-size:15px;font-weight:700;">' + escapeHtml(job.job_id) + '</span>' +
        '  <div class="job-parts-box">' +
        (job.parts || []).map(function (it) {
          return '<div class="job-part-line tabular-nums">' + it.qty + ' × ' + escapeHtml(it.part_name + ' · ' + it.location_code) + '</div>';
        }).join('') +
        '  </div>' +
        '</div>';
    }

    screenRoot.innerHTML =
      '<div class="done-card">' +
      '  <div class="done-tick is-red">✓</div>' +
      '  <h1 class="done-title tabular-nums">Issued ' + d.qty + ' × ' + escapeHtml(d.partName) + ' to ' + escapeHtml(d.technician) + '</h1>' +
      '  <p class="helper-text tabular-nums">' + d.remainingStock + ' left in tray</p>' +
      '</div>' +
      jobCardHtml +
      '<button type="button" id="done-scan-next-btn" class="btn btn-red">SCAN NEXT PART</button>' +
      (job ? '<button type="button" id="done-end-job-btn" class="btn btn-outline">End job</button>' : '') +
      '<button type="button" id="done-back-tray-btn" class="btn-link">Back to tray</button>';

    document.getElementById('done-scan-next-btn').addEventListener('click', openScanner);

    var endBtn = document.getElementById('done-end-job-btn');
    if (endBtn && job) {
      endBtn.addEventListener('click', function () {
        state.endJobTarget = job;
        state.endJobRequestId = generateUuid();
        state.endJobError = '';
        renderSheet();
      });
    }

    document.getElementById('done-back-tray-btn').addEventListener('click', function () {
      goToScreen('tray');
    });
  }

  // S5 — End Job Sheet
  function renderSheet() {
    var job = state.endJobTarget;
    if (!job) {
      sheetRoot.innerHTML = '';
      return;
    }

    sheetRoot.innerHTML =
      '<div class="sheet-backdrop" id="end-job-backdrop">' +
      '  <div class="sheet-panel" role="dialog" aria-modal="true">' +
      '    <div class="sheet-handle"></div>' +
      '    <div>' +
      '      <h2 class="part-title">End ' + escapeHtml(job.job_id) + '?</h2>' +
      '      <p class="part-meta tabular-nums" style="margin-top:4px;">' +
      escapeHtml(job.technician + ' · ' + job.parts_count + ' ' + (job.parts_count === 1 ? 'part' : 'parts') + ' · ' + job.pcs_count + ' pcs') +
      '      </p>' +
      '    </div>' +
      '    <div class="job-parts-box">' +
      (job.parts || []).map(function (it) {
        return '<div class="job-part-line tabular-nums">' + it.qty + ' × ' + escapeHtml(it.part_name + ' · ' + it.location_code) + '</div>';
      }).join('') +
      '    </div>' +
      (state.endJobError ? '<div class="inline-error">' + escapeHtml(state.endJobError) + '</div>' : '') +
      '    <button type="button" id="sheet-end-confirm" class="btn btn-green" ' + (state.endJobBusy ? 'disabled' : '') + '>' + (state.endJobBusy ? 'Saving…' : 'End job') + '</button>' +
      '    <button type="button" id="sheet-keep-open" class="btn-link" ' + (state.endJobBusy ? 'disabled' : '') + '>Keep open</button>' +
      '  </div>' +
      '</div>';

    document.getElementById('end-job-backdrop').addEventListener('click', function (e) {
      if (e.target === this && !state.endJobBusy) {
        state.endJobTarget = null;
        renderSheet();
      }
    });

    document.getElementById('sheet-keep-open').addEventListener('click', function () {
      if (state.endJobBusy) return;
      state.endJobTarget = null;
      renderSheet();
    });

    if (!state.endJobRequestId) state.endJobRequestId = generateUuid();
    document.getElementById('sheet-end-confirm').addEventListener('click', function () {
      if (state.endJobBusy || !isConnected()) return;
      state.endJobBusy = true;
      state.endJobError = '';
      renderSheet();

      apiPost('endJob', { jobId: job.job_id, request_id: state.endJobRequestId })
        .then(function (data) {
          state.endJobBusy = false;
          state.endJobTarget = null;
          state.endJobRequestId = '';
          state.openJobs = Array.isArray(data.open_jobs) ? data.open_jobs : [];
          state.mostRecentJob = data.most_recent_job || null;
          goToScreen('start');
          showToast(job.job_id + ' closed');
        })
        .catch(function (err) {
          state.endJobBusy = false;
          state.endJobError = err.isNetworkError
            ? 'Not saved. Check internet and try again'
            : (err.message || 'Unable to end job.');
          renderSheet();
        });
    });
  }

  // S6 — Check In / Returned unused / Count correction (ADJUST)
  function renderCheckInScreen() {
    var p = state.currentPart;
    var f = state.checkinForm;
    if (!p || !f) {
      goToScreen('tray', { replace: true });
      return;
    }

    var currentStock = Number(p.stock) || 0;
    var parsedQty = parseInt(f.qtyStr, 10);
    var hasValidInt = f.qtyStr.trim() !== '' && /^-?\d+$/.test(f.qtyStr.trim()) && !isNaN(parsedQty);
    var isAdjust = f.reason === 'Count correction';
    var isReturn = f.reason === 'Returned unused';

    var previewText = '';
    if (isAdjust) {
      var target = hasValidInt ? Math.max(0, parsedQty) : currentStock;
      previewText = 'Stock will be set to ' + target;
    } else {
      var add = hasValidInt && parsedQty > 0 ? parsedQty : 0;
      previewText = 'New total: ' + (currentStock + add);
    }

    var returnFieldsHtml = '';
    if (isReturn) {
      returnFieldsHtml =
        '<div class="card">' +
        '  <span class="field-label">Technician</span>' +
        '  <div class="grid-2">' +
        state.technicians.map(function (t) {
          var active = f.technician === t;
          return '<button type="button" class="chip-btn ' + (active ? 'is-active' : '') + '" data-ci-tech="' + escapeHtml(t) + '">' + escapeHtml(t) + '</button>';
        }).join('') +
        '  </div>' +
        '</div>' +
        '<div class="card">' +
        '  <label class="field-label" for="ci-job-input">Job ID</label>' +
        '  <input id="ci-job-input" class="text-input" type="text" placeholder="Job card number" value="' + escapeHtml(f.jobId) + '" ' + (f.busy ? 'disabled' : '') + ' />' +
        '</div>';
    }

    screenRoot.innerHTML =
      '<form id="checkin-form" style="display:flex;flex-direction:column;gap:14px;">' +
      '  <div class="card">' +
      '    <span style="font-size:17px;font-weight:700;" class="tabular-nums">' + escapeHtml(p.part_name + ' · ' + currentStock + ' in tray') + '</span>' +
      '  </div>' +
      '  <div class="card">' +
      '    <label class="field-label" for="ci-qty-input">' + (isAdjust ? 'Actual count in tray' : 'Quantity') + '</label>' +
      '    <input id="ci-qty-input" class="qty-big-input tabular-nums" type="number" inputmode="numeric" placeholder="' + (isAdjust ? 'Actual count' : 'Type quantity') + '" value="' + escapeHtml(f.qtyStr) + '" ' + (f.busy ? 'disabled' : '') + ' />' +
      '    <p id="ci-preview-text" class="helper-text tabular-nums">' + previewText + '</p>' +
      '  </div>' +
      '  <div class="card">' +
      '    <span class="field-label">Reason</span>' +
      '    <div class="reason-row">' +
      ['New delivery', 'Returned unused', 'Count correction'].map(function (r) {
        var active = f.reason === r;
        return '<button type="button" class="reason-btn ' + (active ? 'is-active' : '') + '" data-reason="' + escapeHtml(r) + '" ' + (f.busy ? 'disabled' : '') + '>' + escapeHtml(r) + '</button>';
      }).join('') +
      '    </div>' +
      '  </div>' +
      returnFieldsHtml +
      '  <div class="card">' +
      '    <label class="field-label" for="ci-note-input">' + (isAdjust ? 'Note (required)' : 'Note (optional)') + '</label>' +
      '    <input id="ci-note-input" class="text-input" type="text" placeholder="' + (isAdjust ? 'Reason for count correction' : 'Invoice no. / vendor') + '" value="' + escapeHtml(f.note) + '" ' + (f.busy ? 'disabled' : '') + ' />' +
      '  </div>' +
      (f.error ? '<div class="inline-error">' + escapeHtml(f.error) + '</div>' : '') +
      '  <button type="submit" id="ci-confirm-btn" class="btn btn-green" ' + (f.busy || !isConnected() ? 'disabled' : '') + '>' + (f.busy ? 'Saving…' : 'Confirm') + '</button>' +
      '  <button type="button" id="ci-cancel-btn" class="btn-link" ' + (f.busy ? 'disabled' : '') + '>Cancel</button>' +
      '</form>';

    var qtyEl = document.getElementById('ci-qty-input');
    var previewEl = document.getElementById('ci-preview-text');
    if (qtyEl && !f.busy) {
      qtyEl.focus();
    }

    qtyEl.addEventListener('input', function () {
      f.qtyStr = this.value;
      f.error = '';
      var val = parseInt(this.value, 10);
      if (isAdjust) {
        var targetCount = (!isNaN(val) && val >= 0) ? val : currentStock;
        previewEl.textContent = 'Stock will be set to ' + targetCount;
      } else {
        var addVal = (!isNaN(val) && val > 0) ? val : 0;
        previewEl.textContent = 'New total: ' + (currentStock + addVal);
      }
    });

    screenRoot.querySelectorAll('[data-reason]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (f.busy) return;
        f.reason = this.getAttribute('data-reason');
        f.error = '';
        renderCheckInScreen();
      });
    });

    screenRoot.querySelectorAll('[data-ci-tech]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        f.technician = this.getAttribute('data-ci-tech');
        f.error = '';
        renderCheckInScreen();
      });
    });

    var ciJobInput = document.getElementById('ci-job-input');
    if (ciJobInput) {
      ciJobInput.addEventListener('input', function () {
        f.jobId = this.value;
        f.error = '';
      });
    }

    document.getElementById('ci-note-input').addEventListener('input', function () {
      f.note = this.value;
      f.error = '';
    });

    document.getElementById('ci-cancel-btn').addEventListener('click', function () {
      if (f.busy) return;
      goToScreen('tray');
    });

    document.getElementById('checkin-form').addEventListener('submit', function (e) {
      e.preventDefault();
      if (f.busy || !isConnected()) return;

      var raw = f.qtyStr.trim();
      if (!/^\d+$/.test(raw)) {
        f.error = isAdjust ? 'Enter the actual whole count (0 or more).' : 'Enter a whole quantity greater than 0.';
        renderCheckInScreen();
        return;
      }
      var qtyNum = parseInt(raw, 10);

      if (isAdjust) {
        if (qtyNum < 0 || qtyNum > 10000) {
          f.error = 'Actual count must be between 0 and 10000.';
          renderCheckInScreen();
          return;
        }
        if (!f.note.trim()) {
          f.error = 'Note is required for a count correction.';
          renderCheckInScreen();
          return;
        }
      } else {
        if (qtyNum < 1 || qtyNum > 10000) {
          f.error = 'Quantity must be between 1 and 10000.';
          renderCheckInScreen();
          return;
        }
        if (isReturn) {
          var normJob = f.jobId.trim().toUpperCase();
          if (!/^[A-Z0-9-]{3,40}$/.test(normJob)) {
            f.error = 'Enter a valid Job ID (3–40 characters).';
            renderCheckInScreen();
            return;
          }
        }
      }

      f.busy = true;
      f.error = '';
      renderCheckInScreen();

      var reqAction = isAdjust ? 'adjust' : 'checkIn';
      var payload = isAdjust
        ? {
            location: p.location_code,
            actualCount: qtyNum,
            note: f.note.trim(),
            request_id: f.requestId
          }
        : {
            location: p.location_code,
            qty: qtyNum,
            reason: f.reason,
            technician: isReturn ? f.technician : '',
            jobId: isReturn ? f.jobId.trim().toUpperCase() : '',
            note: f.note.trim(),
            request_id: f.requestId
          };

      apiPost(reqAction, payload)
        .then(function (data) {
          f.busy = false;
          state.currentPart = data.part;
          updateCachedPart(data.part);
          state.openJobs = Array.isArray(data.open_jobs) ? data.open_jobs : state.openJobs;
          state.mostRecentJob = data.most_recent_job !== undefined ? data.most_recent_job : state.mostRecentJob;

          state.checkinDone = {
            isAdjust: isAdjust,
            qty: qtyNum,
            partName: data.part.part_name,
            newStock: data.part.stock
          };
          goToScreen('checkin-done');
        })
        .catch(function (err) {
          f.busy = false;
          f.error = err.isNetworkError
            ? 'Not saved. Check internet and try again'
            : (err.message || 'Unable to save.');
          renderCheckInScreen();
        });
    });
  }

  // S7 — Check In Done
  function renderCheckInDoneScreen() {
    var d = state.checkinDone;
    if (!d) {
      goToScreen('tray', { replace: true });
      return;
    }

    var headline = d.isAdjust
      ? 'Stock set to ' + d.newStock + ' × ' + d.partName
      : 'Added ' + d.qty + ' × ' + d.partName;

    screenRoot.innerHTML =
      '<div class="done-card">' +
      '  <div class="done-tick is-green">✓</div>' +
      '  <h1 class="done-title tabular-nums">' + escapeHtml(headline) + '</h1>' +
      '  <p class="helper-text tabular-nums">' + d.newStock + ' in tray now</p>' +
      '</div>' +
      '<button type="button" id="ci-done-back-btn" class="btn-link">Back to tray</button>';

    document.getElementById('ci-done-back-btn').addEventListener('click', function () {
      goToScreen('tray');
    });
  }

  // S9 — History
  function openHistory(opts) {
    opts = opts || {};
    state.historyState = {
      days: 1,
      search: '',
      jobId: opts.jobId || '',
      bin: opts.bin || '',
      entries: [],
      hasMore: false,
      loading: true,
      error: '',
      backScreen: opts.backScreen || 'start'
    };
    goToScreen('history');
    fetchHistory(false);
  }

  function fetchHistory(append) {
    if (!isConnected()) return;
    var hs = state.historyState;
    hs.loading = true;
    hs.error = '';
    renderHistoryScreen();

    var offset = append ? hs.entries.length : 0;
    apiPost('history', {
      days: hs.days,
      search: hs.search,
      jobId: hs.jobId,
      location: hs.bin,
      offset: offset,
      limit: 50
    })
      .then(function (data) {
        hs.loading = false;
        var list = Array.isArray(data.entries) ? data.entries : [];
        hs.entries = append ? hs.entries.concat(list) : list;
        hs.hasMore = Boolean(data.has_more);
        renderHistoryScreen();
      })
      .catch(function (err) {
        hs.loading = false;
        hs.error = err.isNetworkError
          ? 'Not connected. Check internet and try again.'
          : (err.message || 'Unable to load history.');
        renderHistoryScreen();
      });
  }

  var historySearchTimer = null;

  function renderHistoryScreen() {
    var hs = state.historyState;

    var cardsHtml = '';
    if (hs.entries.length > 0) {
      cardsHtml = hs.entries.map(function (e) {
        var cls = 'is-in';
        var deltaLabel = 'IN ' + e.qty;
        if (e.action === 'CHECK_OUT') {
          cls = 'is-out';
          deltaLabel = 'OUT ' + e.qty;
        } else if (e.action === 'ADJUST') {
          cls = 'is-adjust';
          var signed = e.qty >= 0 ? '+' + e.qty : String(e.qty);
          deltaLabel = 'ADJ ' + signed;
        }

        var dateShort = (e.date || '').slice(0, 6);
        var timeShort = (e.time || '').replace(/:\d{2}\s+/, ' ');
        var subHtml = '';
        if (e.action === 'CHECK_OUT') {
          subHtml =
            '<span>' + escapeHtml(e.technician) + '</span>' +
            '<span>·</span>' +
            '<button type="button" class="job-filter-link" data-filter-job="' + escapeHtml(e.job_id) + '">' + escapeHtml(e.job_id) + '</button>' +
            '<span>·</span>' +
            '<span class="tabular-nums">' + e.stock_before + ' → ' + e.stock_after + '</span>';
        } else if (e.reason === 'Returned unused' && e.job_id) {
          subHtml =
            '<span>Returned unused (' + escapeHtml(e.technician) + ')</span>' +
            '<span>·</span>' +
            '<button type="button" class="job-filter-link" data-filter-job="' + escapeHtml(e.job_id) + '">' + escapeHtml(e.job_id) + '</button>' +
            '<span>·</span>' +
            '<span class="tabular-nums">' + e.stock_before + ' → ' + e.stock_after + '</span>';
        } else {
          subHtml =
            '<span>' + escapeHtml(e.reason || e.action) + '</span>' +
            '<span>·</span>' +
            '<span class="tabular-nums">' + e.stock_before + ' → ' + e.stock_after + '</span>' +
            (e.note ? '<span>·</span><span>' + escapeHtml(e.note) + '</span>' : '');
        }

        return (
          '<div class="history-card ' + cls + '">' +
          '  <div class="history-top">' +
          '    <span class="tabular-nums">' + escapeHtml(dateShort + ' · ' + timeShort) + '</span>' +
          '    <span class="history-delta ' + cls + ' tabular-nums">' + escapeHtml(deltaLabel) + '</span>' +
          '  </div>' +
          '  <div class="history-part">' + escapeHtml(e.part_name + ' · ' + e.location_code) + '</div>' +
          '  <div class="history-sub">' + subHtml + '</div>' +
          '</div>'
        );
      }).join('');
    } else if (!hs.loading && !hs.error) {
      cardsHtml = '<div class="card"><p class="helper-text" style="text-align:center;">No matching entries</p></div>';
    }

    var filterNotice = '';
    if (hs.bin || hs.jobId) {
      filterNotice =
        '<div style="display:flex;justify-content:space-between;align-items:center;font-size:13px;font-weight:600;color:var(--muted);">' +
        '  <span>Filtered: ' + escapeHtml([hs.bin, hs.jobId].filter(Boolean).join(' · ')) + '</span>' +
        '  <button type="button" id="hist-clear-filters" style="background:0;border:0;color:var(--blue);font-weight:700;cursor:pointer;min-height:36px;">Show all</button>' +
        '</div>';
    }

    screenRoot.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center;">' +
      '  <button type="button" id="hist-back-btn" style="background:0;border:0;color:var(--text);font-size:14px;font-weight:700;min-height:44px;padding:0 4px;cursor:pointer;">← Back</button>' +
      '  <span class="field-label">History</span>' +
      '</div>' +
      '<div class="tabs-row" role="tablist">' +
      [
        { d: 1, label: 'Today' },
        { d: 7, label: '7 days' },
        { d: 0, label: 'All' }
      ].map(function (t) {
        return '<button type="button" class="tab-btn ' + (hs.days === t.d ? 'is-active' : '') + '" data-days="' + t.d + '">' + t.label + '</button>';
      }).join('') +
      '</div>' +
      '<input id="hist-search-input" class="text-input" type="text" placeholder="Search part, location, technician, job" value="' + escapeHtml(hs.search) + '" />' +
      filterNotice +
      (hs.error ? '<div class="inline-error">' + escapeHtml(hs.error) + '</div>' : '') +
      cardsHtml +
      (hs.loading ? '<p class="helper-text" style="text-align:center;">Loading…</p>' : '') +
      (hs.hasMore && !hs.loading ? '<button type="button" id="hist-load-more" class="btn btn-outline">Load more</button>' : '');

    document.getElementById('hist-back-btn').addEventListener('click', function () {
      if (hs.backScreen === 'tray' && state.currentPart) {
        goToScreen('tray');
      } else {
        goToScreen('start');
      }
    });

    screenRoot.querySelectorAll('[data-days]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        hs.days = parseInt(this.getAttribute('data-days'), 10);
        fetchHistory(false);
      });
    });

    var searchEl = document.getElementById('hist-search-input');
    searchEl.addEventListener('input', function () {
      hs.search = this.value;
      if (historySearchTimer) clearTimeout(historySearchTimer);
      historySearchTimer = setTimeout(function () {
        fetchHistory(false);
      }, 280);
    });

    var clearFiltersBtn = document.getElementById('hist-clear-filters');
    if (clearFiltersBtn) {
      clearFiltersBtn.addEventListener('click', function () {
        hs.bin = '';
        hs.jobId = '';
        fetchHistory(false);
      });
    }

    screenRoot.querySelectorAll('[data-filter-job]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        hs.jobId = this.getAttribute('data-filter-job');
        fetchHistory(false);
      });
    });

    var loadMoreBtn = document.getElementById('hist-load-more');
    if (loadMoreBtn) {
      loadMoreBtn.addEventListener('click', function () {
        fetchHistory(true);
      });
    }
  }

  // ============================================================================
  // BOOTSTRAP
  // ============================================================================

  function boot() {
    seedEmbeddedCatalog();
    updateHeader();
    updateConnectionBanner();

    var urlBin = locationFromSearch(new URLSearchParams(window.location.search));

    if (!isConnected()) {
      if (urlBin) openBin(urlBin, { replace: true });
      else renderStartScreen();
      return;
    }

    if (!state.token) {
      if (urlBin) state.pendingBin = normalizeLocation(urlBin);
      goToScreen('pin', { replace: true });
      return;
    }

    syncCatalogInBackground();

    if (urlBin) {
      openBin(urlBin, { replace: true });
    } else {
      goToScreen('start', { replace: true });
    }
  }

  boot();
})();
