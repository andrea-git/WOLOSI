(() => {
  'use strict';

  const STORE_KEY = 'workout-logbook:v1';
  const PIN_KEY = 'workout-logbook:pin';
  const API_URL = '/api/logbook';

  const state = {
    plan: null,
    activeDayId: 'G1',
    date: localDateISO(),
    referenceDate: localDateISO(),
    referenceDayId: null,
    unlockedHistory: null,
    historicalVariantViews: new Map(),
    store: loadLocalStore(),
    cloudBusy: false,
    syncReady: false,
    syncBase: loadSyncBase(),
    syncVersion: loadSyncVersion(),
    cloudError: false,
    idEditContext: null,
    nameEditContext: null,
    historyContext: null,
    photoCheckedSlots: new Set(),
    cameraContext: null,
    cameraStream: null,
    stopwatch: {
      elapsedMs: 0,
      startedAt: null,
      running: false,
      intervalId: null,
    },
    totalTimerIntervalId: null,
    startupTarget: null,
  };

  const els = {
    tabs: document.getElementById('tabs'),
    dayName: document.getElementById('dayName'),
    dateInput: document.getElementById('dateInput'),
    exerciseList: document.getElementById('exerciseList'),
    template: document.getElementById('exerciseTemplate'),
    exportBtn: document.getElementById('exportBtn'),
    importBtn: document.getElementById('importBtn'),
    importFile: document.getElementById('importFile'),
    syncStatus: document.getElementById('syncStatus'),
    idModal: document.getElementById('idModal'),
    idModalInput: document.getElementById('idModalInput'),
    idModalSave: document.getElementById('idModalSave'),
    idModalCancel: document.getElementById('idModalCancel'),
    idModalClose: document.getElementById('idModalClose'),
    nameModal: document.getElementById('nameModal'),
    nameModalInput: document.getElementById('nameModalInput'),
    nameModalSave: document.getElementById('nameModalSave'),
    nameModalCancel: document.getElementById('nameModalCancel'),
    nameModalClose: document.getElementById('nameModalClose'),
    cameraModal: document.getElementById('cameraModal'),
    cameraPreview: document.getElementById('cameraPreview'),
    cameraStatus: document.getElementById('cameraStatus'),
    cameraCaptureBtn: document.getElementById('cameraCaptureBtn'),
    cameraLibraryBtn: document.getElementById('cameraLibraryBtn'),
    cameraModalClose: document.getElementById('cameraModalClose'),
    photoModal: document.getElementById('photoModal'),
    photoModalImage: document.getElementById('photoModalImage'),
    photoModalClose: document.getElementById('photoModalClose'),
    historyModal: document.getElementById('historyModal'),
    historyModalTitle: document.getElementById('historyModalTitle'),
    historyModalMeta: document.getElementById('historyModalMeta'),
    historyModalScroller: document.getElementById('historyModalScroller'),
    historyModalClose: document.getElementById('historyModalClose'),
    historyLoadMore: document.getElementById('historyLoadMore'),
    workoutStartBtn: document.getElementById('workoutStartBtn'),
    workoutEndBtn: document.getElementById('workoutEndBtn'),
    workoutPauseBtn: document.getElementById('workoutPauseBtn'),
    workoutTotalDisplay: document.getElementById('workoutTotalDisplay'),
    workoutTotalDisplayTop: document.getElementById('workoutTotalDisplayTop'),
  };

  const updateRestAlerts = setupRestAlerts();
  init();

  async function init() {
    wireGlobalEvents();
    const sessionBar = document.querySelector('.session-sticky');
    const restBar = document.querySelector('.rest-sticky');
    const alignRestBar = () => {
      restBar.style.setProperty('--session-height', sessionBar.getBoundingClientRect().height + 'px');
    };
    alignRestBar();
    new ResizeObserver(alignRestBar).observe(sessionBar);
    setupStopwatch(restBar);
    updateDateButton();
    setSyncStatus('Cloud…', 'working');

    try {
      const response = await fetch('./workout.json', { cache: 'no-store' });
      if (!response.ok) throw new Error('Impossibile caricare workout.json');
      state.plan = await response.json();
      state.activeDayId = state.plan.days?.[0]?.id || 'G1';

      await initializeCloudStore();
      state.unlockedHistory = null;
      selectStartupPosition();
      state.referenceDate = state.date;
      state.referenceDayId = state.activeDayId;
      render();
      scrollToStartupTarget();
      updateSyncUI();
    } catch (error) {
      els.exerciseList.innerHTML = `<div class="empty">${escapeHtml(error.message || 'Errore caricamento scheda')}</div>`;
    }
  }

  function buildShareText(day, session) {
    const lines = ['*' + day.id + ' — ' + day.name + '*', ''];
    let total = 0;
    let optional = 0;
    day.exercises.forEach((exercise, index) => {
      const variant = selectedVariant(day, exercise, session);
      const name = String(variant.override.name || exercise.name || '').trim() || exercise.name;
      const count = normalizeExerciseLog(session?.exercises?.[variant.id], exercise.sets).setCount;
      lines.push((index + 1) + '. ' + name + ' — ' + count + ' × ' + exercise.reps
        + (exercise.failure ? ' ' + exercise.failure : '') + (exercise.optional ? ' (opzionale)' : ''));
      if (exercise.optional) optional += count;
      else total += count;
    });
    lines.push('', '*Totale: ' + total + ' serie' + (optional ? ' (+ ' + optional + ' opzionali)' : '') + '*');
    return lines.join('\n');
  }

  async function shareWorkout() {
    const day = state.plan?.days?.find(d => d.id === state.activeDayId);
    if (!day) return;
    const session = state.store.sessions.find(s => s.dayId === day.id && s.date === state.date);
    const text = buildShareText(day, session);
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ text });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }
    window.location.assign('https://wa.me/?text=' + encodeURIComponent(text));
  }

  function wireGlobalEvents() {
    document.getElementById('shareWorkoutBtn')?.addEventListener('click', shareWorkout);
    document.getElementById('analyticsTrendBtn').addEventListener('click',()=>openAnalytics('trend'));
    document.getElementById('analyticsDistributionBtn').addEventListener('click',()=>openAnalytics('distribution'));
    // Native date inputs cannot disable individual historical dates.
    const dateButton = document.createElement('button');
    dateButton.type = 'button';
    dateButton.id = els.dateInput.id;
    dateButton.className = 'session-date-button';
    dateButton.setAttribute('aria-haspopup', 'dialog');
    els.dateInput.replaceWith(dateButton);
    els.dateInput = dateButton;
    updateDateButton();
    dateButton.addEventListener('click', openDatePicker);
    document.getElementById('historyUnlockBtn').addEventListener('click', () => {
      if (!canLockSession()) return;
      if (state.unlockedHistory === sessionKey()) state.unlockedHistory = null;
      else {
        if (!confirm('Modificare ' + (isHistorical() ? 'lo storico ' : 'la sessione conclusa ') + state.activeDayId + ' del ' + state.date.split('-').reverse().join('/') + '?')) return;
        state.unlockedHistory = sessionKey();
      }
      renderExercises();
    });
    document.getElementById('goTodayBtn').addEventListener('click', () => {
      if (!state.plan?.days?.length) return;
      state.unlockedHistory = null;
      selectStartupPosition();
      state.referenceDate = state.date;
      state.referenceDayId = state.activeDayId;
      render();
      scrollToStartupTarget();
    });

    document.getElementById('manualSyncBtn')?.addEventListener('click', syncNow);
    document.getElementById('discardSyncBtn')?.addEventListener('click', discardLocalChanges);
    els.exportBtn.addEventListener('click', exportBackup);
    els.importBtn.addEventListener('click', () => els.importFile.click());
    els.importFile.addEventListener('change', importBackup);

    els.idModalCancel.addEventListener('click', closeIdModal);
    els.idModalClose.addEventListener('click', closeIdModal);
    els.idModal.addEventListener('click', (event) => {
      if (event.target === els.idModal) closeIdModal();
    });
    els.idModalSave.addEventListener('click', saveEditedId);
    els.idModalInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        saveEditedId();
      }
      if (event.key === 'Escape') closeIdModal();
    });

    els.nameModalCancel.addEventListener('click', closeNameModal);
    els.nameModalClose.addEventListener('click', closeNameModal);
    els.nameModal.addEventListener('click', (event) => {
      if (event.target === els.nameModal) closeNameModal();
    });
    els.nameModalSave.addEventListener('click', saveEditedName);
    els.nameModalInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        saveEditedName();
      }
      if (event.key === 'Escape') closeNameModal();
    });

    els.cameraModalClose.addEventListener('click', closeCameraModal);
    els.cameraModal.addEventListener('click', (event) => {
      if (event.target === els.cameraModal) closeCameraModal();
    });
    els.cameraCaptureBtn.addEventListener('click', captureCameraPhoto);
    els.cameraLibraryBtn.addEventListener('click', () => {
      const fileInput = state.cameraContext?.fileInput;
      closeCameraModal();
      if (fileInput) fileInput.click();
    });

    els.photoModalClose.addEventListener('click', closePhotoModal);
    els.photoModal.addEventListener('click', (event) => {
      if (event.target === els.photoModal) closePhotoModal();
    });

    els.historyModalClose.addEventListener('click', closeHistoryModal);
    els.historyModal.addEventListener('click', (event) => {
      if (event.target === els.historyModal) closeHistoryModal();
    });
    els.historyLoadMore.addEventListener('click', () => {
      if (!state.historyContext) return;
      state.historyContext.limit += 10;
      renderExtendedHistory();
    });

    els.workoutStartBtn.addEventListener('click', startWorkoutTimer);
    els.workoutEndBtn.addEventListener('click', endWorkoutTimer);
    const reset = document.createElement('button');
    reset.id = 'resetTodayBtn';
    reset.type = 'button';
    reset.hidden = true;
    reset.style.cssText = 'width:100%;margin:0 0 10px;padding:10px;border:1px solid #ef4444;border-radius:8px;background:#ef444415;color:inherit;font-weight:700;cursor:pointer';
    reset.addEventListener('click', resetTodayWorkout);
    els.workoutStartBtn.parentElement.after(reset);
    els.workoutPauseBtn?.addEventListener('click', toggleWorkoutPause);
  }

  async function initializeCloudStore() {
    state.cloudBusy = true;
    updateSyncUI();
    try {
      await reconcileCloud();
      state.cloudError = false;
    } catch (error) {
      console.error(error);
      state.cloudError = true;
      state.syncErrorMessage = error.message || 'Cloud non disponibile';
    } finally {
      state.cloudBusy = false;
      state.syncReady = true;
      updateSyncUI();
    }
  }

  async function fetchRemoteStore(forceDownload = false) {
    const headers = {};
    if (!forceDownload && state.syncBase && state.syncVersion) headers['X-Logbook-Version'] = state.syncVersion;
    const response = await apiFetch({ method: 'GET', cache: 'no-store', headers });
    if (response.status === 404) {
      if (forceDownload) throw new Error('Storico cloud non trovato');
      if (state.syncBase?.sessions.length || Object.keys(state.syncBase?.exerciseOverrides || {}).length) throw new Error('Storico cloud non trovato');
      return { data: emptyStore(), version: null };
    }
    if (!response.ok) throw new Error(await responseError(response));
    const payload = await response.json();
    if (payload.unchanged && state.syncBase) return { data: state.syncBase, version: state.syncVersion };
    validateStore(payload.data);
    return { data: payload.data, version: payload.version || null };
  }

  function checkSyncConflicts(base, remote, changes) {
    if (!base) return;
    const old = new Map(base.sessions.map(s => [s.id, s]));
    const now = new Map(remote.sessions.map(s => [s.id, s]));
    for (const local of changes.sessions) {
      const prior = old.get(local.id), current = now.get(local.id);
      if (!sameValue(prior, current) && !sameValue(local, current)) {
        throw new Error('Conflitto per ' + local.dayId + ' del ' + local.date.split('-').reverse().join('/') + ': versione locale e cloud modificate');
      }
    }
    for (const [key, patch] of Object.entries(changes.exerciseOverrides)) {
      for (const [field, value] of Object.entries(patch)) {
        const previous = base.exerciseOverrides?.[key]?.[field];
        const current = remote.exerciseOverrides?.[key]?.[field];
        const desired = value === null ? undefined : value;
        if (!sameValue(previous, current) && !sameValue(desired, current)) {
          throw new Error('Conflitto configurazione esercizio: ' + key);
        }
      }
    }
  }

  async function reconcileCloud(allowUpload = false) {
    const originalBase = state.syncBase;
    const { data: remote, version } = await fetchRemoteStore();
    const localChanges = syncChanges(state.store, originalBase || remote, !originalBase);
    checkSyncConflicts(originalBase, remote, localChanges);
    state.store = applySyncChanges(remote, localChanges);
    state.syncBase = remote;
    state.syncVersion = version;
    saveLocalStore();

    const changes = pendingSync();
    if (!allowUpload || !hasPending(changes)) return;
    const sent = copySyncData(state.store);
    const response = await apiFetch({
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...changes, manualSync: true, expectedVersion: state.syncVersion,
        expectedSessionVersions: Object.fromEntries(changes.sessions.map(s => [s.id, state.syncBase.sessions.find(b => b.id === s.id)?.updatedAt ?? null])) }),
    });
    if (!response.ok) throw new Error(await responseError(response));
    const payload = await response.json();
    validateStore(payload.data);
    const concurrent = syncChanges(state.store, sent);
    state.store = applySyncChanges(payload.data, concurrent);
    state.syncBase = payload.data;
    state.syncVersion = payload.version || null;
    saveLocalStore();
  }

  function selectStartupPosition() {
    if (!state.plan?.days?.length) return;

    const today = localDateISO();
    const dayIndexById = new Map(state.plan.days.map((day, index) => [day.id, index]));
    const todaysSessions = state.store.sessions
      .filter(s => s.date === today && dayIndexById.has(s.dayId) &&
        (hasAnyData(s) || s.workoutTimer?.startedAt))
      .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
    // Stay on a workout recorded today, even after END or all sets are filled.
    const current = todaysSessions.find(s => s.workoutTimer?.startedAt && !s.workoutTimer.endedAt)
      || todaysSessions[0];
    if (current) {
      const day = state.plan.days[dayIndexById.get(current.dayId)];
      const incomplete = current.workoutTimer?.endedAt ? null : firstIncompleteSet(day, current);
      state.activeDayId = day.id;
      state.date = today;
      state.startupTarget = { dayId: day.id, ...(incomplete || { exerciseId: null, setIndex: 0 }) };
      return;
    }

    // Only advance to the next training day when nothing has been recorded today.
    const latest = state.store.sessions
      .filter(s => dayIndexById.has(s.dayId) && s.date < today && hasAnyData(s))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) ||
        Number(b.updatedAt || 0) - Number(a.updatedAt || 0))[0];
    const nextIndex = latest ? (dayIndexById.get(latest.dayId) + 1) % state.plan.days.length : 0;
    state.activeDayId = state.plan.days[nextIndex].id;
    state.date = today;
    state.startupTarget = { dayId: state.activeDayId, exerciseId: null, setIndex: 0 };
  }

  function firstIncompleteSet(day, session) {
    if (!day || !session) return null;

    for (const exercise of day.exercises) {
      if (exercise.optional) continue;

      const effectiveId = selectedVariant(day, exercise, session).id;
      const log = normalizeExerciseLog(session.exercises?.[effectiveId], exercise.sets);

      for (let i = 0; i < log.setCount; i += 1) {
        const load = String(log.loads?.[i] ?? '').trim();
        const reps = String(log.reps?.[i] ?? '').trim();

        if (!load || !reps) {
          return { exerciseId: effectiveId, setIndex: i };
        }
      }
    }

    return null;
  }

  function scrollBelowSessionBar(element, behavior = 'auto') {
    const sticky = document.querySelector('.session-sticky');
    const height = sticky.getBoundingClientRect().height +
      document.querySelector('.rest-sticky').getBoundingClientRect().height;
    const top = window.scrollY + element.getBoundingClientRect().top - height - 12;
    window.scrollTo({ top: Math.max(0, top), behavior });
  }

  function scrollToStartupTarget() {
    const target = state.startupTarget;
    state.startupTarget = null;
    if (!target || target.dayId !== state.activeDayId) return;

    requestAnimationFrame(() => {
      let element = null;

      if (target.exerciseId) {
        const card = Array.from(document.querySelectorAll('.exercise-card'))
          .find((item) => item.dataset.exerciseId === target.exerciseId);
        // Keep the exercise heading visible when the first set is pending.
        // For resumed exercises, position the actual unfinished set below the sticky bar.
        element = target.setIndex > 0
          ? card?.querySelector(`tbody tr[data-set-index="${target.setIndex}"]`) || card
          : card;
      }

      if (!element) element = els.exerciseList.querySelector('.exercise-card');
      if (!element) return;

      scrollBelowSessionBar(element);
    });
  }

  function render() {
    renderTabs();
    renderExercises();
  }

  function recordedDates(dayId) {
    return [...new Set(state.store.sessions
      .filter(s => s.dayId === dayId && hasAnyData(s) && s.date <= localDateISO())
      .map(s => s.date))].sort();
  }

  function resolveDayDate(dayId) {
    const today = localDateISO();
    const reference = state.referenceDate;
    const latest = recordedDates(dayId).filter(date => date <= reference).pop();
    return dayId === state.referenceDayId && reference === today
      ? today : latest || (reference === today ? today : null);
  }

  function navigateToDay(dayId) {
    if (dayId === state.activeDayId) return false;
    const nextDate = resolveDayDate(dayId);
    if (!nextDate) return false;
    state.unlockedHistory = null;
    state.activeDayId = dayId;
    state.date = nextDate;
    return true;
  }

  function sessionKey() { return state.activeDayId + ':' + state.date; }
  function isHistorical() { return state.date !== localDateISO(); }
  function canLockSession() {
    return isHistorical() || !!state.store.sessions.find(s => s.id === sessionKey())?.workoutTimer?.endedAt;
  }
  function historyLocked() { return canLockSession() && state.unlockedHistory !== sessionKey(); }

  function updateDateButton() {
    const historical = isHistorical();
    const lockable = canLockSession();
    const locked = historyLocked();
    const bar = document.getElementById('sessionDateBar');
    bar.dataset.mode = lockable ? (locked ? 'history' : 'unlocked') : 'today';
    const label = historical ? 'STORICO' : 'OGGI';
    document.getElementById('sessionDateLabel').textContent = label + (lockable ? (locked ? ' · SOLA LETTURA' : ' · MODIFICA ABILITATA') : '') + ' · ' + state.activeDayId;
    const unlock = document.getElementById('historyUnlockBtn');
    unlock.hidden = !lockable;
    unlock.textContent = locked ? 'Sblocca modifica' : 'Blocca modifica';
    document.getElementById('goTodayBtn').hidden = !historical;
    els.dateInput.textContent = state.date.split('-').reverse().join('/') + ' ▾';
    els.dateInput.setAttribute('aria-label', 'Seleziona data: ' + state.date.split('-').reverse().join('/'));
    updateSyncUI();
  }

  function openDatePicker() {
    if (!state.plan) return;
    const today = localDateISO();
    const available = new Set([...recordedDates(state.activeDayId), today]);
    const earliest = [...available].sort()[0].slice(0, 7);
    const latestMonth = today.slice(0, 7);
    let month = state.date.slice(0, 7);
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-label', 'Seleziona data ' + state.activeDayId);
    dialog.style.cssText = 'width:min(340px,90vw);box-sizing:border-box;border:1px solid #94a3b8;border-radius:14px;padding:16px;background:#fff;color:#111827;box-shadow:0 12px 50px #0005';
    const button = (label, action) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = 'min-height:40px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#111827;font-weight:700;font-size:15px';
      b.addEventListener('click', action);
      return b;
    };
    function choose(date) {
      if (!available.has(date)) return;
      state.unlockedHistory = null;
      state.date = date;
      state.referenceDate = date;
      state.referenceDayId = state.activeDayId;
      dialog.close();
      renderTabs();
      renderExercises();
    }
    function shift(delta) {
      const [y, m] = month.split('-').map(Number);
      const d = new Date(y, m - 1 + delta, 1, 12);
      month = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
      draw();
    }
    function draw() {
      dialog.replaceChildren();
      const [y, m] = month.split('-').map(Number);
      const header = document.createElement('div');
      header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px';
      const prev = button('‹', () => shift(-1));
      const next = button('›', () => shift(1));
      prev.setAttribute('aria-label', 'Mese precedente');
      next.setAttribute('aria-label', 'Mese successivo');
      prev.disabled = month <= earliest;
      next.disabled = month >= latestMonth;
      for (const b of [prev, next]) {
        b.style.minWidth = '40px';
        if (b.disabled) b.style.opacity = '.3';
      }
      const title = document.createElement('strong');
      title.textContent = state.activeDayId + ' · ' + new Date(y, m - 1, 1, 12).toLocaleDateString('it-IT', { month:'long', year:'numeric' });
      header.append(prev, title, next);
      const grid = document.createElement('div');
      grid.style.cssText = 'display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;text-align:center';
      for (const day of ['Lu','Ma','Me','Gi','Ve','Sa','Do']) {
        const label = document.createElement('small');
        label.textContent = day;
        grid.append(label);
      }
      const offset = (new Date(y, m - 1, 1, 12).getDay() + 6) % 7;
      for (let i=0;i<offset;i++) grid.append(document.createElement('span'));
      const count = new Date(y, m, 0, 12).getDate();
      for (let i=1;i<=count;i++) {
        const date = month + '-' + String(i).padStart(2, '0');
        const b = button(String(i), () => choose(date));
        b.setAttribute('aria-label', date.split('-').reverse().join('/'));
        b.disabled = !available.has(date);
        if (b.disabled) b.style.cssText += ';opacity:.3;background:#e5e7eb';
        else if (date === state.date) b.style.cssText += ';background:#111827;color:#fff';
        else b.style.cssText += ';background:#e0f2fe;border-color:#0284c7';
        grid.append(b);
      }
      const footer = document.createElement('div');
      footer.style.cssText = 'display:flex;justify-content:space-between;gap:8px;margin-top:14px';
      footer.append(button('Oggi', () => choose(today)), button('Chiudi', () => dialog.close()));
      dialog.append(header, grid, footer);
    }
    dialog.addEventListener('close', () => { dialog.remove(); els.dateInput.focus(); });
    dialog.addEventListener('click', event => { if (event.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
    }});
    draw();
    document.body.append(dialog);
    dialog.showModal();
  }

  function renderTabs() {
    els.tabs.innerHTML = '';
    for (const day of state.plan.days) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = day.id;
      button.className = day.id === state.activeDayId ? 'active' : '';
      button.disabled = day.id !== state.activeDayId && !resolveDayDate(day.id);
      if (button.disabled) {
        button.style.opacity = '.35';
        button.title = 'Nessuna sessione disponibile alla data di riferimento';
      }
      button.addEventListener('click', () => {
        if (!navigateToDay(day.id)) return;
        renderTabs();
        renderExercises();
      });
      els.tabs.appendChild(button);
    }
  }

  function renderExercises() {
    if (!state.plan) return;
    const day = state.plan.days.find((d) => d.id === state.activeDayId);
    if (!day) return;

    updateDateButton();
    els.dayName.replaceChildren();
    els.exerciseList.innerHTML = '';
    const groupTargets = new Set();
    let previousMuscle = null;

    const session = getOrCreateSession(day);
    restoreRestClock(session);
    renderWorkoutTotalTimer(session);
    for (const exercise of day.exercises) {
      const fragment = els.template.content.cloneNode(true);
      const card = fragment.querySelector('.exercise-card');
      fragment.querySelector('.today-head span').textContent = isHistorical() ? shortDate(state.date) : 'Oggi';
      const variant = historyLocked()
        ? availableSlotVariants(day, exercise, session).find(v => v.key === state.historicalVariantViews.get(sessionKey() + ':' + exerciseSlotKey(day, exercise))) || selectedVariant(day, exercise, session)
        : selectedVariant(day, exercise, session);
      const slotKey = variant.key;
      const override = variant.override;
      const effectiveId = variant.id;
      const previous = getPreviousSessions(day.id, state.date, 3, effectiveId);
      setupVariantCarousel(card, day, exercise, session, variant);
      const displayName = String(override.name || exercise.name || '').trim() || exercise.name;
      const current = normalizeExerciseLog(session.exercises[effectiveId], exercise.sets);
      const prev1 = normalizeExerciseLog(previous[0]?.exercises?.[effectiveId], exercise.sets);
      const prev2 = normalizeExerciseLog(previous[1]?.exercises?.[effectiveId], exercise.sets);
      const setCount = current.setCount;

      fragment.querySelector('.exercise-name').textContent = displayName;
      fragment.querySelector('.exercise-meta').textContent = `${exercise.sets} × ${exercise.reps}${exercise.failure ? ` ${exercise.failure}` : ''}${exercise.optional ? ' · opzionale' : ''}`;
      fragment.querySelector('.exercise-static-note').textContent = exercise.note || '';

      const currentIndicator = fragment.querySelector('.current-performance-indicator');
      const prev1Indicator = fragment.querySelector('.prev1-performance-indicator');
      const prev2Indicator = fragment.querySelector('.prev2-performance-indicator');

      const currentRaw = session.exercises[effectiveId];
      const previousRaw1 = previous[0]?.exercises?.[effectiveId];
      const previousRaw2 = previous[1]?.exercises?.[effectiveId];
      const previousRaw3 = previous[2]?.exercises?.[effectiveId];


      restorePerformanceEvaluation(prev1Indicator, previousRaw1, previousRaw2, previous[1]?.id);
      restorePerformanceEvaluation(prev2Indicator, previousRaw2, previousRaw3, previous[2]?.id);

      currentIndicator.disabled = !previousRaw1;
      currentIndicator.title = currentIndicator.disabled
        ? 'Nessuna sessione precedente confrontabile'
        : 'Valuta la prestazione di oggi';
      if (exerciseComplete(currentRaw)) {
        renderPerformanceIndicator(currentIndicator, currentRaw, previousRaw1, true);
      } else {
        restorePerformanceEvaluation(currentIndicator, currentRaw, previousRaw1, previous[0]?.id);
      }
      currentIndicator.addEventListener('click', () => {
        const liveSession = getOrCreateSession(day);
        const liveCurrent = normalizeExerciseLog(liveSession.exercises[effectiveId], exercise.sets);
        const rendered = evaluateAndPersistPerformance(
          currentIndicator,
          liveSession,
          effectiveId,
          liveCurrent,
          previousRaw1,
          previous[0]?.id
        );
        if (!rendered) alert('Servono kg e ripetizioni validi sia oggi sia nella sessione precedente.');
      });

      prev1Indicator.disabled = !previousRaw1 || !previousRaw2;
      prev1Indicator.title = prev1Indicator.disabled
        ? 'Nessuna sessione precedente confrontabile'
        : `Valuta la prestazione del ${shortDate(previous[0]?.date)}`;
      prev1Indicator.addEventListener('click', () => {
        const rendered = evaluateAndPersistPerformance(
          prev1Indicator,
          previous[0],
          effectiveId,
          previousRaw1,
          previousRaw2,
          previous[1]?.id
        );
        if (!rendered) alert('Servono kg e ripetizioni validi in entrambe le sessioni.');
      });

      prev2Indicator.disabled = !previousRaw2 || !previousRaw3;
      prev2Indicator.title = prev2Indicator.disabled
        ? 'Nessuna sessione precedente confrontabile'
        : `Valuta la prestazione del ${shortDate(previous[1]?.date)}`;
      prev2Indicator.addEventListener('click', () => {
        const rendered = evaluateAndPersistPerformance(
          prev2Indicator,
          previous[1],
          effectiveId,
          previousRaw2,
          previousRaw3,
          previous[2]?.id
        );
        if (!rendered) alert('Servono kg e ripetizioni validi in entrambe le sessioni.');
      });

      const machineInput = fragment.querySelector('.machine-input');
      machineInput.value = override.machine || '';
      machineInput.addEventListener('input', () => {
        setExerciseOverride(slotKey, { machine: machineInput.value });
      });

      for (const field of ['backrest', 'seat']) {
        const input = fragment.querySelector('[data-machine-adjustment="' + field + '"]');
        if (!input) continue;
        input.value = override[field] ?? '';
        input.addEventListener('input', () => {
          if (historyLocked()) return;
          setExerciseOverride(slotKey, { [field]: input.value });
        });
      }

      fragment.querySelector('.exercise-id-value').textContent = effectiveId;
      fragment.querySelector('.edit-name-btn').addEventListener('click', () => {
        openNameModal(day, exercise, slotKey, displayName);
      });
      fragment.querySelector('.edit-id-btn').addEventListener('click', () => {
        openIdModal(day, exercise, slotKey, effectiveId);
      });

      setupMachinePhoto(fragment, slotKey, override);
      fragment.querySelector('.prev-date-1 .history-date-label').textContent = shortDate(previous[0]?.date);
      fragment.querySelector('.prev-date-2 .history-date-label').textContent = shortDate(previous[1]?.date);

      const copyBtn = fragment.querySelector('.copy-last-btn');
      copyBtn.disabled = !hasExerciseSeriesData(prev1);
      copyBtn.title = previous[0]?.date
        ? `Copia valori del ${shortDate(previous[0].date)}`
        : 'Nessun workout precedente da copiare';
      copyBtn.addEventListener('click', () => {
        if (!hasExerciseSeriesData(prev1)) return;
        const target = getOrCreateSession(day);
        const log = normalizeExerciseLog(target.exercises[effectiveId], exercise.sets);
        // Copied values are suggestions until each row is confirmed.
        const drafts = prev1.loads.map((kg, i) => {
          const values = [kg, prev1.reps[i], prev1.rir[i]];
          return values.some(v => String(v ?? '').trim()) ? values : null;
        });
        clearRestClock(target, effectiveId);
        target.exercises[effectiveId] = { ...emptyExerciseLog(prev1.setCount), notes: log.notes, drafts };
        scheduleSave(target, false, effectiveId);
        renderExercises();
        const card = els.exerciseList.querySelector(`[data-exercise-id="${CSS.escape(effectiveId)}"]`);
        card?.querySelector('tr.has-draft .reps-input')?.focus();
      });

      const clearBtn = fragment.querySelector('.clear-today-btn');
      clearBtn.addEventListener('click', () => {
        const target = getOrCreateSession(day);
        clearRestClock(target, effectiveId);
        target.exercises[effectiveId] = emptyExerciseLog(exercise.sets);
        scheduleSave(target, false, effectiveId);
        renderExercises();
      });

      const tbody = fragment.querySelector('tbody');
      for (let i = 0; i < setCount; i += 1) {
        const tr = document.createElement('tr');
        tr.dataset.setIndex = String(i);
        tr.innerHTML = `
          <td>
            <div>${i + 1}</div>
            <button type="button" class="clear-set-btn" aria-label="Svuota serie ${i + 1}" title="Svuota serie ${i + 1}" style="display:block;margin:3px auto 0;padding:0;width:23px;height:25px;border:1px solid #ef4444;border-radius:6px;background:#fff;color:#b91c1c;font-size:18px;font-weight:700;line-height:1">×</button>
            <small class="set-rest" title="Recupero stimato dopo la serie">${restLabel(current, i)}</small>
          </td>
          <td>
            <div class="today-set">
              <label>
                <span>kg</span>
                <input class="load-input" inputmode="decimal" aria-label="${escapeHtml(displayName)} serie ${i + 1} carico" value="${escapeHtml(current.loads[i] || '')}">
              </label>
              <label>
                <span>rep</span>
                <input class="reps-input" inputmode="numeric" aria-label="${escapeHtml(displayName)} serie ${i + 1} ripetizioni" value="${escapeHtml(current.reps[i] || '')}">
              </label>
              <label>
                <span>RIR</span>
                <input class="rir-input" inputmode="numeric" aria-label="${escapeHtml(displayName)} serie ${i + 1} RIR" value="${escapeHtml(current.rir[i] || '')}">
              </label>
            </div>
          </td>
          <td class="history-value">${formatHistoricalSet(prev1, i)}</td>
          <td class="history-value">${formatHistoricalSet(prev2, i)}</td>
        `;

        const loadInput = tr.querySelector('.load-input');
        const repsInput = tr.querySelector('.reps-input');
        const rirInput = tr.querySelector('.rir-input');

        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = 'confirm-set';
        confirmBtn.setAttribute('role', 'checkbox');
        tr.querySelector('.today-set').append(confirmBtn);
        function updateCheck(done) {
          confirmBtn.setAttribute('aria-checked', String(done));
          confirmBtn.setAttribute('aria-label', 'Serie ' + (i + 1) + (done ? ' confermata' : ' da confermare'));
          confirmBtn.textContent = done ? '✓' : '';
          confirmBtn.disabled = done;
        }
        function showDraft(draft) {
          tr.classList.toggle('has-draft', !!draft);
          if (draft) [loadInput.value, repsInput.value, rirInput.value] = draft;
        }
        showDraft(current.drafts[i]);
        updateCheck(!!current.timings[i] || completeSet(current, i));

        const clearSetBtn = tr.querySelector('.clear-set-btn');
        clearSetBtn.addEventListener('click', () => {
          const liveSession = getOrCreateSession(day);
          const liveLog = normalizeExerciseLog(liveSession.exercises[effectiveId], exercise.sets);
          if (!liveLog.drafts[i] && ![liveLog.loads[i], liveLog.reps[i], liveLog.rir[i]].some(v => String(v ?? '').trim())) return;
          liveLog.drafts[i] = null;
          liveLog.loads[i] = '';
          liveLog.reps[i] = '';
          liveLog.rir[i] = '';
          clearRestClock(liveSession, effectiveId, i);
          liveLog.timings[i] = null;
          if (liveLog.timings[i-1]) delete liveLog.timings[i-1].afterMs;
          if (liveLog.timings[i+1]) liveLog.timings[i+1].intervalMs = null;
          liveSession.exercises[effectiveId] = liveLog;
          scheduleSave(liveSession, false, effectiveId);
          renderExercises();
        });

        function confirmDraft() {
          if (historyLocked() || confirmBtn.disabled) return;
          const liveSession = getOrCreateSession(day);
          const log = liveSession.exercises[effectiveId];
          if (log.timings[i] || completeSet(log, i)) return;
          if (!loadInput.value.trim() || !Number.isFinite(Number(loadInput.value.replace(',', '.')))) {
            loadInput.focus();
            return;
          }
          if (!(Number(repsInput.value) > 0)) {
            repsInput.focus();
            return;
          }
          log.drafts[i] = null;
          [log.loads[i], log.reps[i], log.rir[i]] = [loadInput.value, repsInput.value, rirInput.value];
          showDraft(null);
          updateCheck(true);
          confirmSetTime(liveSession, effectiveId, i);
          scheduleSave(liveSession, true, effectiveId);
          renderDaySummary(day, liveSession);
          repsInput.blur();
          maybeFinishWorkout(day, liveSession);
        }
        confirmBtn.addEventListener('click', confirmDraft);

        [loadInput, repsInput, rirInput].forEach(input => {
          input.addEventListener('change', () => {
            if (confirmBtn.disabled) maybeFinishWorkout(day, getOrCreateSession(day));
          });
          input.addEventListener('focus', () => {
            if (historyLocked()) return;
            const liveSession = getOrCreateSession(day);
            const log = liveSession.exercises[effectiveId];
            const filled = value => String(value ?? '').trim() !== '';
            const empty = ![log.loads[i], log.reps[i], log.rir[i]].some(filled);
            if (!log.timings[i] && !log.drafts[i] && empty && (i > 0 || ![...log.loads, ...log.reps, ...log.rir].some(filled))) {
              const source = i ? log : previous[0]?.exercises?.[effectiveId];
              const values = (i && log.drafts[i-1]) ? [...log.drafts[i-1]]
                : ['loads', 'reps', 'rir'].map(field => source?.[field]?.[i ? i - 1 : 0] ?? '');
              if (values.some(filled)) {
                log.drafts[i] = values;
                showDraft(values);
                scheduleSave(liveSession, false, effectiveId);
                if (input !== repsInput) {
                  repsInput.focus();
                  return;
                }
              }
            }
            requestAnimationFrame(() => { if (document.activeElement === input) input.select(); });
          });
        });

        loadInput.addEventListener('input', () => {
          loadInput.value = sanitizeDecimal(loadInput.value);
          updateSeriesField(day, exercise, effectiveId, i, 'loads', loadInput.value);
        });
        repsInput.addEventListener('input', () => {
          repsInput.value = sanitizeInteger(repsInput.value, 3);
          updateSeriesField(day, exercise, effectiveId, i, 'reps', repsInput.value);
        });
        rirInput.addEventListener('input', () => {
          rirInput.value = sanitizeInteger(rirInput.value, 2);
          updateSeriesField(day, exercise, effectiveId, i, 'rir', rirInput.value);
        });
        tbody.appendChild(tr);
      }

      const removeSetBtn = fragment.querySelector('.remove-set-btn');
      const addSetBtn = fragment.querySelector('.add-set-btn');
      removeSetBtn.disabled = setCount <= 1;

      addSetBtn.addEventListener('click', () => {
        const target = getOrCreateSession(day);
        const log = normalizeExerciseLog(target.exercises[effectiveId], exercise.sets);
        const nextCount = log.setCount + 1;
        target.exercises[effectiveId] = {
          ...log,
          setCount: nextCount,
          loads: ensureLength(log.loads, nextCount),
          reps: ensureLength(log.reps, nextCount),
          rir: ensureLength(log.rir, nextCount),
        };
        scheduleSave(target, false, effectiveId);
        renderExercises();
      });

      removeSetBtn.addEventListener('click', () => {
        const target = getOrCreateSession(day);
        const log = normalizeExerciseLog(target.exercises[effectiveId], exercise.sets);
        if (log.setCount <= 1) return;

        const last = log.setCount - 1;
        const hasData = Boolean(log.drafts[last] || log.loads[last] || log.reps[last] || log.rir[last]);
        if (hasData && !confirm('L’ultima serie contiene dati. Rimuoverla?')) return;

        clearRestClock(target, effectiveId, last);
        const nextCount = log.setCount - 1;
        if (log.timings[last-1]) delete log.timings[last-1].afterMs;
        target.exercises[effectiveId] = {
          ...log,
          setCount: nextCount,
          timings: log.timings.slice(0, nextCount),
          drafts: log.drafts.slice(0, nextCount),
          loads: log.loads.slice(0, nextCount),
          reps: log.reps.slice(0, nextCount),
          rir: log.rir.slice(0, nextCount),
        };
        scheduleSave(target, false, effectiveId);
        renderExercises();
        maybeFinishWorkout(day, target);
      });

      const historyOpenBtn = fragment.querySelector('.history-open-btn');
      historyOpenBtn.addEventListener('click', () => {
        openHistoryModal(day, { ...exercise, name: displayName }, effectiveId);
      });


      const notes = fragment.querySelector('.notes');
      notes.value = current.notes || '';
      notes.addEventListener('input', () => updateNotes(day, exercise, effectiveId, notes.value));
      notes.addEventListener('change', () => maybeFinishWorkout(day, getOrCreateSession(day)));

      // Read-only notes from the same historical sessions as the set columns.
      const previousNotes = [
        { date: previous[0]?.date, value: prev1.notes },
        { date: previous[1]?.date, value: prev2.notes },
      ];
      let notesAnchor = notes;
      for (const entry of previousNotes) {
        const value = String(entry.value || '').trim();
        if (!entry.date || !value) continue;
        const item = document.createElement('div');
        item.className = 'previous-exercise-note';
        item.style.cssText = 'margin-top:6px;padding:7px 9px;border:1px solid #cbd5e1;border-radius:8px;background:#f1f5f9;color:#334155;font-size:13px;overflow-wrap:anywhere';
        const label = document.createElement('strong');
        label.textContent = 'Note ' + shortDate(entry.date);
        const body = document.createElement('div');
        body.style.whiteSpace = 'pre-wrap';
        body.textContent = value;
        item.append(label, body);
        notesAnchor.after(item);
        notesAnchor = item;
      }

      if (historyLocked()) {
        card.querySelectorAll('input,textarea,button:not(.history-open-btn):not(.machine-photo-open):not(.variant-nav-btn)').forEach(el => { el.disabled = true; });
      }
      card.dataset.exerciseId = effectiveId;
      const muscle = macroGroup(exercise) || 'Altri muscoli';
      if (previousMuscle !== null && previousMuscle !== muscle) {
        const separator = document.createElement('div');
        separator.className = 'muscle-group-divider';
        separator.setAttribute('role', 'separator');
        separator.setAttribute('aria-orientation', 'horizontal');
        els.exerciseList.appendChild(separator);
      }
      previousMuscle = muscle;
      if (!groupTargets.has(muscle)) {
        if (groupTargets.size) {
          const slash = document.createElement('span');
          slash.className = 'muscle-nav-separator';
          slash.textContent = '/';
          slash.setAttribute('aria-hidden', 'true');
          els.dayName.appendChild(slash);
        }
        groupTargets.add(muscle);
        const link = document.createElement('button');
        link.type = 'button';
        link.className = 'muscle-nav-button';
        link.textContent = muscle;
        link.setAttribute('aria-label', 'Vai al primo esercizio: ' + muscle);
        link.addEventListener('click', () => {
          scrollBelowSessionBar(card, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
        });
        els.dayName.appendChild(link);
      }
      els.exerciseList.appendChild(fragment);
    }
    updateAllStopwatchDisplays();
    renderDaySummary(day, session);
  }

  // Primary muscle groups by stable plan slot, shared by its alternatives.
  const summaryMuscles = {
    'incline-chest-press':'Petto', 'horizontal-chest-press':'Petto', 'pec-deck':'Petto', 'standing-chest-press':'Petto',
    'lateral-raise-g1':'Deltoidi laterali', 'cable-lateral-raise-g1':'Deltoidi laterali',
    'triceps-extension-g1':'Tricipiti', 'pushdown':'Tricipiti',
    'row-a':'Dorso alto', 'row-b':'Gran dorsale', 'converging-vertical-pull':'Gran dorsale', 'second-vertical-pull':'Gran dorsale',
    'reverse-pec-deck':'Deltoidi posteriori', 'preacher-curl':'Bicipiti', 'standing-curl':'Bicipiti',
    'belt-squat':'Quadricipiti', 'super-lunge':'Glutei', 'leg-extension':'Quadricipiti', 'seated-leg-curl':'Femorali',
    'leg-curl':'Femorali', 'hip-thrust':'Glutei', 'panatta-3d-abductor':'Abduttori', 'calf-machine':'Polpacci',
    'shoulder-press':'Deltoidi anteriori', 'lateral-raise-g4':'Deltoidi laterali', 'face-pull':'Deltoidi posteriori',
    'shrug-machine':'Trapezi', 'chest-press-g4':'Petto', 'chest-fly-g4':'Petto', 'curl-machine-g4':'Bicipiti', 'triceps-extension-g4':'Tricipiti',
    'pullover-machine':'Gran dorsale', 'chest-supported-row-g5':'Dorso alto', 'low-cable-fly':'Petto',
    'standing-multiflight':'Petto', 'lateral-raise-g5':'Deltoidi laterali', 'upright-row-g5':'Deltoidi laterali', 'hammer-curl':'Bicipiti e brachiale',
    'seated-dip':'Tricipiti',
  };


  // Analytics are derived from the local logbook; never mutate it.
  const analyticsGroups = ['Petto','Dorso','Spalle','Bicipiti','Tricipiti','Gambe'];
  function macroGroup(exercise) {
    const m = summaryMuscles[exercise.id] || '';
    if (m === 'Petto' || m === 'Tricipiti') return m;
    if (m.startsWith('Bicipiti')) return 'Bicipiti';
    if (m.startsWith('Dorso') || m === 'Gran dorsale' || m === 'Trapezi') return 'Dorso';
    if (m.startsWith('Deltoidi')) return 'Spalle';
    if (['Quadricipiti','Glutei','Femorali','Abduttori','Polpacci'].includes(m)) return 'Gambe';
    return null;
  }

  function analyticsDate(iso, delta = 0) {
    const d = new Date(iso + 'T12:00:00');
    d.setDate(d.getDate() + delta);
    return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
  }
  function analyticsMonday(iso) {
    return analyticsDate(iso, -((new Date(iso+'T12:00:00').getDay()+6)%7));
  }
  function analyticsLabel(iso) { return iso.split('-').reverse().join('/'); }
  function analyticsElement(tag, text, cls) {
    const e=document.createElement(tag);
    if(text != null)e.textContent=text;
    if(cls)e.className=cls;
    return e;
  }
  function analyticsButton(text, action, disabled=false) {
    const b=analyticsElement('button',text);
    b.type='button'; b.disabled=disabled; b.addEventListener('click',action); return b;
  }
  function analyticsGroupIcon(group) {
    const paths = {
      Generale: ['M3 12h4l3-7 4 14 3-7h4'],
      Petto: ['M12 5 5 7 3 12l3 2 2-3 1 9h6l1-9 2 3 3-2-2-5z','M8 11q2 3 4 1 2 2 4-1M12 7v5'],
      Dorso: ['M12 5 5 7 3 12l4 2 3 6h4l3-6 4-2-2-5z','M12 7v11M7 10l5 4 5-4'],
      Spalle: ['M8 8q-4 0-5 5l4 2 2-4M16 8q4 0 5 5l-4 2-2-4','M8 8l2-2h4l2 2M8 15l1 5h6l1-5'],
      Bicipiti: ['M4 17q2-3 4-8l3-5 4 1 1 3-3 1-2-2-2 6q4-3 8-1 4 2 4 6-7 4-17 1z'],
      Tricipiti: ['M8 3l5 2 4 6-3 4 3 4-3 2-5-6 3-5-5-4z','M13 6l-2 3'],
      Gambe: ['M8 3h8l1 8-3 9h-3l1-9-2-3-1 6-3 6H3l3-8z']
    };
    const icon=analyticsSvg('svg',{viewBox:'0 0 24 24',width:18,height:18,fill:'none',
      stroke:'currentColor','stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round',
      'aria-hidden':'true',focusable:'false'});
    icon.style.cssText='display:inline-block;width:18px;height:18px;vertical-align:middle;margin:0 6px 1px 0;max-height:none;flex-shrink:0';
    for(const d of paths[group]||[])icon.append(analyticsSvg('path',{d}));
    return icon;
  }

  function analyticsCatalog() {
    const map=new Map();
    for(const day of state.plan.days) {
      const entries=[];
      for(const exercise of day.exercises) {
        const group=macroGroup(exercise);
        if(!group)continue;
        // Read directly: unlike slotVariants(), this never initializes overrides.
        const base=exerciseSlotKey(day,exercise);
        const overrides=state.store.exerciseOverrides||{};
        const keys=[base,...(Array.isArray(overrides[base]?.variantKeys)?overrides[base].variantKeys:[])];
        for(const key of new Set(keys)) {
          if(key!==base && !overrides[key]?.id)continue;
          entries.push({group,exercise,key,id:overrides[key]?.id||exercise.id,
            name:overrides[key]?.name||exercise.name});
        }
      }
      map.set(day.id,entries);
    }
    return map;
  }
  function analyticsSessions() {
    const today=localDateISO();
    return state.store.sessions.filter(s=>s.date<=today && state.plan.days.some(d=>d.id===s.dayId))
      .slice().sort((a,b)=>a.date.localeCompare(b.date)||Number(a.updatedAt||0)-Number(b.updatedAt||0));
  }
  function aggregatePerformance(weeks,group,catalog,sessions) {
    const buckets=weeks.map(week=>({week,exercises:new Map()}));
    const baseline=new Map();
    for(const session of sessions) {
      const seen=new Set();
      for(const item of catalog.get(session.dayId)||[]) {
        const key=session.dayId+':'+item.id;
        if(seen.has(key)||(group!=='Generale' && item.group!==group))continue;
        seen.add(key);
        const metrics=performanceMetrics(session.exercises?.[item.id]);
        if(!metrics)continue;
        if(!baseline.has(key))baseline.set(key,{...metrics,date:session.date});
        const base=baseline.get(key);
        const idx=weeks.indexOf(analyticsMonday(session.date));
        if(idx<0)continue;
        const entry=buckets[idx].exercises.get(key)||{key,name:item.name,dayId:session.dayId,base,observations:[]};
        // Normalize to the fixed baseline set count, using only performed sets.
        const index=100*weightedPerformanceRatio(metrics,base);
        // Match the card's previous-session lookup and qualitative comparator.
        const previousSession=getPreviousSessions(session.dayId,session.date,1,item.id)[0];
        const previous=performanceMetrics(previousSession?.exercises?.[item.id]);
        const result=previous?comparePerformance(metrics,previous):null;
        entry.observations.push({date:session.date,metrics,index,result,sets:analyticsRecordedSets(session.exercises?.[item.id])});
        buckets[idx].exercises.set(key,entry);
      }
    }
    return buckets.map(b=>{
      const exercises=[...b.exercises.values()].map(e=>({...e,index:e.observations.reduce((sum,o)=>sum+o.index,0)/e.observations.length}));
      return {week:b.week,exercises,score:exercises.length?exercises.reduce((sum,e)=>sum+e.index,0)/exercises.length:null};
    });
  }

  function distributionData(week,catalog,sessions,excluded) {
    const data=analyticsGroups.map(group=>({group,planned:0,done:0,details:[]}));
    const detailBySlot=new Map();
    const map=new Map(data.map(g=>[g.group,g]));
    const end=analyticsDate(week,6);
    const inWeek=sessions.filter(s=>s.date>=week && s.date<=end);
    const activeDays=new Set();
    for(const day of state.plan.days) {
      const entries=catalog.get(day.id)||[];
      if(inWeek.some(s=>s.dayId===day.id && entries.some(e=>analyticsSetCount(s.exercises?.[e.id])>0))) activeDays.add(day.id);
      if(excluded.has(day.id)&&!activeDays.has(day.id))continue;
      for(const exercise of day.exercises) {
        const g=map.get(macroGroup(exercise)); if(!g)continue;
        const variants=entries.filter(e=>e.exercise.id===exercise.id);
        const logs=inWeek.filter(s=>s.dayId===day.id).flatMap(s=>variants.map(v=>s.exercises?.[v.id])).filter(l=>analyticsSetCount(l)>0);
        if(exercise.optional&&!logs.length)continue;
        const planned=Number(exercise.sets)||0;
        g.planned+=planned;
        const detail={dayId:day.id,name:exercise.name,planned,done:0,reps:exercise.reps};
        g.details.push(detail);
        detailBySlot.set(exerciseSlotKey(day,exercise),detail);
      }
    }
    for(const session of inWeek) {
      const seen=new Set();
      for(const item of catalog.get(session.dayId)||[]) {
        if(seen.has(item.id))continue; seen.add(item.id);
        const done=analyticsSetCount(session.exercises?.[item.id]);
        const g=map.get(item.group);
        g.done+=done;
        const key=session.dayId+':'+item.exercise.id;
        let detail=detailBySlot.get(key);
        if(!detail && done){
          detail={dayId:session.dayId,name:item.exercise.name,planned:0,done:0,reps:item.exercise.reps};
          g.details.push(detail);detailBySlot.set(key,detail);
        }
        if(detail)detail.done+=done;
      }
    }
    return {data,activeDays};
  }
  function analyticsSetCount(log) {
    if(!log)return 0;
    const loads=log.loads||[], reps=log.reps||[];
    return loads.reduce((n,kg,i)=>n+(String(kg??'').trim()!=='' &&
      Number.isFinite(Number(String(kg).replace(',','.'))) && Number(kg)>=0 &&
      Number(reps[i])>0?1:0),0);
  }
  function analyticsSvg(tag,attrs={},text) {
    const e=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));
    if(text!=null)e.textContent=text;
    return e;
  }
  function analyticsLine(buckets, compact=false, label='Andamento') {
    const svg=analyticsSvg('svg',{viewBox:compact?'0 0 100 36':'0 0 340 158',role:'img','aria-label':label+' · base storica 100',class:compact?'analytics-spark':'analytics-line'});
    const values=buckets.map(b=>b.score).filter(v=>v!==null);
    const low=Math.min(100,...values),high=Math.max(100,...values);
    // Keep at least ten index points on either side of the baseline.
    const min=Math.max(0,Math.min(90,low-3)),max=Math.max(110,high+3);
    const left=compact?5:22,right=compact?95:318,top=compact?4:12,bottom=compact?32:117;
    const x=i=>left+i*(right-left)/Math.max(1,buckets.length-1),y=v=>bottom-(v-min)/(max-min)*(bottom-top);
    if(!compact){
      for(const ratio of [.25,.5,.75]){
        const gy=top+(bottom-top)*ratio;
        if(Math.abs(gy-y(100))<8)continue;
        svg.append(analyticsSvg('line',{x1:left,y1:gy,x2:right,y2:gy,stroke:'currentColor','stroke-opacity':.07}));
      }
    }
    svg.append(analyticsSvg('line',{x1:left,y1:y(100),x2:right,y2:y(100),stroke:'currentColor','stroke-opacity':.30,'stroke-dasharray':compact?'2 3':'4 5'}));
    buckets.forEach((v,i)=>{
      if(!compact)svg.append(analyticsSvg('text',{x:x(i),y:139,'text-anchor':'middle',fill:'currentColor','fill-opacity':.75,'font-size':11},shortDate(v.week)));
      if(v.score===null){
        if(!compact)svg.append(analyticsSvg('text',{x:x(i),y:152,'text-anchor':'middle',fill:'currentColor','fill-opacity':.55,'font-size':9},'N/D'));
        return;
      }
      if(i>0&&buckets[i-1].score!==null)svg.append(analyticsSvg('line',{x1:x(i-1),y1:y(buckets[i-1].score),x2:x(i),y2:y(v.score),stroke:'#60a5fa','stroke-width':compact?1.5:2,'stroke-linecap':'round'}));
      const dot=analyticsSvg('circle',{cx:x(i),cy:y(v.score),r:compact?1.8:3.1,fill:'#60a5fa'});
      dot.append(analyticsSvg('title',{},analyticsLabel(v.week)+': '+formatMetric(v.score)));
      svg.append(dot);
    });
    return svg;
  }

  function analyticsRecordedSets(log) {
    const sets=[];
    if(!log)return sets;
    const loads=Array.from(log.loads||[]),reps=Array.from(log.reps||[]),rir=Array.from(log.rir||[]);
    for(let i=0;i<Math.max(loads.length,reps.length);i++){
      const kg=Number(String(loads[i]??'').replace(',','.')),count=Number(reps[i]);
      if(String(loads[i]??'').trim()===''||!Number.isFinite(kg)||kg<0||!Number.isFinite(count)||count<=0)continue;
      const raw=String(rir[i]??'').trim(),r=Number(raw);
      sets.push({kg,reps:count,rir:raw!==''&&Number.isFinite(r)&&r>=0?r:null});
    }
    return sets;
  }

  function analyticsExerciseTrends(buckets) {
    const entries=new Map();
    for(const bucket of buckets)for(const e of bucket.exercises){
      if(!entries.has(e.key))entries.set(e.key,{key:e.key,name:e.name,dayId:e.dayId,points:buckets.map(b=>({week:b.week,score:null}))});
      const point=entries.get(e.key).points[buckets.indexOf(bucket)];
      point.score=e.index;point.observations=e.observations;
    }
    return [...entries.values()].sort((a,b)=>a.dayId.localeCompare(b.dayId)||a.name.localeCompare(b.name));
  }

  function analyticsSetSummary(points) {
    const list=analyticsElement('div',null,'analytics-set-history');
    const heading=analyticsElement('div',null,'analytics-set-heading');
    heading.append(analyticsElement('span','Settimana'),analyticsElement('span','Serie svolte'));
    list.append(heading);
    for(const point of points){
      const row=analyticsElement('div',null,'analytics-set-week');
      const date=analyticsElement('span',shortDate(point.week)+' – '+shortDate(analyticsDate(point.week,6)),'analytics-set-week-date');
      const sessions=analyticsElement('div',null,'analytics-set-sessions');
      const observations=(point.observations||[]).filter(o=>o.sets?.length);
      if(!observations.length)sessions.append(analyticsElement('span','—','analytics-no-sets'));
      for(const obs of observations){
        const block=analyticsElement('div',null,'analytics-set-session');
        const outcome=obs.result||'neutral';
        const labels={up:'Prestazione migliore',equal:'Prestazione equivalente',down:'Prestazione inferiore',neutral:'Nessun confronto valido'};
        block.dataset.performance=outcome;
        block.title=labels[outcome];
        block.setAttribute('aria-label',labels[outcome]);
        if(observations.length>1)block.append(analyticsElement('small',shortDate(obs.date),'analytics-set-session-date'));
        for(const set of obs.sets){
          const line=analyticsElement('div',null,'analytics-set-line');
          line.append(analyticsElement('span',formatMetric(set.kg)+' × '+formatMetric(set.reps),'analytics-set-load'),
            analyticsElement('span','RIR '+(set.rir===null?'—':formatMetric(set.rir)),'analytics-set-rir'));
          block.append(line);
        }
        sessions.append(block);
      }
      row.append(date,sessions);list.append(row);
    }
    return list;
  }

  function analyticsTrendTable(points,group=false) {
    const table=analyticsElement('table',null,'analytics-trend-table');
    const head=analyticsElement('tr');
    for(const title of (group?['Settimana','Esercizi']:['Settimana','Indice'])){
      head.append(analyticsElement('th',title));
    }
    const thead=analyticsElement('thead');thead.append(head);table.append(thead);
    const tbody=analyticsElement('tbody');
    for(const p of points){
      const tr=analyticsElement('tr');
      tr.append(analyticsElement('td',shortDate(p.week)+' – '+shortDate(analyticsDate(p.week,6))));
      if(!group)tr.append(analyticsElement('td',p.score===null?'—':formatMetric(p.score)));
      if(group)tr.append(analyticsElement('td',String(p.exercises.length)));
      tbody.append(tr);
    }
    table.append(tbody);return table;
  }

  function analyticsRadar(data) {
    const svg=analyticsSvg('svg',{viewBox:'0 0 340 290',role:'img','aria-label':'Copertura muscolare rispetto al programma'});
    const peak=Math.max(100,...data.map(g=>g.planned?100*g.done/g.planned:0));
    const pt=(i,v)=>[170+94*v/peak*Math.sin(i*Math.PI/3),140-94*v/peak*Math.cos(i*Math.PI/3)];
    const polygon=(values,attrs)=>analyticsSvg('polygon',{points:values.map((v,i)=>pt(i,v).join(',')).join(' '),...attrs});
    for(const level of [.25,.5,.75,1])svg.append(polygon(data.map(()=>peak*level),{fill:'none',stroke:'currentColor','stroke-opacity':.18}));
    data.forEach((g,i)=>{
      const p=pt(i,peak), l=pt(i,peak*1.35);
      svg.append(analyticsSvg('line',{x1:170,y1:140,x2:p[0],y2:p[1],stroke:'currentColor','stroke-opacity':.2}));
      svg.append(analyticsSvg('text',{x:l[0],y:l[1]+4,'text-anchor':'middle',fill:'currentColor','font-size':12},g.group));
    });
    const ratios=data.map(g=>g.planned?100*g.done/g.planned:null);
    // Missing targets are not connected to the origin: draw only available edges.
    for(let i=0;i<data.length;i++){
      const j=(i+1)%data.length;
      if(ratios[i]===null||ratios[j]===null)continue;
      for(const [values,color,dash] of [[data.map(()=>100),'#94a3b8','5 4'],[ratios,'#16a34a','none']]){
        const a=pt(i,values[i]),b=pt(j,values[j]);
        svg.append(analyticsSvg('line',{x1:a[0],y1:a[1],x2:b[0],y2:b[1],stroke:color,'stroke-width':2.5,'stroke-dasharray':dash}));
      }
    }
    if(ratios.every(v=>v!==null))svg.append(polygon(ratios,{fill:'#16a34a','fill-opacity':.14,stroke:'none'}));
    ratios.forEach((v,i)=>{if(v===null)return;const p=pt(i,v);svg.append(analyticsSvg('circle',{cx:p[0],cy:p[1],r:4,fill:'#16a34a'}));});
    return svg;
  }

  function openAnalytics(mode) {
    if(!state.plan?.days?.length)return;
    document.getElementById('analyticsDialog')?.remove();
    const dialog=analyticsElement('dialog',null,'analytics-dialog');
    dialog.id='analyticsDialog';
    dialog.setAttribute('aria-label',mode==='trend'?'Andamento':'Distribuzione');
    const endWeek=analyticsMonday(localDateISO());
    let week=endWeek,group='Generale',detail=false,expanded=null;
    if(mode==='trend')dialog.classList.add('analytics-trend');
    const exclusions=new Map();
    const expandedDistribution=new Set();
    const sessions=analyticsSessions(),catalog=analyticsCatalog();
    const oldest=analyticsMonday(sessions.find(s=>hasAnyData(s))?.date||localDateISO());
    const draw=()=>{
      dialog.replaceChildren();
      const head=analyticsElement('div',null,'analytics-head');
      const close=analyticsButton(mode==='trend'?'×':'Chiudi',()=>dialog.close());
      close.setAttribute('aria-label','Chiudi');close.className='analytics-close';
      head.append(analyticsElement('h2',mode==='trend'?'Andamento':'Distribuzione'),close);
      dialog.append(head);
      const start=mode==='trend'?analyticsDate(week,-21):week;
      const nav=analyticsElement('div',null,'analytics-nav');
      nav.append(analyticsButton('‹',()=>{week=analyticsDate(week,-7);draw();},start<=oldest),
        analyticsElement('strong',analyticsLabel(start)+' – '+analyticsLabel(analyticsDate(week,6))),
        analyticsButton('›',()=>{week=analyticsDate(week,7);draw();},week>=endWeek));
      dialog.append(nav);
      if(mode==='trend'){
        const groups=analyticsElement('div',null,'analytics-groups');
        const general=analyticsButton('Generale',()=>{group='Generale';expanded=null;draw();});
        general.prepend(analyticsGroupIcon('Generale'));
        general.style.gridColumn='1 / -1';
        general.setAttribute('aria-pressed',String(group==='Generale'));
        groups.append(general);
        analyticsGroups.forEach(g=>{const b=analyticsButton(g,()=>{group=g;expanded=null;draw();});b.prepend(analyticsGroupIcon(g));b.setAttribute('aria-pressed',String(g===group));groups.append(b);});
        dialog.append(groups);
        const weeks=Array.from({length:4},(_,i)=>analyticsDate(start,7*i));
        const historicalWeeks=[];
        for(let w=oldest;w<start;w=analyticsDate(w,7))historicalWeeks.push(w);
        const history=aggregatePerformance([...historicalWeeks,...weeks],group,catalog,sessions);
        const buckets=history.slice(-weeks.length);
        const lastComparisons=new Map();
        for(const bucket of history)for(const exercise of bucket.exercises)for(const obs of exercise.observations){
          if(['up','equal','down'].includes(obs.result))lastComparisons.set(exercise.key,obs);
        }
        dialog.append(analyticsLine(buckets),analyticsElement('p','Linea tratteggiata: riferimento iniziale 100.','analytics-note'),analyticsTrendTable(buckets,true));
        const toggle=analyticsButton(detail?'Nascondi esercizi':'Dettaglio esercizi',()=>{detail=!detail;expanded=null;draw();});
        toggle.className='analytics-detail-toggle';toggle.setAttribute('aria-expanded',String(detail));
        dialog.append(toggle);
        if(detail){
          const list=analyticsElement('div',null,'analytics-exercise-list');
          const trends=analyticsExerciseTrends(buckets);
          if(!trends.length)list.append(analyticsElement('p','Nessun esercizio nel periodo.','analytics-note'));
          for(const e of trends){
            const row=analyticsElement('div',null,'analytics-exercise-row');
            const button=analyticsButton('',()=>{expanded=expanded===e.key?null:e.key;draw();});
            button.className='analytics-exercise-button';
            button.setAttribute('aria-expanded',String(expanded===e.key));
            const name=analyticsElement('span',null,'analytics-exercise-name');
            name.append(analyticsElement('small',e.dayId),analyticsElement('strong',e.name));
            const latest=lastComparisons.get(e.key);
            const stats=analyticsElement('span',null,'analytics-exercise-stats');
            if(latest){
              const labels={up:'↑ Migliore',equal:'＝ Stabile',down:'↓ Inferiore'};
              const classes={up:'analytics-up',equal:'analytics-stable',down:'analytics-down'};
              stats.append(analyticsElement('strong',labels[latest.result],classes[latest.result]));
              stats.append(analyticsElement('small',shortDate(latest.date)));
              if(latest.result==='equal')stats.classList.add('analytics-unchanged');
              stats.title='Ultimo confronto valido: '+analyticsLabel(latest.date);
            }else{
              stats.append(analyticsElement('strong','—'),analyticsElement('small','N/D','analytics-stable'));
            }
            button.append(name,analyticsLine(e.points,true,e.name),stats,analyticsElement('span',expanded===e.key?'⌃':'⌄','analytics-chevron'));
            row.append(button);
            if(expanded===e.key){
              const panel=analyticsElement('div',null,'analytics-exercise-expanded');
              panel.append(analyticsLine(e.points,false,e.name),analyticsSetSummary(e.points));
              row.append(panel);
            }
            list.append(row);
          }
          dialog.append(list);
        }
      }else{
        const excluded=exclusions.get(week)||new Set(); exclusions.set(week,excluded);
        const {data,activeDays}=distributionData(week,catalog,sessions,excluded);
        dialog.append(analyticsRadar(data),analyticsElement('p','Verde: serie svolte / previste. Tratteggio: obiettivo 100%. N/A: nessuna serie prevista.','analytics-note'));
        const table=analyticsElement('table');
        data.forEach(g=>{
          const open=expandedDistribution.has(g.group);
          const tr=analyticsElement('tr');
          const cell=analyticsElement('td');
          const toggle=analyticsButton(g.group+' '+(open?'⌃':'⌄'),()=>{
            if(open)expandedDistribution.delete(g.group);else expandedDistribution.add(g.group);
            draw();
          });
          toggle.setAttribute('aria-expanded',String(open));
          toggle.style.cssText='background:none;border:0;color:inherit;padding:0;text-align:left;font:inherit;width:100%;cursor:pointer';
          cell.append(toggle);
          tr.style.cursor='pointer';
          tr.addEventListener('click',event=>{if(!toggle.contains(event.target))toggle.click();});
          tr.append(cell,analyticsElement('td',g.done+' / '+g.planned),analyticsElement('td',g.planned?Math.round(g.done/g.planned*100)+'%':'N/A'));
          table.append(tr);
          if(open){
            const detailRow=analyticsElement('tr');
            const detailCell=analyticsElement('td');detailCell.colSpan=3;
            const detailTable=analyticsElement('table');
            detailTable.style.cssText='width:100%;font-size:11px;margin:6px 0 10px';
            const head=analyticsElement('tr');
            for(const title of ['G','Esercizio','Serie','Reps'])head.append(analyticsElement('th',title));
            const thead=analyticsElement('thead');thead.append(head);detailTable.append(thead);
            const body=analyticsElement('tbody');
            for(const d of g.details){
              const line=analyticsElement('tr');
              line.append(analyticsElement('td',d.dayId),analyticsElement('td',d.name),analyticsElement('td',d.done+' / '+d.planned),analyticsElement('td',d.reps||'—'));
              body.append(line);
            }
            const total=analyticsElement('tr');
            const label=analyticsElement('td','Totale');label.colSpan=2;
            total.style.fontWeight='700';
            total.append(label,analyticsElement('td',g.done+' / '+g.planned),analyticsElement('td',''));
            body.append(total);detailTable.append(body);detailCell.append(detailTable);detailRow.append(detailCell);table.append(detailRow);
          }
        });
        dialog.append(table);
        const missing=state.plan.days.filter(d=>!activeDays.has(d.id));
        if(missing.length){
          dialog.append(analyticsElement('h3','G non eseguiti'),analyticsElement('p','Escludi volontariamente dal previsto (solo per questa consultazione).','analytics-note'));
          for(const d of missing){
            const label=analyticsElement('label',null,'analytics-exclude');
            const check=analyticsElement('input');check.type='checkbox';check.checked=excluded.has(d.id);
            check.addEventListener('change',()=>{if(check.checked)excluded.add(d.id);else excluded.delete(d.id);draw();});
            label.append(check,document.createTextNode(d.id+' · '+d.name));dialog.append(label);
          }
        }
      }
    };
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    document.body.append(dialog);draw();dialog.showModal();
  }

  function calculateDaySummary(day, session) {
    const groups = new Map();
    const counted = new Set();
    for (const exercise of day.exercises) {
      const muscle = summaryMuscles[exercise.id] || 'Altri muscoli';
      const group = groups.get(muscle) || { planned:0, done:0, reps:0 };
      const selected = selectedVariant(day, exercise, session);
      const selectedLog = normalizeExerciseLog(session.exercises?.[selected.id], exercise.sets);
      group.planned += exercise.optional && !hasVariantLog(session.exercises?.[selected.id]) ? 0 : selectedLog.setCount;
      for (const variant of slotVariants(day, exercise)) {
        if (counted.has(variant.id)) continue;
        counted.add(variant.id);
        const raw = session.exercises?.[variant.id];
        if (!raw) continue;
        const log = normalizeExerciseLog(raw, exercise.sets);
        for (let i=0;i<log.setCount;i++) {
          const load = String(log.loads[i] ?? '').trim();
          const reps = String(log.reps[i] ?? '').trim();
          if (!load || !reps || !Number.isFinite(Number(load)) || !Number.isFinite(Number(reps)) || Number(reps)<=0) continue;
          group.done++;
          group.reps += Number(reps);
        }
      }
      groups.set(muscle, group);
    }
    return groups;
  }

  function renderDaySummary(day, session) {
    if (day.id !== state.activeDayId || session.date !== state.date) return;
    let card = els.exerciseList.querySelector('.day-summary');
    if (!card) {
      card = document.createElement('section');
      card.className = 'exercise-card day-summary';
      els.exerciseList.appendChild(card);
    }
    const groups = calculateDaySummary(day, session);
    const totals = [...groups.values()].reduce((a,g)=>({planned:a.planned+g.planned,done:a.done+g.done,reps:a.reps+g.reps}),{planned:0,done:0,reps:0});
    card.replaceChildren();
    const title = document.createElement('h2');
    title.textContent = 'Riepilogo ' + day.id;
    title.style.cssText = 'font-size:18px;margin:0 0 10px';
    card.append(title);
    const table = document.createElement('table');
    table.style.cssText = 'width:100%;border-collapse:collapse;font-size:13px;color:#334155';
    const addRow = (values, header=false, total=false) => {
      const tr = document.createElement('tr');
      values.forEach((value,i)=>{
        const cell=document.createElement(header?'th':'td');
        cell.textContent=String(value);
        cell.style.cssText='padding:8px 4px;border-bottom:1px solid #cbd5e1;text-align:'+(i===0?'left':'right')+';font-weight:'+(header||total?'700':'500');
        tr.append(cell);
      });
      table.append(tr);
    };
    addRow(['Muscoli principali','Serie','Reps'],true);
    for (const [muscle,g] of groups) addRow([muscle,g.done+' / '+g.planned,g.reps]);
    addRow(['Totale',totals.done+' / '+totals.planned,totals.reps],false,true);
    card.append(table);
    const note=document.createElement('div');
    note.style.cssText='font-size:11px;color:#64748b;margin-top:8px';
    note.textContent='Serie completate / previste. Reps delle serie con kg e ripetizioni registrati. Muscoli principali, senza doppio conteggio del lavoro indiretto.';
    card.append(note);
  }

  function startWorkoutTimer() {
    if (historyLocked() || !state.plan) return;
    const day = state.plan.days.find((d) => d.id === state.activeDayId);
    if (!day) return;

    const session = getOrCreateSession(day);
    const timer = session.workoutTimer || {};

    // Ignore repeated START only while the timer is currently running.
    // After END, START begins a fresh cycle for the same session.
    if (timer.startedAt && !timer.endedAt) return;

    session.workoutTimer = {
      startedAt: Date.now(),
      endedAt: null,
      durationMs: null,
      pausedAt: null,
      pausedMs: 0,
    };
    session.updatedAt = Math.max(Date.now(), Number(session.updatedAt || 0) + 1);
    upsertSession(session);
    if (timer.endedAt && !isHistorical()) {
      state.unlockedHistory = null;
      renderExercises();
    } else {
      renderWorkoutTotalTimer(session);
    }
  }

  function workoutElapsedMs(timer, now = Date.now()) {
    if (!timer?.startedAt) return 0;
    if (timer.endedAt && timer.durationMs != null) return Math.max(0, Number(timer.durationMs));
    const stop = Number(timer.endedAt || timer.pausedAt || now);
    return Math.max(0, stop - Number(timer.startedAt) - Math.max(0, Number(timer.pausedMs || 0)));
  }

  function toggleWorkoutPause() {
    if (historyLocked()) return;
    const day = state.plan?.days.find(d => d.id === state.activeDayId);
    if (!day) return;
    const session = getOrCreateSession(day);
    const timer = session.workoutTimer;
    if (!timer?.startedAt || timer.endedAt) return;
    const now = Date.now();
    if (timer.pausedAt) {
      timer.pausedMs = Math.max(0, Number(timer.pausedMs || 0)) + Math.max(0, now - Number(timer.pausedAt));
      timer.pausedAt = null;
    } else {
      timer.pausedAt = now;
    }
    session.updatedAt = now;
    upsertSession(session);
    updateRestAlerts(stopwatchElapsedMs());
    renderWorkoutTotalTimer(session);
  }

  function resetTodayWorkout() {
    const id = sessionKey();
    const session = state.store.sessions.find(s => s.id === id);
    if (state.cloudBusy || isHistorical() || !session?.workoutTimer?.endedAt) return;
    const date = state.date.split('-').reverse().join('/');
    if (!window.confirm('Ripristinare ' + state.activeDayId + ' del ' + date + '?\n\n' +
      'Cancellerai serie registrate, carichi, ripetizioni, RIR, note e valutazioni di oggi per questo G. I cronometri torneranno a zero e la scheda resterà aperta fino al prossimo END.\n\n' +
      'Storico e impostazioni restano invariati. Confermi il ripristino?')) return;
    if (isHistorical() || sessionKey() !== id) return;
    const fresh = { ...session, exercises: {}, updatedAt: Math.max(Date.now(), Number(session.updatedAt || 0) + 1) };
    delete fresh.workoutTimer;
    delete fresh.restClock;
    state.unlockedHistory = null;
    state.referenceDate = state.date;
    state.referenceDayId = state.activeDayId;
    for (const key of state.historicalVariantViews.keys()) {
      if (key.startsWith(id + ':')) state.historicalVariantViews.delete(key);
    }
    Object.assign(state.stopwatch, { running:false, startedAt:null, elapsedMs:0 });
    clearStopwatchIntervalIfIdle();
    document.querySelector('.workout-finished-notice')?.remove();
    upsertSession(fresh);
    render();
  }

  function endWorkoutTimer() {
    if (historyLocked() || !state.plan) return;
    const day = state.plan.days.find((d) => d.id === state.activeDayId);
    if (!day) return;

    const session = getOrCreateSession(day);
    const timer = session.workoutTimer;
    if (!timer?.startedAt || timer.endedAt) return;

    clearRestClock(session);
    createMissingPerformanceComparisons(day, session);

    const endedAt = Date.now();
    session.workoutTimer = {
      ...timer,
      endedAt,
      durationMs: workoutElapsedMs(timer, endedAt),
      pausedMs: Math.max(0, Number(timer.pausedMs || 0)) + (timer.pausedAt ? Math.max(0, endedAt - Number(timer.pausedAt)) : 0),
      pausedAt: null,
    };
    session.updatedAt = Math.max(Date.now(), Number(session.updatedAt || 0) + 1);
    state.unlockedHistory = null;
    for (const key of state.historicalVariantViews.keys()) {
      if (key.startsWith(sessionKey() + ':')) state.historicalVariantViews.delete(key);
    }
    upsertSession(session);
    renderExercises();
    showWorkoutFinished(session.workoutTimer.durationMs);
  }

  function showWorkoutFinished(durationMs) {
    document.getElementById('workoutFinishedNotice')?.remove();
    const notice = document.createElement('div');
    notice.id = 'workoutFinishedNotice';
    notice.className = 'workout-finished-notice';
    notice.setAttribute('role', 'status');
    const check = document.createElement('span');
    check.className = 'workout-finished-check';
    check.setAttribute('aria-hidden', 'true');
    check.textContent = '✓';
    const title = document.createElement('strong');
    title.textContent = 'Allenamento completato';
    const duration = document.createElement('span');
    duration.className = 'workout-finished-duration';
    duration.textContent = formatWorkoutTotalTime(durationMs);
    notice.append(check, title, duration);
    document.body.appendChild(notice);
    window.setTimeout(() => notice.remove(), 2800);
  }

  function renderWorkoutTotalTimer(session) {
    if (state.totalTimerIntervalId) {
      clearInterval(state.totalTimerIntervalId);
      state.totalTimerIntervalId = null;
    }

    const update = () => {
      const timer = session?.workoutTimer || null;
      const startedAt = Number(timer?.startedAt || 0);
      const endedAt = Number(timer?.endedAt || 0);
      const running = startedAt > 0 && endedAt === 0;

      const elapsedMs = workoutElapsedMs(timer);
      if (els.workoutPauseBtn) {
        els.workoutPauseBtn.disabled = historyLocked() || !running;
        els.workoutPauseBtn.textContent = running && timer.pausedAt ? 'RIPRENDI' : 'PAUSA';
      }

      const formatted = formatWorkoutTotalTime(elapsedMs);
      els.workoutTotalDisplay.textContent = formatted;
      if (els.workoutTotalDisplayTop) els.workoutTotalDisplayTop.textContent = formatted;
      els.workoutStartBtn.disabled = historyLocked() || running;
      els.workoutEndBtn.disabled = historyLocked() || !running;
    };

    update();

    const timer = session?.workoutTimer || null;
    if (timer?.startedAt && !timer?.endedAt && !timer?.pausedAt) {
      state.totalTimerIntervalId = window.setInterval(update, 500);
    }
  }

  function formatWorkoutTotalTime(ms) {
    const totalSeconds = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  function completeSet(log, i) {
    const load = String(log.loads[i] ?? '').trim().replace(',', '.');
    return load !== '' && Number.isFinite(Number(load)) && Number(log.reps[i]) > 0;
  }

  function estimatedRest(log, i) {
    // New logs attach the interval to the set followed by the rest.
    // Older logs kept it on the next set.
    const interval = log.timings?.[i]?.afterMs ?? log.timings?.[i+1]?.intervalMs;
    if (!Number.isFinite(interval) || !completeSet(log, i) || !completeSet(log, i+1)) return null;
    return Math.max(0, Math.round(interval / 1000) - 3 * Number(log.reps[i+1]));
  }

  function restLabel(log, i) {
    const seconds = estimatedRest(log, i);
    return seconds === null ? '' : formatStopwatch(seconds * 1000);
  }

  function restoreRestClock(session, forceReset = false) {
    // Drop obsolete timers after a set removal or a reload from an older version.
    const saved = session.restClock;
    if (saved && !isHistorical() && saved.index >= session.exercises[saved.exerciseId]?.setCount - 1) {
      delete session.restClock;
      forceReset = true;
    }
    const clock = isHistorical() ? null : session.restClock;
    const watch = state.stopwatch;
    if (!forceReset && !clock && watch.sessionId === session.id && !watch.owner) return;
    Object.assign(watch, {
      sessionId: session.id, owner: clock?.exerciseId,
      elapsedMs: clock?.elapsedMs ?? 0, startedAt: clock?.startedAt ?? null,
      running: !!clock?.startedAt,
    });
    if (watch.running) ensureStopwatchInterval();
    else clearStopwatchIntervalIfIdle();
    updateAllStopwatchDisplays();
  }

  function saveManualClock() {
    const session = state.store.sessions.find(s => s.id === sessionKey());
    if (!session?.restClock || isHistorical()) return;
    const { elapsedMs, startedAt } = state.stopwatch;
    Object.assign(session.restClock, { elapsedMs, startedAt, manual: true });
    scheduleSave(session);
  }

  function clearRestClock(session, exerciseId, index) {
    const clock = session.restClock;
    if (!clock || (exerciseId !== undefined && clock.exerciseId !== exerciseId) ||
        (index !== undefined && clock.index !== index)) return;
    delete session.restClock;
    restoreRestClock(session);
  }

  function confirmSetTime(session, exerciseId, i) {
    const log = session.exercises[exerciseId];
    const now = Date.now();
    log.timings[i] = { completedAt: now };
    if (isHistorical() || session.workoutTimer?.endedAt) return;
    const clock = session.restClock;
    if (i > 0 && clock?.exerciseId === exerciseId && clock.index === i - 1) {
      const elapsed = clock.elapsedMs + (clock.startedAt ? now - clock.startedAt : 0);
      log.timings[i-1] = { ...log.timings[i-1], afterMs: Math.max(0, elapsed) };
    }
    const lastSet = i >= log.setCount - 1;
    if (lastSet) delete session.restClock;
    else session.restClock = { exerciseId, index: i, startedAt: now, elapsedMs: 0 };
    restoreRestClock(session, lastSet);
    refreshRestLabels(log, exerciseId, i);
  }

  function refreshRestLabels(log, exerciseId, i) {
    const card = els.exerciseList.querySelector(`[data-exercise-id="${CSS.escape(exerciseId)}"]`);
    for (const index of [i-1, i]) {
      const label = card?.querySelector(`tr[data-set-index="${index}"] .set-rest`);
      if (label && !label.classList.contains('live')) label.textContent = restLabel(log, index);
    }
  }

  // One audio source for the shared stopwatch, independent of the number of cards.
  function setupRestAlerts() {
    const button = document.getElementById('restSoundToggle');
    const storageKey = 'workout-logbook:rest-sound';
    const choice = document.getElementById('restSoundChoice');
    const choiceKey = storageKey + ':voice';
    try {
      const saved = localStorage.getItem(choiceKey);
      if (saved && [...choice.options].some(option => option.value === saved)) choice.value = saved;
    } catch {}
    choice.addEventListener('change', () => {
      try { localStorage.setItem(choiceKey, choice.value); } catch {}
      if (enabled) play(cues[0], true);
    });
    const thresholds = [45, 60, 90, 120, 150, 240];
    const cues = thresholds.map((at, index) => ({
      at, repeats: index + 1,
      notes: [880 + 80 * index, 1320 + 120 * index],
    }));
    let enabled = true;
    try { enabled = localStorage.getItem(storageKey) !== 'off'; } catch {}
    let context, output, start, previousMs = 0, request = 0, preview = false;

    const test = document.getElementById('duckTest');
    const result = document.getElementById('duckResult');
    const delayed = document.getElementById('delayedTest');
    const timing = document.getElementById('testTiming');
    let restoreAudio, testTimeout, reportTimeout, countdown, wasHidden, delayedRun = false;

    function clearCountdown() {
      if (!countdown) return;
      clearTimeout(countdown);
      countdown = null;
      delayed.textContent = 'TEST 10s';
      renderButton();
    }

    delayed.addEventListener('click', () => {
      if (countdown) {
        clearCountdown();
        timing.textContent = 'Test annullato';
        return;
      }
      if (!enabled || restoreAudio) return;
      const player = window.wolosiYouTubePlayer?.();
      if (!player || player.getPlayerState() !== 1 || player.isMuted()) {
        timing.textContent = 'Avvia YouTube con audio';
        return;
      }
      unlock(); // Start Web Audio while the user gesture is still active.
      clearTimeout(reportTimeout);
      result.textContent = '';
      timing.textContent = 'Ora cambia app';
      const due = Date.now() + 10000;
      wasHidden = false;
      function tick() {
        const left = due - Date.now();
        if (left > 0) {
          delayed.textContent = 'Annulla · ' + Math.ceil(left / 1000) + 's';
          countdown = setTimeout(tick, Math.min(1000, left));
          return;
        }
        clearCountdown();
        const where = document.hidden ? 'Background' : wasHidden ? 'Al rientro' : 'In primo piano';
        timing.textContent = where + ' · ' + (10 - left / 1000).toFixed(1) + ' s';
        if (left < -1500) {
          result.textContent = 'Timer in ritardo, prova saltata';
          return;
        }
        if (window.wolosiYouTubePlayer?.() !== player) {
          result.textContent = 'Player cambiato';
          return;
        }
        runTest(true);
      }
      tick();
      renderButton();
    });

    const retry = document.getElementById('restoreYT');
    function unmute(player, message) {
      try { player.unMute(); } catch {}
      clearTimeout(reportTimeout);
      reportTimeout = setTimeout(() => {
        if (window.wolosiYouTubePlayer?.() !== player) {
          result.textContent = '';
          return;
        }
        try {
          if (player.isMuted() === false) {
            result.textContent = player.getPlayerState() === 2 ? 'Premi Play su YouTube' : message;
            return;
          }
        } catch {}
        result.textContent = 'Verifica audio YouTube';
        retry.hidden = false;
        retry.onclick = () => {
          retry.hidden = true;
          if (window.wolosiYouTubePlayer?.() === player) unmute(player, 'Audio YT attivo');
        };
      }, 400);
    }

    function finishTest() {
      if (!restoreAudio) return;
      clearTimeout(testTimeout);
      try { restoreAudio(); } catch { result.textContent = 'Verifica il volume YouTube'; }
      restoreAudio = null;
      test.textContent = 'Prova muto';
      delayedRun = false;
      renderButton();
    }

    test.addEventListener('click', () => runTest(false));
    async function runTest(background) {
      if (!background) timing.textContent = '';
      if (!enabled || restoreAudio) return;
      if (output && !preview) {
        result.textContent = 'Avviso di recupero in corso';
        return;
      }
      stopCue();
      const token = request;
      const player = window.wolosiYouTubePlayer?.();
      try {
        if (!player || player.getPlayerState() !== 1) {
          if (background) {
            result.textContent = 'YouTube fermo · solo segnale';
            await play(cues[0], true);
            if (token === request && !output) timing.textContent += ' · audio non avviato';
            return;
          }
          result.textContent = 'Avvia YouTube in WOLOSI';
          return;
        }
        if (player.isMuted()) {
          result.textContent = 'YouTube già muto';
          return;
        }
        clearTimeout(reportTimeout);
        retry.hidden = true;
        let muted = false;
        const sample = setTimeout(() => {
          try { muted = player.isMuted(); } catch {}
          result.textContent = muted ? 'YT in muto' : 'Muto non rilevato';
        }, 500);
        restoreAudio = () => {
          clearTimeout(sample);
          unmute(player, muted ? 'YT attivo → muto → attivo' : 'Muto non rilevato');
        };
        result.textContent = 'Prova in corso…';
        player.mute();
      } catch {
        finishTest();
        result.textContent = 'Verifica audio YouTube';
        return;
      }
      delayedRun = background;
      delayed.disabled = true;
      test.disabled = true;
      test.textContent = 'In prova…';
      testTimeout = setTimeout(() => {
        if (background && !output) timing.textContent += ' · audio non avviato';
        stopCue();
      }, 1150);
      try {
        await play(cues[0], true, true);
        if (token === request && !output) throw new Error();
        if (background && token === request) timing.textContent += ' · segnale programmato';
      } catch {
        if (token === request) {
          stopCue();
          timing.textContent = 'Audio non disponibile';
        }
      }
    }
    window.addEventListener('pagehide', () => { if (restoreAudio) stopCue(); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && countdown) wasHidden = true;
      if (document.hidden && restoreAudio && !delayedRun) stopCue();
    });

    function stopCue() {
      finishTest();
      request++;
      preview = false;
      output?.disconnect();
      output = null;
    }

    async function unlock() {
      if (!enabled) return false;
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return;
      try {
        if (!context || context.state === 'closed') context = new Audio();
        if (context.state !== 'running') await context.resume();
        return context.state === 'running';
      } catch { return false; }
    }

    async function play({ notes, repeats }, isPreview = false, testing = false) {
      if (!testing) stopCue();
      preview = isPreview;
      const token = request;
      const deadline = Date.now() + 1200;
      if (!await unlock() || token !== request || Date.now() > deadline) return;
      output = context.createGain();
      output.gain.value = Math.SQRT2; // +3 dB on rest cues only
      output.connect(context.destination);
      const base = context.currentTime + (testing ? 0.15 : 0);
      const cueOutput = output;
      // Each voice is one count, regardless of how many notes it contains.
      const [low, high] = notes;
      const voices = {
        bitone: [
          { hz: low, duration: 0.29 },
          { hz: high, offset: 0.36, duration: 0.43 },
        ],
        trill: [{ hz: 1800, type: 'triangle', duration: 0.6, trill: true }],
        bell: [
          { hz: low, peak: 0.11, duration: 0.8, decay: true },
          { hz: low * 2.71, peak: 0.05, duration: 0.34, decay: true },
        ],
        buzzer: [{ hz: low * 0.75, type: 'square', peak: 0.08, duration: 0.32 }],
        whistle: [{ hz: high, sweep: high * 1.45, duration: 0.48 }],
      };
      const voice = voices[choice.value] || voices.bitone;
      let remaining = repeats * voice.length;
      for (let n = 0; n < repeats; n++) {
        for (const note of voice) {
          const tone = context.createOscillator();
          const gain = context.createGain();
          const time = base + n * 0.95 + (note.offset || 0);
          const end = time + note.duration;
          const peak = note.peak ?? 0.16;
          tone.type = note.type || 'sine';
          tone.frequency.setValueAtTime(note.hz, time);
          if (note.trill) {
            for (let i = 1; i < 6; i++) tone.frequency.setValueAtTime(i % 2 ? 2400 : 1800, time + i * 0.1);
          }
          if (note.sweep) {
            tone.frequency.linearRampToValueAtTime(note.sweep, time + 0.28);
            tone.frequency.linearRampToValueAtTime(note.hz, end);
          }
          gain.gain.setValueAtTime(0, time);
          gain.gain.linearRampToValueAtTime(peak, time + 0.012);
          if (!note.decay) gain.gain.linearRampToValueAtTime(peak * 0.6875, end - 0.12);
          gain.gain.exponentialRampToValueAtTime(0.0001, end);
          tone.connect(gain).connect(cueOutput);
          tone.onended = () => {
            if (--remaining === 0 && output === cueOutput && !testing) stopCue();
          };
          tone.start(time);
          tone.stop(end);
        }
      }
    }

    function crossedCue(previous, elapsed) {
      return cues.find(({ at }) => previous < at * 1000 &&
        elapsed >= at * 1000 && elapsed - at * 1000 < 2000);
    }

    function renderButton() {
      test.disabled = !enabled || !!restoreAudio || !!countdown;
      delayed.disabled = !enabled || !!restoreAudio;
      button.setAttribute('aria-checked', String(enabled));
      button.title = enabled ? 'Disattiva suoni recupero' : 'Attiva suoni recupero';
    }
    renderButton();
    button.addEventListener('click', () => {
      enabled = !enabled;
      if (!enabled && countdown) {
        clearCountdown();
        timing.textContent = 'Test annullato';
      }
      try { localStorage.setItem(storageKey, enabled ? 'on' : 'off'); } catch {}
      renderButton();
      previousMs = stopwatchElapsedMs();
      if (enabled) unlock();
      else stopCue();
    });
    // Safari requires a user gesture before the first sound.
    for (const event of ['touchend', 'click', 'keydown', 'input']) {
      document.addEventListener(event, e => {
        if (!button.contains(e.target) && (state.stopwatch.running ||
            e.target.closest?.('.today-set, .stopwatch, .copy-last-btn, #workoutStartBtn'))) unlock();
      }, { capture: true });
    }

    return (elapsedMs) => {
      const watch = state.stopwatch;
      const session = state.store.sessions.find(s => s.id === sessionKey());
      const muted = !enabled || !watch.running || isHistorical() ||
        session?.workoutTimer?.pausedAt ||
        (session?.workoutTimer?.endedAt && state.unlockedHistory !== session.id);
      if (muted || start !== watch.startedAt || elapsedMs < previousMs) {
        if (!preview) stopCue();
      } else {
        // Skip missed cues after a suspended tab, and never replay a threshold.
        const cue = crossedCue(previousMs, elapsedMs);
        if (cue) play(cue);
      }
      previousMs = elapsedMs;
      start = watch.startedAt;
    };
  }

  function setupStopwatch(fragment) {
    const display = fragment.querySelector('.stopwatch-display');
    const goBtn = fragment.querySelector('.stopwatch-go');
    const pauseBtn = fragment.querySelector('.stopwatch-pause');
    const resetBtn = fragment.querySelector('.stopwatch-reset');

    const updateLocal = () => {
      if (!display) return;
      display.textContent = formatStopwatch(stopwatchElapsedMs());
      goBtn.disabled = historyLocked() || state.stopwatch.running;
      pauseBtn.disabled = historyLocked() || !state.stopwatch.running;
      resetBtn.disabled = historyLocked() || stopwatchElapsedMs() < 1000;
    };

    goBtn.addEventListener('click', () => {
      if (historyLocked() || state.stopwatch.running) return;
      state.stopwatch.startedAt = Date.now();
      state.stopwatch.running = true;
      ensureStopwatchInterval();
      saveManualClock();
      updateAllStopwatchDisplays();
    });

    pauseBtn.addEventListener('click', () => {
      if (historyLocked() || !state.stopwatch.running) return;
      state.stopwatch.elapsedMs = stopwatchElapsedMs();
      state.stopwatch.startedAt = null;
      state.stopwatch.running = false;
      clearStopwatchIntervalIfIdle();
      saveManualClock();
      updateAllStopwatchDisplays();
    });

    resetBtn.addEventListener('click', () => {
      if (historyLocked() || stopwatchElapsedMs() < 1000) return;
      state.stopwatch.elapsedMs = 0;
      state.stopwatch.startedAt = Date.now();
      state.stopwatch.running = true;
      ensureStopwatchInterval();
      saveManualClock();
      updateAllStopwatchDisplays();
    });

    updateLocal();
  }

  function stopwatchElapsedMs() {
    if (!state.stopwatch.running || !state.stopwatch.startedAt) {
      return state.stopwatch.elapsedMs;
    }
    return state.stopwatch.elapsedMs + (Date.now() - state.stopwatch.startedAt);
  }

  function formatStopwatch(ms) {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  function ensureStopwatchInterval() {
    if (state.stopwatch.intervalId) return;
    state.stopwatch.intervalId = window.setInterval(updateAllStopwatchDisplays, 250);
  }

  function clearStopwatchIntervalIfIdle() {
    if (state.stopwatch.running || !state.stopwatch.intervalId) return;
    clearInterval(state.stopwatch.intervalId);
    state.stopwatch.intervalId = null;
  }

  function updateAllStopwatchDisplays() {
    const elapsedMs = stopwatchElapsedMs();
    updateRestAlerts(elapsedMs);
    const text = formatStopwatch(elapsedMs);
    const clock = !isHistorical() && state.store.sessions.find(s => s.id === sessionKey())?.restClock;
    const card = clock && els.exerciseList.querySelector(`[data-exercise-id="${CSS.escape(clock.exerciseId)}"]`);
    const activeLabel = card && card.querySelector(`tr[data-set-index="${clock.index}"] .set-rest`);
    const live = els.exerciseList.querySelector('.set-rest.live');
    if (live && live !== activeLabel) {
      live.classList.remove('live');
      live.textContent = '';
    }
    if (activeLabel && (activeLabel === live || !activeLabel.textContent)) {
      activeLabel.classList.add('live');
      if (activeLabel.textContent !== text) activeLabel.textContent = text;
    }
    document.querySelectorAll('.stopwatch').forEach((wrap) => {
      const display = wrap.querySelector('.stopwatch-display');
      const goBtn = wrap.querySelector('.stopwatch-go');
      const pauseBtn = wrap.querySelector('.stopwatch-pause');
      const resetBtn = wrap.querySelector('.stopwatch-reset');

      if (display) display.textContent = text;
      if (goBtn) goBtn.disabled = historyLocked() || state.stopwatch.running;
      if (pauseBtn) pauseBtn.disabled = historyLocked() || !state.stopwatch.running;
      if (resetBtn) resetBtn.disabled = historyLocked() || text === '00:00';
    });
  }

  function updateSeriesField(day, exercise, effectiveId, setIndex, field, value) {
    if (historyLocked()) return;
    const session = getOrCreateSession(day);
    const current = normalizeExerciseLog(session.exercises[effectiveId], exercise.sets);
    if (!current.timings[setIndex] && !completeSet(current, setIndex)) {
      const draft = [...(current.drafts[setIndex] || [current.loads[setIndex], current.reps[setIndex], current.rir[setIndex]])];
      draft[['loads', 'reps', 'rir'].indexOf(field)] = value;
      current.drafts[setIndex] = draft;
      session.exercises[effectiveId] = current;
      scheduleSave(session, false);
      return;
    }
    // A legacy confirmed set can have no timestamp. Keep it confirmed during edits.
    current.timings[setIndex] ??= {};
    const values = ensureLength(current[field], current.setCount);
    values[setIndex] = value;
    session.exercises[effectiveId] = { ...current, [field]: values };
    refreshRestLabels(session.exercises[effectiveId], effectiveId, setIndex);
    scheduleSave(session, String(value ?? '').trim() !== '', effectiveId);
    renderDaySummary(day, session);
  }

  function updateNotes(day, exercise, effectiveId, value) {
    if (historyLocked()) return;
    const session = getOrCreateSession(day);
    const current = normalizeExerciseLog(session.exercises[effectiveId], exercise.sets);
    session.exercises[effectiveId] = { ...current, notes: value };
    scheduleSave(session, String(value ?? '').trim() !== '', effectiveId);
  }

  // Completion is checked on committed edits, never on refresh/render or every keystroke.
  function maybeFinishWorkout(day, session) {
    if (!day || !session || historyLocked() || isHistorical() ||
        session.id !== sessionKey() || !session.workoutTimer?.startedAt ||
        session.workoutTimer.endedAt) return;
    const filled = value => String(value ?? '').trim() !== '';
    const complete = day.exercises.every(exercise => {
      const variant = selectedVariant(day, exercise, session);
      const log = normalizeExerciseLog(session.exercises?.[variant.id], exercise.sets);
      if (exercise.optional && !hasExerciseSeriesData(log)) return true;
      return Array.from({ length: log.setCount }, (_, i) =>
        filled(log.loads[i]) && filled(log.reps[i])
      ).every(Boolean);
    });
    if (complete && window.confirm('Tutte le serie sono compilate. Hai finito l’allenamento?')) {
      endWorkoutTimer();
    }
  }

  function scheduleSave(session, autoStart = false, exerciseId = null) {
    if (exerciseId) refreshExerciseComparison(session, exerciseId);
    const shouldStart = autoStart && !session.workoutTimer?.startedAt;
    if (shouldStart) {
      session.workoutTimer = {
        startedAt: Date.now(),
        endedAt: null,
        durationMs: null,
        pausedAt: null,
        pausedMs: 0,
      };
    }
    session.updatedAt = Math.max(Date.now(), Number(session.updatedAt || 0) + 1);
    upsertSession(session);
    if (shouldStart) renderWorkoutTotalTimer(session);
  }

  function getOrCreateSession(day) {
    const id = `${day.id}:${state.date}`;
    let session = state.store.sessions.find((s) => s.id === id);
    if (!session) {
      session = {
        id,
        date: state.date,
        dayId: day.id,
        exercises: {},
        updatedAt: 0,
      };
      state.store.sessions.push(session);
    }

    for (const exercise of day.exercises) {
      const effectiveId = selectedVariant(day, exercise, session).id;
      session.exercises[effectiveId] = normalizeExerciseLog(session.exercises[effectiveId], exercise.sets);
    }
    return session;
  }

  function getPreviousSessions(dayId, date, limit, exerciseId = null) {
    return state.store.sessions
      .filter((s) => s.dayId === dayId && s.date < date &&
        (exerciseId ? hasVariantLog(s.exercises?.[exerciseId]) : hasAnyData(s)))
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, limit);
  }

  function hasAnyData(session) {
    return Object.values(session.exercises || {}).some((ex) => {
      const normalized = normalizeExerciseLog(ex, Math.max(
        ex?.loads?.length || 0,
        ex?.reps?.length || 0,
        ex?.rir?.length || 0
      ));
      return normalized.loads.some(Boolean)
        || normalized.reps.some(Boolean)
        || normalized.rir.some(Boolean)
        || String(normalized.notes || '').trim().length > 0;
    });
  }

  function hasStoreData(store) {
    return Array.isArray(store?.sessions) && store.sessions.some(hasAnyData);
  }

  function hasExerciseSeriesData(exerciseLog) {
    return exerciseLog.loads.some(Boolean)
      || exerciseLog.reps.some(Boolean)
      || exerciseLog.rir.some(Boolean);
  }

  function upsertSession(session) {
    const idx = state.store.sessions.findIndex((s) => s.id === session.id);
    if (idx >= 0) state.store.sessions[idx] = session;
    else state.store.sessions.push(session);
    saveStore();
  }

  function emptyExerciseLog(sets) {
    const count = Math.max(1, Number(sets) || 1);
    return {
      setCount: count,
      loads: Array.from({ length: count }, () => ''),
      reps: Array.from({ length: count }, () => ''),
      rir: Array.from({ length: count }, () => ''),
      drafts: [],
      timings: [],
      notes: '',
      performanceEvaluation: null,
    };
  }

  function normalizeExerciseLog(log, sets) {
    const fallbackCount = Math.max(1, Number(sets) || 1);
    if (!log) return emptyExerciseLog(fallbackCount);

    const count = Math.max(1, Number(log.setCount || fallbackCount));
    return {
      setCount: count,
      loads: ensureLength(log.loads || [], count),
      reps: ensureLength(log.reps || [], count),
      rir: ensureLength(log.rir || [], count),
      drafts: (log.drafts || []).slice(0, count),
      timings: (log.timings || []).slice(0, count),
      notes: log.notes || '',
      performanceEvaluation: log.performanceEvaluation || null,
    };
  }

  function ensureLength(values, length) {
    const copy = Array.from(values || []);
    while (copy.length < length) copy.push('');
    return copy.slice(0, length);
  }

  function ensureOverridesStore() {
    if (!state.store.exerciseOverrides || typeof state.store.exerciseOverrides !== 'object') {
      state.store.exerciseOverrides = {};
    }
    return state.store.exerciseOverrides;
  }

  function exerciseSlotKey(day, exercise) {
    return `${day.id}:${exercise.id}`;
  }

  function slotVariants(day, exercise) {
    const overrides = ensureOverridesStore();
    const base = exerciseSlotKey(day, exercise);
    const keys = [base, ...(Array.isArray(overrides[base]?.variantKeys) ? overrides[base].variantKeys : [])];
    return [...new Set(keys)].filter(key => key === base || overrides[key]?.id).map(key => ({
      key,
      id: overrides[key]?.id || exercise.id,
      override: overrides[key] || {},
    }));
  }

  function hasVariantLog(log) {
    if (!log) return false;
    const normalized = normalizeExerciseLog(log, 1);
    return hasExerciseSeriesData(normalized) || !!String(normalized.notes || '').trim();
  }

  // Archived variants remain in the catalog for statistics and historical sessions.
  function availableSlotVariants(day, exercise, session) {
    return slotVariants(day, exercise).filter(v => !v.override.archived ||
      ((session?.date || state.date) !== localDateISO() && hasVariantLog(session?.exercises?.[v.id])));
  }

  function selectedVariant(day, exercise, session) {
    const variants = availableSlotVariants(day, exercise, session);
    const base = variants[0].key;
    function choice(s, requireData) {
      const eligible = requireData ? variants.filter(v => !v.override.archived) : variants;
      const selected = eligible.find(v => v.key === s?.variantSelections?.[base]);
      if (selected && (!requireData || hasVariantLog(s?.exercises?.[selected.id]))) return selected;
      return eligible.find(v => hasVariantLog(s?.exercises?.[v.id]));
    }
    const current = choice(session, false);
    if (current) return current;
    const earlier = state.store.sessions.filter(s => s.dayId === day.id && s.date < (session?.date || state.date))
      .sort((a,b) => b.date.localeCompare(a.date));
    for (const prior of earlier) {
      const used = choice(prior, true);
      if (used) return used;
    }
    return variants[0];
  }

  function selectSlotVariant(session, base, variant) {
    session.variantSelections = { ...(session.variantSelections || {}), [base]: variant.key };
    session.updatedAt = Math.max(Date.now(), Number(session.updatedAt || 0) + 1);
    upsertSession(session);
    renderExercises();
  }

  function setupVariantCarousel(card, day, exercise, session, current) {
    const allVariants = slotVariants(day, exercise);
    const variants = availableSlotVariants(day, exercise, session);
    const base = variants[0].key;
    const index = variants.findIndex(v => v.key === current.key);
    const bar = document.createElement('div');
    bar.className = 'variant-carousel';
    bar.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:8px;touch-action:pan-y';
    function button(label, title, action) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.setAttribute('aria-label', title);
      b.style.cssText = 'border:1px solid #94a3b8;border-radius:7px;background:#f8fafc;color:#334155;padding:6px 9px;font-size:12px;font-weight:700';
      b.addEventListener('click', action);
      return b;
    }
    const step = delta => {
      const variant = variants[(index + delta + variants.length) % variants.length];
      if (historyLocked()) {
        state.historicalVariantViews.set(sessionKey() + ':' + base, variant.key);
        renderExercises();
      } else {
        selectSlotVariant(session, base, variant);
      }
    };
    function navigationButton(label, title, delta) {
      const b = button(label, title, () => step(delta));
      b.classList.add('variant-nav-btn');
      return b;
    }
    if (variants.length > 1) {
      bar.append(navigationButton('‹', 'Variante precedente', -1));
      const label = document.createElement('span');
      label.style.cssText = 'flex:1;text-align:center;font-size:12px;font-weight:700;color:#475569';
      label.textContent = (index === 0 ? 'Originale' : 'Variante ' + index) + (current.override.archived ? ' · Archiviata' : '') + ' · ' + (index + 1) + '/' + variants.length;
      bar.append(label, navigationButton('›', 'Variante successiva', 1));
      let start = null;
      bar.addEventListener('touchstart', e => { const t = e.touches[0]; start = { x:t.clientX, y:t.clientY }; }, {passive:true});
      bar.addEventListener('touchend', e => {
        if (!start) return;
        const t = e.changedTouches[0], dx = t.clientX-start.x, dy=t.clientY-start.y;
        start = null;
        if (Math.abs(dx)>45 && Math.abs(dx)>Math.abs(dy)*1.5) step(dx<0 ? 1 : -1);
      }, {passive:true});
    }
    bar.append(button('+ Variante', 'Aggiungi variante', () => {
      const sourceName = String(current.override?.name || exercise.name || '').trim() || exercise.name;
      const suffix = sourceName.match(/\s+(?:— Variante\s+)?(\d+)$/i);
      const baseName = suffix ? sourceName.slice(0, suffix.index).trim() : sourceName;
      const names = new Set(allVariants.map(v => String(v.override?.name || exercise.name || '').trim().toLowerCase()));
      let number = suffix ? Math.max(2, Number(suffix[1]) + 1) : 2;
      let suggestedName = baseName + ' ' + number;
      while (names.has(suggestedName.toLowerCase()) || hasDuplicateEffectiveId(day, null, sanitizeExerciseId(suggestedName))) {
        number++;
        suggestedName = baseName + ' ' + number;
      }
      const name = window.prompt('Nome della variante:', suggestedName);
      if (!name?.trim()) return;
      const suggested = sanitizeExerciseId(name);
      const raw = window.prompt('ID univoco della variante:', suggested);
      if (raw === null) return;
      const id = sanitizeExerciseId(raw);
      if (!id || hasDuplicateEffectiveId(day, null, id)) {
        alert('ID vuoto o già presente in ' + day.id);
        return;
      }
      const key = base + ':variant:' + Date.now().toString(36) + Math.random().toString(36).slice(2,8);
      const overrides = ensureOverridesStore();
      overrides[key] = { id, name: name.trim() };
      overrides[base] = { ...(overrides[base] || {}), variantKeys: [...allVariants.slice(1).map(v => v.key), key] };
      selectSlotVariant(session, base, { key, id });
    }));
    if (current.key !== base && !current.override.archived) {
      const remove = button('', 'Elimina variante', () => {
        if (historyLocked()) return;
        const recorded = [session, ...(state.store.sessions || []), ...(state.syncBase?.sessions || [])]
          .some(s => s?.dayId === day.id && (hasVariantLog(s.exercises?.[current.id]) || !!s.exercises?.[current.id]?.performanceEvaluation));
        const name = current.override.name || exercise.name;
        const message = recorded
          ? 'Archiviare "' + name + '"? Le registrazioni storiche verranno conservate.'
          : 'Eliminare definitivamente "' + name + '"?';
        if (!window.confirm(message)) return;
        const overrides = ensureOverridesStore();
        if (recorded) {
          overrides[current.key] = { ...overrides[current.key], archived: true };
        } else {
          overrides[base] = { ...(overrides[base] || {}), variantKeys: allVariants.slice(1).filter(v => v.key !== current.key).map(v => v.key) };
          delete overrides[current.key];
        }
        state.historicalVariantViews.delete(sessionKey() + ':' + base);
        selectSlotVariant(session, base, allVariants[0]);
      });
      remove.title = 'Elimina o archivia variante';
      remove.classList.add('variant-remove-btn');
      remove.style.color = '#dc2626';
      remove.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V3h8v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/></svg>';
      remove.disabled = historyLocked();
      bar.append(remove);
    }
    card.prepend(bar);
  }

  function setExerciseOverride(slotKey, patch, rerender = false) {
    const overrides = ensureOverridesStore();
    overrides[slotKey] = { ...(overrides[slotKey] || {}), ...patch };

    for (const field of ['machine', 'backrest', 'seat']) {
      if (patch[field] !== undefined && String(patch[field]).trim() === '') {
        delete overrides[slotKey][field];
      }
    }
    if (patch.id !== undefined && String(patch.id).trim() === '') {
      delete overrides[slotKey].id;
    }
    if (Object.keys(overrides[slotKey]).length === 0) delete overrides[slotKey];

    saveStore();
    if (rerender) renderExercises();
  }

  function setupMachinePhoto(fragment, slotKey, override) {
    const openBtn = fragment.querySelector('.machine-photo-open');
    const thumb = fragment.querySelector('.machine-photo-thumb');
    const addBtn = fragment.querySelector('.machine-photo-add');
    const changeBtn = fragment.querySelector('.machine-photo-change');
    const removeBtn = fragment.querySelector('.machine-photo-remove');
    const fileInput = fragment.querySelector('.machine-photo-file');

    addBtn.addEventListener('click', () => openCameraModal(slotKey, fileInput));
    changeBtn.addEventListener('click', () => openCameraModal(slotKey, fileInput));

    const version = override.imageVersion || '';
    if (version) {
      const url = machinePhotoUrl(slotKey, version);
      thumb.src = url;
      openBtn.hidden = false;
      addBtn.hidden = true;
      changeBtn.hidden = false;
      removeBtn.hidden = false;
      openBtn.addEventListener('click', () => openPhotoModal(url));
    } else {
      openBtn.hidden = true;
      addBtn.hidden = false;
      changeBtn.hidden = true;
      removeBtn.hidden = true;

      // Recovery path: the JPEG may still exist even if older logbook merges
      // lost imageVersion metadata. Probe once per slot and restore metadata.
      if (!state.photoCheckedSlots.has(slotKey)) {
        state.photoCheckedSlots.add(slotKey);
        const probeVersion = `probe-${Date.now()}`;
        fetch(machinePhotoUrl(slotKey, probeVersion), { cache: 'no-store' })
          .then((response) => {
            if (!response.ok) return;
            setExerciseOverride(slotKey, { imageVersion: Date.now() }, true);
          })
          .catch(() => {});
      }
    }

    removeBtn.addEventListener('click', async () => {
      if (!confirm('Rimuovere la foto di questa macchina?')) return;

      try {
        setSyncStatus('Rimozione foto…', 'working');
        removeBtn.disabled = true;
        changeBtn.disabled = true;

        const response = await apiFetchUrl(`/api/machine-image?slot=${encodeURIComponent(slotKey)}`, {
          method: 'DELETE',
        });

        if (!response.ok) throw new Error(await responseError(response));

        const overrides = ensureOverridesStore();
        overrides[slotKey] = {
          ...(overrides[slotKey] || {}),
          imageVersion: null,
        };
        state.photoCheckedSlots.add(slotKey);
        saveStore();
        setSyncStatus('Cloud ✓', 'ok');
        renderExercises();
      } catch (error) {
        console.error(error);
        setSyncStatus('Rimozione fallita', 'error');
        alert(error.message || 'Rimozione foto fallita');
      } finally {
        removeBtn.disabled = false;
        changeBtn.disabled = false;
      }
    });

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;

      try {
        const dataUrl = await resizeImageToJpeg(file, 1000, 0.82);
        await uploadMachinePhotoDataUrl(slotKey, dataUrl, addBtn, changeBtn);
      } catch (error) {
        console.error(error);
        setSyncStatus('Foto fallita', 'error');
        alert(error.message || 'Caricamento foto fallito');
      }
    });
  }

  async function openCameraModal(slotKey, fileInput) {
    document.dispatchEvent(new Event('wolosi:camera-open'));
    state.cameraContext = { slotKey, fileInput };
    els.cameraStatus.textContent = 'Apertura fotocamera…';
    els.cameraCaptureBtn.disabled = true;
    els.cameraModal.hidden = false;
    document.body.classList.add('modal-open');

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Fotocamera web non supportata');
      }

      stopCameraStream();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });

      if (!state.cameraContext || state.cameraContext.slotKey !== slotKey) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      state.cameraStream = stream;
      els.cameraPreview.srcObject = stream;
      await els.cameraPreview.play();
      els.cameraStatus.textContent = '';
      els.cameraCaptureBtn.disabled = false;
    } catch (error) {
      console.error(error);
      els.cameraStatus.textContent = 'Fotocamera non disponibile. Puoi usare Libreria.';
      els.cameraCaptureBtn.disabled = true;
    }
  }

  function stopCameraStream() {
    if (state.cameraStream) {
      state.cameraStream.getTracks().forEach((track) => track.stop());
      state.cameraStream = null;
    }
    if (els.cameraPreview) els.cameraPreview.srcObject = null;
  }

  function closeCameraModal() {
    stopCameraStream();
    state.cameraContext = null;
    els.cameraModal.hidden = true;
    els.cameraStatus.textContent = '';
    els.cameraCaptureBtn.disabled = true;
    document.body.classList.remove('modal-open');
  }

  async function captureCameraPhoto() {
    const context = state.cameraContext;
    const video = els.cameraPreview;
    if (!context || !video?.videoWidth || !video?.videoHeight) return;

    try {
      els.cameraCaptureBtn.disabled = true;
      els.cameraStatus.textContent = 'Salvataggio…';

      const canvas = document.createElement('canvas');
      const maxSize = 1000;
      const scale = Math.min(1, maxSize / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));

      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
      const slotKey = context.slotKey;
      closeCameraModal();
      await uploadMachinePhotoDataUrl(slotKey, dataUrl);
    } catch (error) {
      console.error(error);
      setSyncStatus('Foto fallita', 'error');
      alert(error.message || 'Scatto foto fallito');
    }
  }

  async function uploadMachinePhotoDataUrl(slotKey, dataUrl, addBtn = null, changeBtn = null) {
    try {
      setSyncStatus('Foto…', 'working');
      addBtn?.classList.add('is-disabled');
      changeBtn?.classList.add('is-disabled');

      const response = await apiFetchUrl('/api/machine-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slot: slotKey, dataUrl }),
      });

      if (!response.ok) throw new Error(await responseError(response));
      const payload = await response.json();
      setExerciseOverride(slotKey, { imageVersion: payload.imageVersion || Date.now() }, true);
      setSyncStatus('Cloud ✓', 'ok');
    } finally {
      addBtn?.classList.remove('is-disabled');
      changeBtn?.classList.remove('is-disabled');
    }
  }

  function machinePhotoUrl(slotKey, version) {
    return `/api/machine-image?slot=${encodeURIComponent(slotKey)}&v=${encodeURIComponent(version || '')}`;
  }

  function openPhotoModal(url) {
    els.photoModalImage.src = url;
    els.photoModal.hidden = false;
    document.body.classList.add('modal-open');
  }

  function closePhotoModal() {
    els.photoModal.hidden = true;
    els.photoModalImage.removeAttribute('src');
    document.body.classList.remove('modal-open');
  }

  async function resizeImageToJpeg(file, maxSize, quality) {
    const objectUrl = URL.createObjectURL(file);

    try {
      const image = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Impossibile leggere la foto'));
        img.src = objectUrl;
      });

      const scale = Math.min(1, maxSize / Math.max(image.naturalWidth, image.naturalHeight));
      const width = Math.max(1, Math.round(image.naturalWidth * scale));
      const height = Math.max(1, Math.round(image.naturalHeight * scale));

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(image, 0, 0, width, height);

      return canvas.toDataURL('image/jpeg', quality);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  async function apiFetchUrl(url, options = {}, allowPinPrompt = true) {
    const headers = new Headers(options.headers || {});
    const savedPin = localStorage.getItem(PIN_KEY);
    if (savedPin) headers.set('X-Logbook-Pin', savedPin);

    const response = await fetch(url, { ...options, headers });

    if (response.status === 401 && allowPinPrompt) {
      localStorage.removeItem(PIN_KEY);
      const pin = window.prompt('PIN del logbook:');
      if (pin === null) return response;
      localStorage.setItem(PIN_KEY, pin.trim());
      return apiFetchUrl(url, options, false);
    }

    return response;
  }

  function openHistoryModal(day, exercise, effectiveId) {
    state.historyContext = {
      day,
      exercise,
      effectiveId,
      limit: 10,
    };
    els.historyModalTitle.textContent = exercise.name;
    els.historyModalMeta.textContent = `${day.id} · storico esteso`;
    els.historyModal.hidden = false;
    document.body.classList.add('modal-open');
    renderExtendedHistory();
  }

  function closeHistoryModal() {
    state.historyContext = null;
    els.historyModal.hidden = true;
    els.historyModalScroller.innerHTML = '';
    document.body.classList.remove('modal-open');
  }

  function renderExtendedHistory() {
    const ctx = state.historyContext;
    if (!ctx) return;

    const all = getPreviousSessions(ctx.day.id, state.date, Number.MAX_SAFE_INTEGER, ctx.effectiveId);
    const visible = all.slice(0, ctx.limit);
    const needed = all.slice(0, Math.min(all.length, ctx.limit + 1));

    els.historyModalScroller.innerHTML = '';

    if (!visible.length) {
      els.historyModalScroller.innerHTML = '<div class="history-empty">Nessuno storico disponibile.</div>';
      els.historyLoadMore.hidden = true;
      return;
    }

    const maxSets = visible.reduce((max, session) => {
      const log = session.exercises?.[ctx.effectiveId];
      return Math.max(max, Number(log?.setCount) || log?.loads?.length || 0);
    }, 1);

    const table = document.createElement('table');
    table.className = 'extended-history-table';

    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    const seriesHead = document.createElement('th');
    seriesHead.textContent = 'Serie';
    headRow.appendChild(seriesHead);

    visible.forEach((session, index) => {
      const th = document.createElement('th');
      const wrap = document.createElement('div');
      wrap.className = 'extended-history-head';

      const dateLabel = document.createElement('span');
      dateLabel.textContent = shortDate(session.date);

      const indicator = document.createElement('button');
      indicator.type = 'button';
      indicator.className = 'performance-indicator performance-trigger';
      indicator.textContent = '?';

      const currentRaw = session.exercises?.[ctx.effectiveId];
      const previousSession = needed[index + 1];
      const previousRaw = previousSession?.exercises?.[ctx.effectiveId];

      restorePerformanceEvaluation(indicator, currentRaw, previousRaw, previousSession?.id);

      indicator.disabled = historyLocked() || !currentRaw || !previousRaw;
      indicator.title = indicator.disabled
        ? 'Nessuna sessione precedente confrontabile'
        : `Valuta la prestazione del ${shortDate(session.date)}`;

      indicator.addEventListener('click', () => {
        const rendered = evaluateAndPersistPerformance(
          indicator,
          session,
          ctx.effectiveId,
          currentRaw,
          previousRaw,
          previousSession?.id
        );
        if (!rendered) alert('Servono kg e ripetizioni validi in entrambe le sessioni.');
      });

      wrap.append(dateLabel, indicator);
      th.appendChild(wrap);
      headRow.appendChild(th);
    });

    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (let i = 0; i < maxSets; i += 1) {
      const tr = document.createElement('tr');
      const setCell = document.createElement('td');
      setCell.textContent = String(i + 1);
      tr.appendChild(setCell);

      for (const session of visible) {
        const td = document.createElement('td');
        td.className = 'history-value';
        const log = normalizeExerciseLog(session.exercises?.[ctx.effectiveId], Math.max(1, session.exercises?.[ctx.effectiveId]?.setCount || 1));
        td.innerHTML = formatHistoricalSet(log, i);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    els.historyModalScroller.appendChild(table);

    els.historyLoadMore.hidden = visible.length >= all.length;
  }

  function openNameModal(day, exercise, slotKey, displayName) {
    state.nameEditContext = { day, exercise, slotKey };
    els.nameModalInput.value = displayName || exercise.name || '';
    els.nameModal.hidden = false;
    document.body.classList.add('modal-open');
    setTimeout(() => {
      els.nameModalInput.focus();
      els.nameModalInput.select();
    }, 0);
  }

  function closeNameModal() {
    state.nameEditContext = null;
    els.nameModal.hidden = true;
    document.body.classList.remove('modal-open');
  }

  function saveEditedName() {
    const ctx = state.nameEditContext;
    if (!ctx) return;

    const nextName = String(els.nameModalInput.value || '').trim();
    if (!nextName) {
      alert('Il nome non può essere vuoto.');
      return;
    }

    const originalName = String(ctx.exercise.name || '').trim();
    setExerciseOverride(ctx.slotKey, { name: nextName === originalName ? '' : nextName }, false);
    closeNameModal();
    renderExercises();
  }

  function openIdModal(day, exercise, slotKey, effectiveId) {
    state.idEditContext = { day, exercise, slotKey, effectiveId };
    els.idModalInput.value = effectiveId;
    els.idModal.hidden = false;
    document.body.classList.add('modal-open');
    setTimeout(() => {
      els.idModalInput.focus();
      els.idModalInput.select();
    }, 0);
  }

  function closeIdModal() {
    state.idEditContext = null;
    els.idModal.hidden = true;
    document.body.classList.remove('modal-open');
  }

  function saveEditedId() {
    const ctx = state.idEditContext;
    if (!ctx) return;

    const nextId = sanitizeExerciseId(els.idModalInput.value);
    if (!nextId) {
      alert('L’ID non può essere vuoto.');
      return;
    }

    if (nextId === ctx.effectiveId) {
      closeIdModal();
      return;
    }

    if (hasDuplicateEffectiveId(ctx.day, ctx.slotKey, nextId)) {
      alert(`ID già usato in ${ctx.day.id}: ${nextId}`);
      return;
    }

    setExerciseOverride(ctx.slotKey, { id: nextId }, false);
    closeIdModal();
    renderExercises();
  }

  function hasDuplicateEffectiveId(day, currentKey, candidateId) {
    return day.exercises.some(exercise => slotVariants(day, exercise)
      .some(variant => variant.key !== currentKey && variant.id === candidateId));
  }

  function sanitizeExerciseId(value) {
    return String(value || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9_-]/g, '')
      .replace(/-+/g, '-');
  }

  function emptyStore() {
    return { version: 1, sessions: [], exerciseOverrides: {} };
  }

  function validateStore(store) {
    if (!store || store.version !== 1 || !Array.isArray(store.sessions)) {
      throw new Error('Formato logbook non valido');
    }
  }

  function loadLocalStore() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return emptyStore();
      const parsed = JSON.parse(raw);
      validateStore(parsed);
      if (!parsed.exerciseOverrides || typeof parsed.exerciseOverrides !== 'object') parsed.exerciseOverrides = {};
      delete parsed.localSyncBase;
      delete parsed.localSyncVersion;
      return parsed;
    } catch {
      return emptyStore();
    }
  }

  // One localStorage record keeps the data and its last cloud acknowledgement atomic.
  function loadSyncBase() {
    try {
      const base = JSON.parse(localStorage.getItem(STORE_KEY) || '{}').localSyncBase;
      if (!base) return null;
      validateStore(base);
      return base;
    } catch { return null; }
  }

  function loadSyncVersion() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}').localSyncVersion || null; } catch { return null; }
  }

  function saveLocalStore() {
    localStorage.setItem(STORE_KEY, JSON.stringify({ ...state.store, localSyncBase: state.syncBase, localSyncVersion: state.syncVersion }));
  }

  function copySyncData(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function sameValue(a, b) {
    if (a === b) return true;
    if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object') return false;
    const ak = Object.keys(a), bk = Object.keys(b);
    return ak.length === bk.length && ak.every(k => Object.prototype.hasOwnProperty.call(b, k) && sameValue(a[k], b[k]));
  }

  function syncChanges(local, base, legacy = false) {
    const byId = new Map((base?.sessions || []).map(s => [s.id, s]));
    const sessions = (local.sessions || []).filter(s => {
      const previous = byId.get(s.id);
      if (!previous) return Number(s.updatedAt || 0) > 0 && (!legacy || hasAnyData(s) || s.workoutTimer || s.variantSelections);
      // Rendering can normalize blank fields; only actual edits change updatedAt.
      return legacy ? Number(s.updatedAt || 0) > Number(previous.updatedAt || 0) : Number(s.updatedAt || 0) !== Number(previous.updatedAt || 0);
    });
    const exerciseOverrides = {};
    const before = base?.exerciseOverrides || {};
    const after = local.exerciseOverrides || {};
    for (const key of new Set([...Object.keys(after), ...(!legacy ? Object.keys(before) : [])])) {
      const slot = after[key] || {};
      const old = before[key] || {};
      const patch = {};
      for (const field of Object.keys(slot || {})) {
        if (!sameValue(slot[field], old[field])) patch[field] = slot[field];
      }
      // A removed property is encoded explicitly, rather than silently restored.
      for (const field of legacy ? [] : Object.keys(old)) {
        if (!Object.prototype.hasOwnProperty.call(slot, field)) patch[field] = null;
      }
      if (Object.keys(patch).length) exerciseOverrides[key] = patch;
    }
    return { version: 1, sessions, exerciseOverrides };
  }

  function applySyncChanges(base, changes) {
    const result = copySyncData(base);
    const byId = new Map(result.sessions.map(s => [s.id, s]));
    for (const s of changes.sessions) {
      byId.set(s.id, s);
    }
    result.sessions = [...byId.values()];
    result.exerciseOverrides ||= {};
    for (const [key, patch] of Object.entries(changes.exerciseOverrides)) {
      const slot = { ...(result.exerciseOverrides[key] || {}) };
      for (const [field, value] of Object.entries(patch)) {
        if (value === null) delete slot[field];
        else slot[field] = value;
      }
      result.exerciseOverrides[key] = slot;
    }
    return result;
  }

  function pendingSync() {
    return syncChanges(state.store, state.syncBase);
  }

  function hasPending(changes) {
    return changes.sessions.length > 0 || Object.keys(changes.exerciseOverrides).length > 0;
  }

  function updateSyncUI() {
    const reset = document.getElementById('resetTodayBtn');
    if (reset) {
      reset.hidden = isHistorical() || !canLockSession();
      reset.disabled = state.cloudBusy;
      reset.textContent = 'Azzera ' + state.activeDayId + ' di oggi';
    }
    const pending = pendingSync();
    const dirty = hasPending(pending);
    const button = document.getElementById('manualSyncBtn');
    const warning = document.getElementById('syncWarning');
    const message = document.getElementById('syncWarningText');
    const status = document.getElementById('daySyncStatus');
    const currentPending = pending.sessions.some(s => s.dayId === state.activeDayId && s.date === state.date)
      || Object.keys(pending.exerciseOverrides).some(k => k.startsWith(state.activeDayId + ':'));
    if (button) button.disabled = !state.syncReady || state.cloudBusy || (!dirty && !state.cloudError);
    const discard = document.getElementById('discardSyncBtn');
    if (discard) discard.disabled = !state.syncReady || state.cloudBusy || !dirty;
    if (status) {
      status.hidden = dirty || state.cloudError;
      status.textContent = currentPending ? 'Da sincronizzare' : state.cloudError ? 'Cloud non verificato' : state.syncBase?.sessions.some(s => s.dayId === state.activeDayId && s.date === state.date) ? 'Sincronizzato' : 'Nessuna modifica';
      status.dataset.mode = currentPending || state.cloudError ? 'working' : 'ok';
    }
    if (warning && message) {
      warning.hidden = !dirty && !state.cloudError;
      warning.dataset.mode = state.cloudError ? 'error' : 'working';
      const labels = pending.sessions.map(s => s.dayId + ' — ' + s.date.split('-').reverse().join('/'));
      const config = Object.keys(pending.exerciseOverrides).length > 0;
      const parts = [];
      if (labels.length) parts.push('Da sincronizzare:', ...labels);
      if (config) parts.push('Configurazioni esercizi modificate');
      if (state.cloudError) parts.push((state.syncErrorMessage || 'Cloud non disponibile') + '. Dati locali conservati.');
      message.textContent = parts.join('\n');
      const retry = document.getElementById('syncWarningBtn');
      if (retry) retry.disabled = !state.syncReady || state.cloudBusy;
    }
    if (state.cloudBusy) setSyncStatus('Sync…', 'working');
    else if (state.cloudError) setSyncStatus('Solo locale', 'error');
    else setSyncStatus(dirty ? 'Da sync' : 'Cloud ✓', dirty ? 'working' : 'ok');
  }

  function isCompletedForSync(session) {
    const day = state.plan?.days?.find(d => d.id === session.dayId);
    if (!day) return false;
    return day.exercises.filter(e => !e.optional).every(e => {
      const v = selectedVariant(day, e, session);
      const log = normalizeExerciseLog(session.exercises?.[v.id], e.sets);
      return log.loads.every((kg, i) => String(kg ?? '').trim() !== '' && String(log.reps[i] ?? '').trim() !== '');
    });
  }

  function saveStore() {
    try { saveLocalStore(); }
    catch (error) { console.error(error); alert('Salvataggio locale non riuscito: esporta subito il backup JSON.'); }
    updateSyncUI();
  }

  async function discardLocalChanges() {
    if (!state.syncReady || state.cloudBusy || !hasPending(pendingSync())) return;
    if (!window.confirm('Scartare TUTTE le modifiche locali non sincronizzate e ripristinare lo storico dal cloud? Le modifiche locali verranno perse.')) return;
    const before = copySyncData(state.store);
    state.cloudBusy = true;
    updateSyncUI();
    try {
      const { data: remote, version } = await fetchRemoteStore(true);
      // Do not discard edits made after the confirmation while downloading.
      if (!sameValue(before, state.store)) throw new Error('Dati locali modificati durante il download. Ripeti DISCARD.');
      const restored = copySyncData(remote);
      // Commit to persistent storage before replacing the in-memory data.
      localStorage.setItem(STORE_KEY, JSON.stringify({ ...restored, localSyncBase: remote, localSyncVersion: version }));
      state.store = restored;
      state.syncBase = remote;
      state.syncVersion = version;
      state.cloudError = false;
      state.syncErrorMessage = '';
      state.unlockedHistory = null;
      selectStartupPosition();
      state.referenceDate = state.date;
      state.referenceDayId = state.activeDayId;
      render();
      scrollToStartupTarget();
    } catch (error) {
      console.error(error);
      alert('Ripristino non riuscito: ' + (error.message || 'errore cloud') + '.');
    } finally {
      state.cloudBusy = false;
      updateSyncUI();
    }
  }

  async function syncNow() {
    if (!state.syncReady || state.cloudBusy) return;
    state.cloudBusy = true;
    updateSyncUI();
    try {
      await reconcileCloud(true);
      state.cloudError = false;
      state.syncErrorMessage = '';
      render();
    } catch (error) {
      console.error(error);
      state.cloudError = true;
      state.syncErrorMessage = error.message || 'Cloud non disponibile';
      alert('Sincronizzazione non riuscita: ' + state.syncErrorMessage + '. I dati restano sul dispositivo.');
    } finally {
      state.cloudBusy = false;
      updateSyncUI();
    }
  }

  async function apiFetch(options = {}, allowPinPrompt = true) {
    const headers = new Headers(options.headers || {});
    const savedPin = localStorage.getItem(PIN_KEY);
    if (savedPin) headers.set('X-Logbook-Pin', savedPin);

    const response = await fetch(API_URL, { ...options, headers });

    if (response.status === 401 && allowPinPrompt) {
      localStorage.removeItem(PIN_KEY);
      const pin = window.prompt('PIN del logbook:');
      if (pin === null) return response;
      localStorage.setItem(PIN_KEY, pin.trim());
      return apiFetch(options, false);
    }

    return response;
  }

  async function responseError(response) {
    try {
      const payload = await response.json();
      return payload?.error || `Errore ${response.status}`;
    } catch {
      return `Errore ${response.status}`;
    }
  }

  function setSyncStatus(text, mode) {
    if (!els.syncStatus) return;
    els.syncStatus.textContent = text;
    els.syncStatus.dataset.mode = mode || '';
  }

  function exportBackup() {
    saveLocalStore();
    const blob = new Blob([JSON.stringify(state.store, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `workout-logbook-${localDateISO()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function importBackup(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    try {
      const parsed = JSON.parse(await file.text());
      validateStore(parsed);
      delete parsed.localSyncBase;
      state.store = applySyncChanges(state.store, syncChanges(parsed, state.store, true));
      ensureOverridesStore();
      saveStore();
      renderExercises();
    } catch (error) {
      console.error(error);
      setSyncStatus('Import fallito', 'error');
      alert(error.message || 'Import fallito');
    }
  }

  function performanceSignature(log) {
    if (!log) return '';
    return JSON.stringify({
      setCount: Number(log.setCount) || 0,
      loads: Array.from(log.loads || []),
      reps: Array.from(log.reps || []),
      rir: Array.from(log.rir || []),
      intervals: log.timings?.length ? log.timings.map(t => t?.afterMs != null ? { afterMs: t.afterMs } : t?.intervalMs ?? null) : undefined,
    });
  }

  function exerciseComplete(log) {
    return log?.setCount > 0 && log.loads.length === log.setCount &&
      log.loads.every((_, i) => completeSet(log, i));
  }

  function performanceEvaluation(current, previous, previousSessionId) {
    const currentMetrics = performanceMetrics(current);
    const previousMetrics = performanceMetrics(previous);
    if (!currentMetrics || !previousMetrics) return null;
    return {
      version: 3,
      result: comparePerformance(currentMetrics, previousMetrics),
      currentSignature: performanceSignature(current),
      previousSignature: performanceSignature(previous),
      previousSessionId,
      evaluatedAt: Date.now(),
    };
  }

  // Save the comparison with the edit, without replacing the focused input.
  function refreshExerciseComparison(session, exerciseId) {
    const log = session.exercises[exerciseId];
    const prior = getPreviousSessions(session.dayId, session.date, 1, exerciseId)[0];
    const previous = prior?.exercises?.[exerciseId];
    log.performanceEvaluation = exerciseComplete(log)
      ? performanceEvaluation(log, previous, prior?.id) : null;
    const indicator = els.exerciseList.querySelector(
      `[data-exercise-id="${CSS.escape(exerciseId)}"] .current-performance-indicator`
    );
    if (!indicator) return;
    if (log.performanceEvaluation) {
      renderPerformanceIndicator(indicator, log, previous, true);
    } else {
      indicator.classList.remove('performance-up', 'performance-down', 'performance-equal');
      indicator.textContent = '?';
      indicator.title = previous ? 'Valuta la prestazione' : 'Nessuna sessione precedente confrontabile';
      indicator.removeAttribute('aria-label');
    }
  }

  function createMissingPerformanceComparisons(day, session) {
    for (const exercise of day.exercises) {
      const exerciseId = selectedVariant(day, exercise, session).id;
      const previous = getPreviousSessions(day.id, session.date, 3, exerciseId);
      const sessions = [session, ...previous];
      for (let i = 0; i + 1 < sessions.length; i++) {
        const currentSession = sessions[i];
        const priorSession = sessions[i + 1];
        const current = currentSession.exercises?.[exerciseId];
        const prior = priorSession.exercises?.[exerciseId];
        const currentMetrics = performanceMetrics(current);
        const priorMetrics = performanceMetrics(prior);
        if (!currentMetrics || !priorMetrics) continue;
        const currentSignature = performanceSignature(current);
        const previousSignature = performanceSignature(prior);
        const saved = current.performanceEvaluation;
        if (saved && saved.version === 3 && saved.currentSignature === currentSignature &&
            saved.previousSignature === previousSignature && saved.previousSessionId === priorSession.id) continue;
        current.performanceEvaluation = {
          version: 3,
          result: comparePerformance(currentMetrics, priorMetrics),
          currentSignature,
          previousSignature,
          previousSessionId: priorSession.id,
          evaluatedAt: Date.now(),
        };
        currentSession.updatedAt = Math.max(Date.now(), Number(currentSession.updatedAt || 0) + 1);
      }
    }
  }

  function evaluateAndPersistPerformance(el, session, exerciseId, currentLog, previousRawLog, previousSessionId) {
    if (!session || !exerciseId || !currentLog || !previousRawLog || !previousSessionId) return false;

    const rendered = renderPerformanceIndicator(el, currentLog, previousRawLog, true);
    if (!rendered) return false;

    const exerciseLog = session.exercises?.[exerciseId];
    if (!exerciseLog) return false;

    exerciseLog.performanceEvaluation = performanceEvaluation(currentLog, previousRawLog, previousSessionId);

    session.updatedAt = Math.max(Date.now(), Number(session.updatedAt || 0) + 1);
    saveStore();
    return true;
  }

  function restorePerformanceEvaluation(el, currentLog, previousRawLog, previousSessionId) {
    if (!el || !currentLog || !previousRawLog || !previousSessionId) return false;

    const saved = currentLog.performanceEvaluation;
    if (!saved) return false;

    const valid = saved.currentSignature === performanceSignature(currentLog)
      && saved.previousSignature === performanceSignature(previousRawLog)
      && saved.previousSessionId === previousSessionId;

    if (!valid) return false;
    return renderPerformanceIndicator(el, currentLog, previousRawLog, true);
  }

  function renderPerformanceIndicator(el, currentLog, previousRawLog, keepInteractive = false) {
    if (!el || !currentLog || !previousRawLog) return false;

    const current = performanceMetrics(currentLog);
    const previous = performanceMetrics(previousRawLog);
    if (!current || !previous) return false;

    const result = comparePerformance(current, previous);
    const symbols = { up: '↑', equal: '=', down: '↓' };
    const labels = { up: 'Prestazione migliore', equal: 'Prestazione equivalente', down: 'Prestazione inferiore' };

    el.hidden = false;
    el.classList.remove('performance-up', 'performance-down', 'performance-equal');
    el.classList.add('performance-indicator', 'performance-' + result);
    el.classList.toggle('performance-trigger', keepInteractive);
    el.textContent = symbols[result];
    el.title = `${labels[result]} · indice ${formatMetric(100*(weightedPerformanceRatio(current,previous)-1))}% · tonnellaggio ${formatMetric(current.tonnage)} kg vs ${formatMetric(previous.tonnage)} kg · e1RM ${formatMetric(current.e1rm)} vs ${formatMetric(previous.e1rm)}`;
    el.setAttribute('aria-label', el.title);
    return true;
  }

  // One scoring formula shared by cards and historical analytics.
  function setPerformanceScore(kg, reps, rir) {
    const load=Number(String(kg ?? '').replace(',','.'));
    const count=Number(reps);
    if(!Number.isFinite(load)||!Number.isFinite(count)||load<=0||count<=0)return null;
    const raw=String(rir ?? '').trim();
    const r=raw===''?0:Number(raw);
    return load*(1+(count+(Number.isFinite(r)&&r>=0?r:0))/30);
  }

  function performanceMetrics(log) {
    if (!log) return null;
    const loads=Array.from(log.loads||[]), reps=Array.from(log.reps||[]), rir=Array.from(log.rir||[]);
    const count=Math.max(loads.length,reps.length,Number(log.setCount)||0);
    let tonnage=0,score=0,totalLoad=0,validSets=0;
    for(let i=0;i<count;i++){
      const value=setPerformanceScore(loads[i],reps[i],rir[i]);
      if(value===null)continue;
      score+=value;validSets++;
      const load=Number(String(loads[i]).replace(',','.'));
      totalLoad+=load;
      tonnage+=load*Number(reps[i]);
    }
    if(!validSets||tonnage<=0)return null;
    const rests = loads.map((_, i) => estimatedRest(log, i));
    return {rests,tonnage,e1rm:score/validSets,averageLoad:totalLoad/validSets,score,validSets};
  }

  function restAdjustment(current, previous) {
    let total = 0, pairs = 0;
    current.rests.forEach((seconds, i) => {
      const baseline = previous.rests[i];
      if (!Number.isFinite(seconds) || !(baseline > 0)) return;
      const delta = baseline - seconds;
      const tolerance = Math.max(10, baseline * 0.1);
      const excess = Math.max(0, Math.abs(delta) - tolerance);
      total += Math.sign(delta) * Math.min(0.15, 0.5 * excess / baseline);
      pairs++;
    });
    return pairs ? total / pairs : 0;
  }

  function weightedPerformanceRatio(current, previous) {
    // Replace the load component of mean e1RM, keeping the reps/RIR factor.
    const loadRatio = current.averageLoad / previous.averageLoad;
    const weightedLoadRatio = Math.max(0, 1 + 1.5 * (loadRatio - 1));
    const effortRatio = (current.e1rm / current.averageLoad) / (previous.e1rm / previous.averageLoad);
    return Number((weightedLoadRatio * effortRatio + restAdjustment(current, previous)).toFixed(12));
  }

  function comparePerformance(current, previous) {
    const strengthRatio = weightedPerformanceRatio(current, previous);
    const volumeRatio = current.tonnage / previous.tonnage;

    // Forte calo di capacità stimata: il volume extra non basta a chiamarlo progresso.
    if (strengthRatio < 0.95) return 'down';

    // Capacità sostanzialmente mantenuta: decide il lavoro totale.
    if (strengthRatio >= 0.98 && strengthRatio <= 1.02) {
      if (volumeRatio > 1.03) return 'up';
      if (volumeRatio < 0.97) return 'down';
      return 'equal';
    }

    // Capacità chiaramente superiore: verde se il volume non crolla in modo marcato.
    if (strengthRatio > 1.02) {
      if (volumeRatio >= 0.95) return 'up';
      return 'equal';
    }

    // Lieve calo di capacità (2–5%): un volume molto maggiore lo rende equivalente,
    // non migliore; altrimenti è un peggioramento.
    if (volumeRatio > 1.05) return 'equal';
    return 'down';
  }

  function formatMetric(value) {
    return Number(value).toLocaleString('it-IT', { maximumFractionDigits: 1 });
  }

  function formatHistoricalSet(log, index) {
    if (!log) return '—';
    const load = log.loads?.[index] || '';
    const reps = log.reps?.[index] || '';
    const rir = log.rir?.[index] || '';
    if (!load && !reps && rir === '') return '—';

    const main = [];
    if (load) main.push(`${escapeHtml(load)}`);
    if (reps) main.push(`× ${escapeHtml(reps)}`);

    const mainHtml = main.length
      ? `<span class="history-main">${main.join(' ')}</span>`
      : '';
    const rirHtml = rir !== ''
      ? `<span class="history-rir">RIR ${escapeHtml(rir)}</span>`
      : '';

    const rest = restLabel(log, index);
    const restHtml = rest ? `<small class="set-rest" title="Recupero stimato">${rest}</small>` : '';
    return `<span class="history-stack">${mainHtml}${rirHtml}${restHtml}</span>`;
  }

  function localDateISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function shortDate(iso) {
    if (!iso) return '—';
    const [, m, d] = iso.split('-');
    return `${d}/${m}`;
  }

  function sanitizeDecimal(value) {
    const normalized = String(value).replace(',', '.').replace(/[^0-9.]/g, '');
    const firstDot = normalized.indexOf('.');
    if (firstDot < 0) return normalized;
    return normalized.slice(0, firstDot + 1) + normalized.slice(firstDot + 1).replaceAll('.', '');
  }

  function sanitizeInteger(value, maxDigits) {
    return String(value).replace(/[^0-9]/g, '').slice(0, maxDigits);
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }
})();
