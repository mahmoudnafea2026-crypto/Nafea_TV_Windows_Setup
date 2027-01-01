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
    if (!el) return;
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
      if (!raw || raw.trim() === '{}') raw = localStorage.getItem(KEY);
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
    $('btnLang').textContent = t('langToggle');$('btnPrevCh').textContent = t('prevCh');
    $('btnNextCh').textContent = t('nextCh');$('hudZapHint').textContent = t('zapHint');
    $('miniHint').textContent = t('miniHint');$('btnMiniExpand').textContent = t('expandBtn');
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
    $('seriesDetail').classList.add('hidden');$('mediaGrid').classList.remove('hidden');
    document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.section === sec));
    $('browserView').classList.toggle('hidden', sec === 'playlists' || sec === 'settings');
    $('playlistsView').classList.toggle('hidden', sec !== 'playlists');$('settingsView').classList.toggle('hidden', sec !== 'settings');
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
    $('seriesDetail').classList.add('hidden');$('mediaGrid').classList.remove('hidden');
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
    const grid = $('mediaGrid'), empty =$('emptyBox');
    grid.innerHTML = '';
    grid.classList.toggle('vod-grid', state.section === 'movies' || state.section === 'series');
    if (state.loading) { empty.classList.remove('hidden'); $('emptyTitle').textContent = t('loading');$('emptyDesc').textContent = ''; return; }
    if (!activePl() && state.section !== 'favorites') {
      empty.classList.remove('hidden'); $('emptyTitle').textContent = t('noPlaylistLoaded');$('emptyDesc').textContent = t('noPlaylistHint'); return;
    }
    let items = state.section === 'favorites' ? state.favorites : (state.data[state.section] || []);
    if (state.section !== 'favorites' && state.selectedCategory !== 'all') items = items.filter(it => String(it.categoryId) === String(state.selectedCategory));
    const q = state.searchQuery.trim().toLowerCase();
    if (q) items = items.filter(it => (it.name || '').toLowerCase().includes(q));
    if (!items.length) { empty.classList.remove('hidden'); $('emptyTitle').textContent = t('empty');$('emptyDesc').textContent = ''; return; }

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
    const box = $('seriesDetail');$('mediaGrid').classList.add('hidden');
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
          b.textContent
