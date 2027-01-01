(() => {
  const KEY = 'nafea_windows_state_v3';
  const DEFAULT_SETTINGS = { lang: 'ar', liveFormat: 'm3u8', vodFormat: 'auto' };

  const state = {
    settings: { ...DEFAULT_SETTINGS },
    playlists: [],
    activePlaylistId: null,
    favorites: [],
    section: 'live',
    selectedCategory: 'all',
    searchQuery: '',
    data: { live: [], movies: [], series: [], categories: { live: [], movies: [], series: [] } },
    modalTab: 'xtream',
    loading: false,
    playingItem: null,
    isMiniPreview: false,
    currentList: [],
    currentIndex: -1,
    isDraggingSeek: false
  };

  let hlsInstance = null;
  let mpegtsPlayer = null;
  let playToken = 0;
  let switchTimer = null;

  const $ = (id) => document.getElementById(id);
  const t = (k) => (window.NAFEA_I18N[state.settings.lang] || window.NAFEA_I18N.ar)[k] || k;
  const isLocal = () => window.location.hostname === '127.0.0.1';

  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
  }

  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) return '00:00';
    const s = Math.floor(sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
  }

  function save() {
    const payload = JSON.stringify({
      settings: state.settings,
      playlists: state.playlists,
      activePlaylistId: state.activePlaylistId,
      favorites: state.favorites
    });
    try { localStorage.setItem(KEY, payload); } catch (_) {}
    if (isLocal()) {
      fetch('/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload
      }).catch(() => {});
    }
  }

  async function load() {
    try {
      let raw = null;
      if (isLocal()) {
        const res = await fetch('/state');
        if (res.ok) raw = await res.text();
      }
      if (!raw || raw === '{}') raw = localStorage.getItem(KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      state.settings = { ...DEFAULT_SETTINGS, ...(d.settings || {}) };
      state.playlists = Array.isArray(d.playlists) ? d.playlists : [];
      state.activePlaylistId = d.activePlaylistId || null;
      state.favorites = Array.isArray(d.favorites) ? d.favorites : [];
    } catch (_) {}
  }
    localStorage.setItem(KEY, JSON.stringify({
      settings: state.settings,
      playlists: state.playlists,
      activePlaylistId: state.activePlaylistId,
      favorites: state.favorites
    }));
  }

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      state.settings = { ...DEFAULT_SETTINGS, ...(d.settings || {}) };
      state.playlists = Array.isArray(d.playlists) ? d.playlists : [];
      state.activePlaylistId = d.activePlaylistId || null;
      state.favorites = Array.isArray(d.favorites) ? d.favorites : [];
    } catch (_) {}
  }

  function activePl() { return state.playlists.find(p => p.id === state.activePlaylistId) || null; }

  function syncSettingsUI() {
    const mark = (grpId, val) => {
      document.querySelectorAll(`#${grpId} .opt-btn`).forEach(b => b.classList.toggle('btn-primary', b.dataset.val === val));
    };
    mark('grpLang', state.settings.lang);
    mark('grpLiveFormat', state.settings.liveFormat);
    mark('grpVodFormat', state.settings.vodFormat);
  }

  function applyLang() {
    const lang = state.settings.lang || 'ar';
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.querySelectorAll('[data-i18n]').forEach(el => el.textContent = t(el.dataset.i18n));
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => el.placeholder = t(el.dataset.i18nPlaceholder));
    $('btnLang').textContent = t('langToggle');
    $('btnPrevCh').textContent = t('prevCh');
    $('btnNextCh').textContent = t('nextCh');
    $('hudZapHint').textContent = t('zapHint');
    $('miniHint').textContent = t('miniHint');
    $('btnMiniExpand').textContent = t('expandBtn');
    render();
  }

  function updateBadges() {
    $('badgeLive').textContent = state.data.live.length;
    $('badgeMovies').textContent = state.data.movies.length;
    $('badgeSeries').textContent = state.data.series.length;
    $('badgeFav').textContent = state.favorites.length;
  }

  function switchSection(sec) {
    if (state.isMiniPreview && sec !== 'live' && sec !== 'favorites') {
      stopPlayer();
    }
    state.section = sec;
    state.selectedCategory = 'all';
    $('seriesDetail').classList.add('hidden');
    $('mediaGrid').classList.remove('hidden');
    document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.section === sec));
    $('browserView').classList.toggle('hidden', sec === 'playlists' || sec === 'settings');
    $('playlistsView').classList.toggle('hidden', sec !== 'playlists');
    $('settingsView').classList.toggle('hidden', sec !== 'settings');
    if (sec === 'settings') syncSettingsUI();
    render();
  }

  function render() {
    updateBadges();
    if (state.section === 'playlists') return renderPlaylists();
    if (state.section === 'settings') return;
    const map = { live: t('navLive'), movies: t('navMovies'), series: t('navSeries'), favorites: t('navFavorites') };
    $('sectionTitle').textContent = map[state.section] || '';
    renderCategories();
    renderGrid();
  }

  function selectCategory(catId) {
    state.selectedCategory = catId;
    $('seriesDetail').classList.add('hidden');
    $('mediaGrid').classList.remove('hidden');
    document.querySelectorAll('#categoryList .cat-btn').forEach(btn => btn.classList.toggle('active', btn.dataset.catId === String(catId)));
    renderGrid();
  }

  function renderCategories() {
    const el = $('categoryList');
    el.innerHTML = '';
    if (state.section === 'favorites') {
      const b = document.createElement('button');
      b.className = 'cat-btn active';
      b.dataset.catId = 'all';
      b.innerHTML = `<span>${t('navFavorites')}</span><span class="cat-count">${state.favorites.length}</span>`;
      el.appendChild(b);
      return;
    }
    const items = state.data[state.section] || [];
    const counts = {};
    items.forEach(it => { counts[String(it.categoryId)] = (counts[String(it.categoryId)] || 0) + 1; });

    const allBtn = document.createElement('button');
    allBtn.className = `cat-btn ${state.selectedCategory === 'all' ? 'active' : ''}`;
    allBtn.dataset.catId = 'all';
    allBtn.innerHTML = `<span>${t('allCategories')}</span><span class="cat-count">${items.length}</span>`;
    allBtn.onclick = () => selectCategory('all');
    el.appendChild(allBtn);

    let cats = state.data.categories[state.section] || [];
    if (!cats.length && items.length) {
      const seen = new Set();
      cats = items.map(it => ({ category_id: String(it.categoryId), category_name: it.categoryName }))
                  .filter(c => !seen.has(c.category_id) && seen.add(c.category_id));
    }
    cats.forEach(c => {
      const id = String(c.category_id);
      const b = document.createElement('button');
      b.className = `cat-btn ${state.selectedCategory === id ? 'active' : ''}`;
      b.dataset.catId = id;
      b.innerHTML = `<span>${c.category_name}</span><span class="cat-count">${counts[id] || 0}</span>`;
      b.onclick = () => selectCategory(id);
      el.appendChild(b);
    });
  }

  function highlightPreviewCard() {
    const activeId = (state.isMiniPreview && state.playingItem) ? state.playingItem.id : null;
    document.querySelectorAll('#mediaGrid .media-card').forEach(card => {
      const isMatch = activeId && card.dataset.itemId === activeId;
      card.classList.toggle('is-previewing', !!isMatch);
      const pill = card.querySelector('.preview-pill');
      if (isMatch && !pill) {
        const sp = document.createElement('span');
        sp.className = 'preview-pill';
        sp.textContent = '▶ LIVE';
        card.appendChild(sp);
      } else if (!isMatch && pill) {
        pill.remove();
      }
    });
  }

  function renderGrid() {
    const grid = $('mediaGrid'), empty = $('emptyBox');
    grid.innerHTML = '';
    grid.classList.toggle('vod-grid', state.section === 'movies' || state.section === 'series');
    if (state.loading) { empty.classList.remove('hidden'); $('emptyTitle').textContent = t('loading'); $('emptyDesc').textContent = ''; return; }
    if (!activePl() && state.section !== 'favorites') {
      empty.classList.remove('hidden'); $('emptyTitle').textContent = t('noPlaylistLoaded'); $('emptyDesc').textContent = t('noPlaylistHint'); return;
    }
    let items = state.section === 'favorites' ? state.favorites : (state.data[state.section] || []);
    if (state.section !== 'favorites' && state.selectedCategory !== 'all') items = items.filter(it => String(it.categoryId) === String(state.selectedCategory));
    const q = state.searchQuery.trim().toLowerCase();
    if (q) items = items.filter(it => (it.name || '').toLowerCase().includes(q));
    if (!items.length) { empty.classList.remove('hidden'); $('emptyTitle').textContent = t('empty'); $('emptyDesc').textContent = ''; return; }

    empty.classList.add('hidden');
    const visibleItems = items.slice(0, 250);
    const frag = document.createDocumentFragment();
    visibleItems.forEach((item, idx) => {
      const card = document.createElement('div');
      card.className = 'media-card';
      card.dataset.itemId = item.id;
      const isPoster = item.type === 'movies' || item.type === 'series';
      card.innerHTML = `
        <div class="media-thumb ${isPoster ? 'poster' : ''}">
          ${item.logo ? `<img src="${item.logo}" loading="lazy" alt="" onerror="this.style.display='none'">` : ''}
        </div>
        <div class="media-body">
          <div class="media-title">${item.name}</div>
          <div class="media-meta">${item.categoryName || ''}</div>
        </div>
      `;
      card.onclick = () => onItemSelect(item, visibleItems, idx);
      frag.appendChild(card);
    });
    grid.appendChild(frag);
    highlightPreviewCard();
  }

  async function onItemSelect(item, list, idx) {
    if (item.type === 'series' && item.sourceType === 'xtream') return openSeries(item);

    if (item.type === 'live') {
      if (state.isMiniPreview && state.playingItem && state.playingItem.id === item.id) {
        enterFullscreen();
        return;
      }
      state.currentList = Array.isArray(list) ? list : [item];
      state.currentIndex = typeof idx === 'number' ? idx : 0;
      playItem(item, true);
      return;
    }

    state.currentList = Array.isArray(list) ? list : [item];
    state.currentIndex = typeof idx === 'number' ? idx : 0;
    playItem(item, false);
  }

  async function openSeries(s) {
    const pl = activePl();
    if (!pl) return;
    const box = $('seriesDetail');
    $('mediaGrid').classList.add('hidden');
    box.classList.remove('hidden');
    box.innerHTML = `<p>${t('loading')}</p>`;
    try {
      const info = await window.NafeaAPI.getSeriesInfo(pl, s.seriesId);
      const epsMap = info.episodes || {};
      const seasons = Object.keys(epsMap).sort((a, b) => Number(a) - Number(b));
      let cur = seasons[0] || '';
      const draw = () => {
        const eps = epsMap[cur] || [];
        box.innerHTML = `
          <div class="card-box">
            <div><button class="btn" id="btnBackSer">← ${t('backToSeries')}</button></div>
            <h2>${s.name}</h2>
            <p style="color:var(--text-secondary);font-size:0.85rem;">${s.plot || ''}</p>
            <div style="display:flex;flex-wrap:wrap;gap:10px;" id="serTabs"></div>
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px;" id="serEps"></div>
          </div>
        `;
        box.querySelector('#btnBackSer').onclick = () => { box.classList.add('hidden'); $('mediaGrid').classList.remove('hidden'); };
        const tabs = box.querySelector('#serTabs');
        seasons.forEach(sk => {
          const b = document.createElement('button');
          b.className = `btn ${sk === cur ? 'btn-primary' : ''}`;
          b.textContent = `${t('season')} ${sk}`;
          b.onclick = () => { cur = sk; draw(); };
          tabs.appendChild(b);
        });
        const epEl = box.querySelector('#serEps');
        const epItems = eps.map(ep => ({
          id: `ep_${ep.id}`, streamId: ep.id, type: 'episode',
          name: `${s.name} S${cur}E${ep.episode_num}`,
          containerExt: ep.container_extension || 'mp4', sourceType: 'xtream'
        }));
        eps.forEach((ep, idx) => {
          const b = document.createElement('button');
          b.className = 'btn';
          b.style.textAlign = 'start';
          b.textContent = `${t('episode')} ${ep.episode_num}: ${ep.title || ''}`;
          b.onclick = () => { state.currentList = epItems; state.currentIndex = idx; playItem(epItems[idx], false); };
          epEl.appendChild(b);
        });
      };
      draw();
    } catch (err) { box.innerHTML = `<p style="color:var(--danger);">${err.message}</p>`; }
  }

  let hudTimer = null;
  function showHud(ms = 3200) {
    $('tvHud').classList.remove('faded');
    clearTimeout(hudTimer);
    hudTimer = setTimeout(() => {
      if (!state.isDraggingSeek) $('tvHud').classList.add('faded');
    }, ms);
  }

  function updatePlayerTime() {
    const v = $('tvVideo');
    const isLive = state.playingItem && state.playingItem.type === 'live';
    $('btnPlayPause').textContent = v.paused ? '▶' : '⏸';
    if (isLive || !isFinite(v.duration) || v.duration <= 0) {
      $('tvTimeDisplay').textContent = isLive ? 'LIVE' : fmtTime(v.currentTime);
      $('tvProgressFill').style.width = isLive ? '100%' : '0%';
      return;
    }
    $('tvTimeDisplay').textContent = `${fmtTime(v.currentTime)} / ${fmtTime(v.duration)}`;
    const pct = Math.min(100, Math.max(0, (v.currentTime / v.duration) * 100));
    $('tvProgressFill').style.width = pct + '%';
  }

  function seekBy(delta) {
    const v = $('tvVideo');
    if (!v || !isFinite(v.duration) || v.duration <= 0) return;
    v.currentTime = Math.min(v.duration, Math.max(0, v.currentTime + delta));
    updatePlayerTime();
    showHud(3500);
  }

  function seekToClientX(clientX) {
    const v = $('tvVideo');
    if (!v || !isFinite(v.duration) || v.duration <= 0) return;
    const rect = $('tvProgressTrack').getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    v.currentTime = ratio * v.duration;
    updatePlayerTime();
    showHud(3500);
  }

  function togglePlayPause() {
    const v = $('tvVideo');
    if (!v) return;
    if (v.paused) { v.play().catch(() => {}); $('btnPlayPause').textContent = '⏸'; }
    else { v.pause(); $('btnPlayPause').textContent = '▶'; }
    showHud(3500);
  }

  function toggleOsFullscreen() {
    if (!document.fullscreenElement) $('tvPlayerOverlay').requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  }

  function destroyEngines() {
    clearTimeout(switchTimer);
    if (hlsInstance) {
      try { hlsInstance.stopLoad(); hlsInstance.detachMedia(); hlsInstance.destroy(); } catch (_) {}
      hlsInstance = null;
    }
    if (mpegtsPlayer) {
      try { mpegtsPlayer.pause(); mpegtsPlayer.unload(); mpegtsPlayer.detachMediaElement(); mpegtsPlayer.destroy(); } catch (_) {}
      mpegtsPlayer = null;
    }
    const v = $('tvVideo');
    if (v) {
      v.onerror = null;
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
    if (isLocal()) fetch('/stop').catch(() => {});
  }

  function getAltUrl(url) {
    if (/\.m3u8(\?|$)/i.test(url)) return url.replace(/\.m3u8(\?|$)/i, '.ts$1');
    if (/\.ts(\?|$)/i.test(url)) return url.replace(/\.ts(\?|$)/i, '.m3u8$1');
    return null;
  }

  function attachStream(url, isLive, isFallback = false) {
    const token = ++playToken;
    destroyEngines();

    // 250ms gap after /stop ensures single-connection IPTV servers accept the new channel cleanly
    switchTimer = setTimeout(() => {
      if (token !== playToken) return;
      const v = $('tvVideo');
      const low = url.toLowerCase();

      const tryFallback = () => {
        if (token !== playToken) return;
        if (!isFallback && isLive) {
          const alt = getAltUrl(url);
          if (alt) return attachStream(alt, isLive, true);
        }
        toast(t('playbackError'));
      };

      // 1. HLS (.m3u8) via local /hls proxy + hls.js
      if (low.includes('.m3u8') && window.Hls && window.Hls.isSupported()) {
        const srcUrl = isLocal() ? `/hls?url=${encodeURIComponent(url)}` : url;
        hlsInstance = new window.Hls({
          enableWorker: true,
          lowLatencyMode: false,
          maxBufferLength: 20,
          manifestLoadingTimeOut: 12000,
          levelLoadingTimeOut: 12000
        });
        hlsInstance.loadSource(srcUrl);
        hlsInstance.attachMedia(v);
        hlsInstance.on(window.Hls.Events.MANIFEST_PARSED, () => {
          if (token === playToken) v.play().catch(() => {});
        });
        hlsInstance.on(window.Hls.Events.ERROR, (_, data) => {
          if (token !== playToken) return;
          if (data.fatal) {
            if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) hlsInstance.recoverMediaError();
            else tryFallback();
          }
        });
        return;
      }

      // 2. MPEG-TS (.ts) via local /stream proxy + mpegts.js
      if (low.includes('.ts') && window.mpegts && window.mpegts.isSupported()) {
        const srcUrl = isLocal() ? `/stream?url=${encodeURIComponent(url)}` : url;
        mpegtsPlayer = window.mpegts.createPlayer({
          type: 'mpegts',
          isLive: isLive,
          url: srcUrl
        }, {
          enableWorker: true,
          enableStashBuffer: true,
          stashInitialSize: 256,
          lazyLoadMaxDuration: 180,
          seekType: 'range'
        });
        mpegtsPlayer.attachMediaElement(v);
        mpegtsPlayer.load();
        mpegtsPlayer.play().catch(() => {});
        mpegtsPlayer.on(window.mpegts.Events.ERROR, () => tryFallback());
        return;
      }

      // 3. Direct HTML5 Video (MP4 / MKV / VOD)
      v.src = url;
      v.onerror = () => tryFallback();
      v.play().catch(() => {});
    }, 250);
  }

  function enterFullscreen() {
    if (!state.playingItem) return;
    state.isMiniPreview = false;
    const overlay = $('tvPlayerOverlay');
    overlay.classList.remove('mini-mode');
    overlay.classList.remove('hidden');
    highlightPreviewCard();
    showHud(3500);
  }

  function zapChannel(step) {
    if (!state.playingItem || !state.currentList.length || state.currentList.length < 2) return;
    const len = state.currentList.length;
    state.currentIndex = (state.currentIndex + step + len) % len;
    playItem(state.currentList[state.currentIndex], state.isMiniPreview);
  }

  function playItem(item, miniMode = false) {
    const url = window.NafeaAPI.buildUrl(item, activePl() || {}, state.settings);
    if (!url) return;
    state.playingItem = item;
    state.isMiniPreview = !!miniMode;

    const isLive = item.type === 'live';
    const overlay = $('tvPlayerOverlay');
    overlay.classList.remove('hidden');
    overlay.classList.toggle('mini-mode', state.isMiniPreview);

    $('tvPlayerTitle').textContent = item.name;
    $('miniTitle').textContent = item.name;
    $('tvProgressTrack').classList.toggle('hidden', isLive);
    $('tvTransport').classList.toggle('hidden', isLive);
    $('tvLiveNav').classList.toggle('hidden', !isLive || state.currentList.length < 2);
    $('hudZapHint').classList.toggle('hidden', !isLive || state.currentList.length < 2);
    $('btnPlayPause').textContent = '⏸';
    $('tvTimeDisplay').textContent = isLive ? 'LIVE' : '00:00 / 00:00';
    $('tvProgressFill').style.width = '0%';

    highlightPreviewCard();
    attachStream(url, isLive, false);
    if (!state.isMiniPreview) showHud(3500);
  }

  function stopPlayer() {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    ++playToken;
    destroyEngines();
    const overlay = $('tvPlayerOverlay');
    overlay.classList.add('hidden');
    overlay.classList.remove('mini-mode');
    state.playingItem = null;
    state.isMiniPreview = false;
    highlightPreviewCard();
  }

  function toggleFavCurrent() {
    const item = state.playingItem;
    if (!item) return;
    const exists = state.favorites.some(f => f.id === item.id);
    if (exists) state.favorites = state.favorites.filter(f => f.id !== item.id);
    else state.favorites.unshift(item);
    save(); updateBadges(); toast(t('favToggle'));
  }

  async function loadPlaylist(id) {
    const pl = state.playlists.find(p => p.id === id);
    if (!pl) return;
    state.activePlaylistId = pl.id; state.loading = true; render();
    try {
      state.data = pl.type === 'xtream' ? await window.NafeaAPI.loadXtream(pl) : await window.NafeaAPI.loadM3U(pl);
      state.loading = false; save(); render();
    } catch (e) { state.loading = false; toast(e.message || 'Load error'); render(); }
  }

  function renderPlaylists() {
    const el = $('playlistList');
    el.innerHTML = '';
    if (!state.playlists.length) { el.innerHTML = `<div class="empty-box"><h3>${t('noPlaylistLoaded')}</h3><p>${t('noPlaylistHint')}</p></div>`; return; }
    state.playlists.forEach(pl => {
      const box = document.createElement('div');
      box.className = 'card-box';
      box.innerHTML = `
        <h3>${pl.name}</h3>
        <p style="font-size:0.8rem;color:var(--text-muted);">${pl.type === 'xtream' ? pl.host : pl.url}</p>
        <div style="display:flex;gap:10px;">
          <button class="btn btn-primary" data-act="load">${t('openPlaylist')}</button>
          <button class="btn btn-danger" data-act="del">${t('deletePlaylist')}</button>
        </div>
      `;
      box.querySelector('[data-act="load"]').onclick = () => { switchSection('live'); loadPlaylist(pl.id); };
      box.querySelector('[data-act="del"]').onclick = () => {
        state.playlists = state.playlists.filter(x => x.id !== pl.id);
        if (state.activePlaylistId === pl.id) {
          state.activePlaylistId = null;
          state.data = { live: [], movies: [], series: [], categories: { live: [], movies: [], series: [] } };
        }
        save(); render();
      };
      el.appendChild(box);
    });
  }

  function bind() {
    document.querySelectorAll('.nav-item').forEach(b => b.onclick = () => switchSection(b.dataset.section));
    $('searchInput').oninput = (e) => { state.searchQuery = e.target.value; renderGrid(); };
    $('btnLang').onclick = () => { state.settings.lang = state.settings.lang === 'ar' ? 'en' : 'ar'; save(); applyLang(); };
    $('btnAddModal').onclick = () => $('addModal').classList.remove('hidden');
    $('btnEmptyAdd').onclick = () => $('addModal').classList.remove('hidden');
    $('btnCancelModal').onclick = () => $('addModal').classList.add('hidden');
    $('btnStopPlayer').onclick = (e) => { e.stopPropagation(); stopPlayer(); };
    $('btnFavPlayer').onclick = (e) => { e.stopPropagation(); toggleFavCurrent(); };
    $('btnPrevCh').onclick = (e) => { e.stopPropagation(); zapChannel(-1); };
    $('btnNextCh').onclick = (e) => { e.stopPropagation(); zapChannel(1); };
    $('btnPlayPause').onclick = (e) => { e.stopPropagation(); togglePlayPause(); };
    $('btnRw30').onclick = (e) => { e.stopPropagation(); seekBy(-30); };
    $('btnRw10').onclick = (e) => { e.stopPropagation(); seekBy(-10); };
    $('btnFw10').onclick = (e) => { e.stopPropagation(); seekBy(10); };
    $('btnFw30').onclick = (e) => { e.stopPropagation(); seekBy(30); };
    $('btnOsFullscreen').onclick = (e) => { e.stopPropagation(); toggleOsFullscreen(); };
    $('btnMiniExpand').onclick = (e) => { e.stopPropagation(); enterFullscreen(); };
    $('btnMiniClose').onclick = (e) => { e.stopPropagation(); stopPlayer(); };

    const video = $('tvVideo');
    video.ontimeupdate = updatePlayerTime;
    video.onloadedmetadata = updatePlayerTime;
    video.onplay = updatePlayerTime;
    video.onpause = updatePlayerTime;

    $('volSlider').oninput = (e) => { e.stopPropagation(); video.volume = Number(e.target.value); };

    $('tvPlayerOverlay').onclick = () => {
      if (state.isMiniPreview) enterFullscreen();
      else showHud(3500);
    };
    $('tvPlayerOverlay').ondblclick = () => { if (!state.isMiniPreview) toggleOsFullscreen(); };
    $('tvPlayerOverlay').onmousemove = () => { if (!state.isMiniPreview) showHud(3000); };

    const track = $('tvProgressTrack');
    track.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      state.isDraggingSeek = true;
      seekToClientX(e.clientX);
    });
    window.addEventListener('mousemove', (e) => { if (state.isDraggingSeek) seekToClientX(e.clientX); });
    window.addEventListener('mouseup', () => { if (state.isDraggingSeek) { state.isDraggingSeek = false; showHud(3000); } });

    document.querySelectorAll('#grpLang .opt-btn').forEach(b => b.onclick = () => { state.settings.lang = b.dataset.val; syncSettingsUI(); });
    document.querySelectorAll('#grpLiveFormat .opt-btn').forEach(b => b.onclick = () => { state.settings.liveFormat = b.dataset.val; syncSettingsUI(); });
    document.querySelectorAll('#grpVodFormat .opt-btn').forEach(b => b.onclick = () => { state.settings.vodFormat = b.dataset.val; syncSettingsUI(); });
    $('btnSaveSettings').onclick = () => { save(); applyLang(); toast(t('settingsSaved')); };

    document.querySelectorAll('.tab-btn').forEach(b => b.onclick = () => {
      state.modalTab = b.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach(x => x.classList.toggle('btn-primary', x === b));
      $('tabXtream').classList.toggle('hidden', state.modalTab !== 'xtream');
      $('tabM3u').classList.toggle('hidden', state.modalTab !== 'm3u');
    });

    $('btnSubmitPl').onclick = () => {
      const name = $('plName').value.trim() || `Playlist ${state.playlists.length + 1}`;
      const id = 'pl_' + Date.now();
      let pl = null;
      if (state.modalTab === 'xtream') {
        const host = $('plHost').value.trim(), username = $('plUser').value.trim(), password = $('plPass').value.trim();
        if (!host || !username || !password) return toast('Fill all Xtream fields');
        pl = { id, name, type: 'xtream', host, username, password };
      } else {
        const url = $('plM3uUrl').value.trim();
        if (!url) return toast('Enter M3U URL');
        pl = { id, name, type: 'm3u', url };
      }
      state.playlists.unshift(pl); save(); $('addModal').classList.add('hidden'); switchSection('live'); loadPlaylist(id);
    };

    window.addEventListener('keydown', (e) => {
      const tag = document.activeElement ? document.activeElement.tagName : '';
      if (tag === 'INPUT') return;

      const playerOpen = !$('tvPlayerOverlay').classList.contains('hidden');
      if (playerOpen && !state.isMiniPreview) {
        const isLive = state.playingItem && state.playingItem.type === 'live';
        if (e.key === 'Escape') { e.preventDefault(); stopPlayer(); return; }
        if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleOsFullscreen(); return; }
        if (e.key === ' ') { e.preventDefault(); togglePlayPause(); return; }
        if (isLive) {
          if (e.key === 'ArrowRight' || e.key === 'PageUp') { e.preventDefault(); zapChannel(1); return; }
          if (e.key === 'ArrowLeft' || e.key === 'PageDown') { e.preventDefault(); zapChannel(-1); return; }
        } else {
          if (e.key === 'ArrowRight') { e.preventDefault(); seekBy(10); return; }
          if (e.key === 'ArrowLeft') { e.preventDefault(); seekBy(-10); return; }
        }
        return;
      }

      if (e.key === 'Escape') {
        if (!$('addModal').classList.contains('hidden')) { $('addModal').classList.add('hidden'); return; }
        if (!$('seriesDetail').classList.contains('hidden')) { $('seriesDetail').classList.add('hidden'); $('mediaGrid').classList.remove('hidden'); return; }
        if (state.isMiniPreview) { stopPlayer(); return; }
      }
    });
  }

  (async () => {
    await load();
    bind();
    applyLang();
    if (state.activePlaylistId) loadPlaylist(state.activePlaylistId);
  })();
  if (state.activePlaylistId) loadPlaylist(state.activePlaylistId);
})();
