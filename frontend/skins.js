'use strict';

(() => {
  const SD = window.ScrumDrop;
  const $ = id => document.getElementById(id);
  const make = (tag, text = '', className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
  const format = new Intl.NumberFormat('ru-RU');
  const coins = amount => `${format.format(amount)} ${SD.coinWord(amount)}`;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const rarities = {
    consumer: 'Ширпотреб', industrial: 'Промышленное качество', military: 'Армейское качество',
    restricted: 'Запрещённое', classified: 'Засекреченное', covert: 'Тайное', extraordinary: 'Чрезвычайно редкое',
    common: 'Обычный', rare: 'Редкий', epic: 'Эпический', legendary: 'Легендарный',
  };
  const wearNames = {
    FN: 'Прямо с завода', MW: 'Немного поношенное', FT: 'После полевых испытаний',
    WW: 'Поношенное', BS: 'Закалённое в боях',
  };
  const skinName = skin => skin.model ? `${skin.model} · ${skin.name}` : skin.name;
  const pending = new Map();

  async function order(key, path, body) {
    const userId = SD.user.id;
    key = `${userId}:${key}`;
    if (!pending.has(key)) pending.set(key, SD.uuid());
    try {
      const data = await SD.api(path, { method: 'POST', body: { ...body, requestId: pending.get(key) } });
      pending.delete(key);
      return data;
    } catch (error) {
      if (error.status > 0 && error.status < 500) pending.delete(key);
      throw error;
    }
  }

  function skinCard(skin, options = {}) {
    const { action, compact = false } = options;
    const card = make('article', '', 'skin-card');
    card.dataset.rarity = skin.rarity;
    if (skin.wear) card.dataset.wear = skin.wear;
    if (skin.variantCode) card.dataset.variant = skin.variantCode;
    if (skin.image) {
      const art = make('img', '', 'skin-art');
      art.src = skin.image;
      art.alt = '';
      art.width = 392;
      art.height = 196;
      if (!compact) art.loading = 'lazy';
      card.append(art);
    } else {
      const legacy = make('span', '◆', 'skin-legacy-art');
      legacy.setAttribute('aria-hidden', 'true');
      card.append(legacy);
    }
    const detail = make('div', '', 'skin-detail');
    const model = make('small', skin.model || 'Предмет коллекции', 'skin-model');
    const name = make('strong', skin.name, 'skin-name');
    detail.append(model, name, make('span', rarities[skin.rarity], 'skin-rarity'));
    if (skin.wear) {
      const condition = make('div', '', 'skin-condition');
      const wear = make('span', skin.wear, 'skin-wear');
      wear.title = wearNames[skin.wear];
      wear.setAttribute('aria-label', `${skin.wear} · ${wearNames[skin.wear]}`);
      condition.append(wear);
      if (skin.starTrack) condition.append(make('span', 'StarTrack', 'skin-mark'));
      detail.append(condition);
    }
    if (skin.price != null) detail.append(make('span', coins(skin.price), 'skin-price'));
    if (action) {
      const button = make('button', action.label, 'skin-card-action');
      button.type = 'button';
      button.addEventListener('click', action.run);
      detail.append(button);
    }
    card.append(detail);
    return card;
  }

  const detail = $('detail');
  const caseCount = $('case-count');
  const buy = $('buy');
  const reel = $('case-reel');
  let currentCase;
  let opening = false;
  let reelAnimations = [];

  function refreshCaseButton() {
    if (!currentCase) return;
    buy.textContent = SD.user ? `Открыть за ${coins(currentCase.price * Number(caseCount.value))}` : 'Войти, чтобы открыть';
  }

  function openCase(box) {
    if (opening) return;
    currentCase = box;
    $('preview').src = box.image;
    $('preview').hidden = false;
    $('name').textContent = box.name;
    resetReels();
    $('case-results').replaceChildren();
    $('rewards').replaceChildren(...box.items.map(item => skinCard(item)));
    $('result').textContent = '';
    $('result').classList.remove('error');
    caseCount.value = '1';
    refreshCaseButton();
    if (!detail.open) detail.showModal();
  }

  function fillerSkin(box, bySkin, fallback) {
    let value = Math.random();
    for (const item of box.items) {
      value -= item.chance;
      if (value > 0) continue;
      const variants = bySkin.get(item.code);
      const wearRoll = Math.random() * 100;
      const wear = wearRoll < 14 ? 'BS' : wearRoll < 32 ? 'WW' : wearRoll < 72 ? 'FT' : wearRoll < 90 ? 'MW' : 'FN';
      const starTrack = Math.random() < .03;
      return variants?.find(skin => skin.wear === wear && skin.starTrack === starTrack) ?? fallback;
    }
    return fallback;
  }

  function resetReels() {
    for (const animation of reelAnimations) animation.cancel();
    reelAnimations = [];
    reel.hidden = true;
    reel.replaceChildren();
    detail.classList.remove('case-batch');
  }

  async function rollCases(box, openings, bySkin) {
    resetReels();
    const vertical = openings.length > 1;
    const reduced = motion.matches;
    const winningIndex = vertical ? 15 : 24;
    const reels = openings.map(({ item }, index) => {
      const frame = make('div', '', 'case-reel-frame');
      const track = make('div', '', 'case-reel-track');
      if (index === 0) track.id = 'case-track';
      const winner = skinCard(item, { compact: true });
      if (reduced) track.append(winner);
      else {
        track.append(...Array.from({ length: winningIndex + (vertical ? 3 : 5) }, (_, pos) =>
          pos === winningIndex ? winner : skinCard(fillerSkin(box, bySkin, item), { compact: true })));
      }
      frame.append(track);
      return { frame, track, winner };
    });
    detail.classList.toggle('case-batch', vertical);
    reel.classList.toggle('case-vertical', vertical);
    reel.replaceChildren(...reels.map(({ frame }) => frame));
    reel.hidden = false;
    $('preview').hidden = true;
    if (!reduced) {
      const move = vertical ? 'translateY' : 'translateX';
      const offsets = reels.map(({ frame, winner }) => vertical
        ? (frame.clientHeight - winner.offsetHeight) / 2 - winner.offsetTop
        : (frame.clientWidth - winner.offsetWidth) / 2 - winner.offsetLeft);
      reelAnimations = reels.map(({ track }, index) => track.animate([
        { transform: `${move}(0px)` },
        { transform: `${move}(${offsets[index]}px)` },
      ], { duration: 2400, easing: 'cubic-bezier(.10,.60,.15,1)', fill: 'forwards' }));
      await Promise.all(reelAnimations.map(animation => animation.finished));
    }
    for (const { winner } of reels) winner.classList.add('skin-winner');
  }

  caseCount.addEventListener('change', refreshCaseButton);
  detail.addEventListener('cancel', event => { if (opening) event.preventDefault(); });
  buy.addEventListener('click', async () => {
    if (opening || !currentCase) return;
    const box = currentCase;
    const userId = SD.user?.id;
    if (!userId) {
      detail.close();
      SD.openLogin('#catalog', box.code);
      return;
    }
    const count = Number(caseCount.value);
    const status = $('result');
    const close = $('case-close');
    opening = buy.disabled = caseCount.disabled = close.disabled = true;
    status.classList.remove('error');
    status.textContent = 'Открываем кейс…';
    $('case-results').replaceChildren();
    try {
      const data = await order(`case:${box.code}:${count}`, `/cases/${box.code}/open`, { count });
      if (SD.user?.id !== userId) return;
      SD.setBalance(data.balance);
      const bySkin = new Map();
      for (const skin of data.reelItems) {
        if (!bySkin.has(skin.code)) bySkin.set(skin.code, []);
        bySkin.get(skin.code).push(skin);
      }
      if (count > 1) status.textContent = `Открываем кейсы · ${count}`;
      await rollCases(box, data.openings, bySkin);
      if (SD.user?.id !== userId) return;
      $('case-results').replaceChildren(...data.openings.map(round => skinCard(round.item)));
      status.textContent = count === 1 ? `Выпал скин «${data.openings[0].item.name}»` : `Получено ${count} ${count === 5 ? 'скинов' : 'скина'}`;
      await SD.refreshAccount();
    } catch (error) {
      status.classList.add('error');
      status.textContent = error.message;
      if (SD.user?.id === userId && typeof error.details?.balance === 'number') SD.setBalance(error.details.balance);
    } finally {
      opening = buy.disabled = caseCount.disabled = close.disabled = false;
    }
  });

  const confirm = $('skin-confirm');
  const confirmButton = $('skin-confirm-apply');
  let trade;
  function openSale(skin, id) {
    if (!SD.user) return;
    trade = { skin, id };
    $('skin-confirm-title').textContent = 'Продажа предмета';
    $('skin-confirm-item').replaceChildren(skinCard(skin));
    $('skin-confirm-status').textContent = '';
    confirmButton.textContent = `Продать за ${coins(skin.price)}`;
    confirm.showModal();
  }

  confirm.addEventListener('cancel', event => { if (confirmButton.disabled) event.preventDefault(); });
  confirmButton.onclick = async () => {
    if (!SD.user || !trade || confirmButton.disabled) return;
    const { skin, id } = trade;
    const userId = SD.user.id;
    const close = confirm.querySelector('.close');
    confirmButton.disabled = close.disabled = true;
    try {
      const data = await order(`sell:${id}`, `/inventory/${id}/sell`, {});
      if (SD.user?.id !== userId) { confirm.close(); return; }
      SD.setBalance(data.balance);
      await SD.refreshAccount();
      confirm.close();
      $('inventory-status').textContent = `Предмет «${skin.name}» продан за ${coins(data.price)}.`;
    } catch (error) { $('skin-confirm-status').textContent = error.message; }
    finally { confirmButton.disabled = close.disabled = false; }
  };

  function inventoryCard(row) { return { ...row.item, price: row.price }; }

  const upgradeSubmit = $('upgrade-submit');
  const upgradeForm = $('upgrade-form');
  const upgradeStatus = $('upgrade-status');
  const needle = $('upgrade-needle');
  const coinSlider = $('upgrade-coins');
  const gear = $('upgrade-gear');
  const settingsDialog = $('upgrade-settings');
  const speedInput = $('upgrade-speed');
  const presetButtons = [...document.querySelectorAll('.upgrade-presets button')];
  const defaultSettings = { speed: 'normal', presets: presetButtons.map(button => Number(button.dataset.chance)) };
  const spinDurations = { fast: 1200, normal: 2600, slow: 4200 };
  const presetInputs = defaultSettings.presets.map((_, index) => {
    const label = make('label', `Кнопка ${index + 1}`);
    const input = make('input');
    Object.assign(input, { type: 'number', min: '1', max: '85', step: '1', inputMode: 'numeric', required: true });
    label.append(input);
    $('upgrade-preset-inputs').append(label);
    return input;
  });
  const filters = ['search', 'min', 'max', 'sort'].map(key => $('upgrade-' + key));
  const chanceFormat = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 2 });
  const asChance = bps => chanceFormat.format(bps / 10_000);
  const selectedIds = new Set();
  let upgradeSkins;
  let catalogRequest;
  let catalogError = '';
  let settings = defaultSettings;
  let presetIndex = 3;
  let previewPreset = false;
  let coinAmount = 0;
  let targetCode;
  let upgradeBusy = false;
  let angle = 0;
  let lastSpin;
  let wheelTarget;
  let wheelDisplayed = 0;
  let wheelFrame;

  const settingsKey = () => `scrumdrop:upgrade-settings:${SD.user?.id ?? 'guest'}`;
  const preferredChanceBps = () => settings.presets[presetIndex] * 100;

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(settingsKey()));
      if (saved && Object.hasOwn(spinDurations, saved.speed) && Array.isArray(saved.presets) &&
          saved.presets.length === presetButtons.length &&
          saved.presets.every(value => Number.isInteger(value) && value >= 1 && value <= 85)) return saved;
    } catch { /* The upgrader can run with defaults if storage is unavailable. */ }
    return defaultSettings;
  }

  function fillSettingsForm(values) {
    speedInput.value = values.speed;
    presetInputs.forEach((input, index) => { input.value = values.presets[index]; });
  }

  gear.onclick = () => {
    fillSettingsForm(settings);
    settingsDialog.showModal();
  };
  $('upgrade-settings-reset').onclick = () => fillSettingsForm(defaultSettings);
  $('upgrade-settings-form').onsubmit = event => {
    event.preventDefault();
    settings = { speed: speedInput.value, presets: presetInputs.map(input => input.valueAsNumber) };
    try { localStorage.setItem(settingsKey(), JSON.stringify(settings)); } catch {}
    settingsDialog.close();
    previewPreset = true;
    renderUpgrade();
  };

  settings = loadSettings();

  function drawWheel(chanceBps) {
    const canvas = $('upgrade-wheel');
    const ctx = canvas.getContext('2d');
    const center = canvas.width / 2;
    const top = -Math.PI / 2;
    const bottom = Math.PI / 2;
    const sweep = Math.PI * chanceBps / 10_000;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    function ring(radius, width, color, start = top, end = top + Math.PI * 2) {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.arc(center, center, radius, start, end);
      ctx.stroke();
    }
    ring(270, 2, '#4e3b65');
    ring(235, 47, '#2e2440');
    if (chanceBps) {
      const gradient = ctx.createLinearGradient(0, 310, 0, 560);
      gradient.addColorStop(0, '#d6f498');
      gradient.addColorStop(.58, '#b9ea96');
      gradient.addColorStop(1, '#eab760');
      ring(235, 47, gradient, bottom - sweep, bottom + sweep);
    }
    ring(197, 2, '#59446e');
    for (let tick = 0; tick < 60; tick++) {
      const rad = top + Math.PI * tick / 30;
      ctx.beginPath();
      ctx.strokeStyle = tick % 5 === 0 ? '#b495c8' : '#655174';
      ctx.lineWidth = tick % 5 === 0 ? 3 : 2;
      ctx.moveTo(center + Math.cos(rad) * 188, center + Math.sin(rad) * 188);
      ctx.lineTo(center + Math.cos(rad) * 177, center + Math.sin(rad) * 177);
      ctx.stroke();
    }
  }

  function setWheelChance(chanceBps) {
    if (wheelTarget === chanceBps) return;
    const firstDraw = wheelTarget === undefined;
    wheelTarget = chanceBps;
    cancelAnimationFrame(wheelFrame);
    if (motion.matches || firstDraw) {
      wheelDisplayed = chanceBps;
      drawWheel(chanceBps);
      return;
    }
    const from = wheelDisplayed;
    const start = performance.now();
    function advance(now) {
      const progress = Math.max(0, Math.min(1, (now - start) / 280));
      wheelDisplayed = from + (chanceBps - from) * (1 - (1 - progress) ** 3);
      drawWheel(wheelDisplayed);
      if (progress < 1) wheelFrame = requestAnimationFrame(advance);
    }
    wheelFrame = requestAnimationFrame(advance);
  }

  const selectedRows = () => SD.inventory.filter(row => selectedIds.has(row.id));
  const totalPrice = rows => rows.reduce((sum, row) => sum + row.price, 0);
  const chanceFor = (stake, target) => Math.floor(stake * 9500 / target.price);
  const validChance = bps => bps >= 100 && bps <= 8500;

  function removeUnavailableSources() {
    const owned = new Set(SD.inventory.map(row => row.id));
    for (const id of selectedIds) if (!owned.has(id)) selectedIds.delete(id);
  }

  function availableTargets(stake) {
    if (!stake || !upgradeSkins) return [];
    const [search, min, max, sort] = filters.map(input => input.value);
    const terms = search.trim().toLocaleLowerCase('ru').replaceAll('ё', 'е');
    const lower = min === '' ? 0 : Number(min);
    const upper = max === '' ? Infinity : Number(max);
    const preferred = preferredChanceBps();
    const tolerance = Math.min(800, Math.round(preferred / 4));
    return upgradeSkins
      .filter(skin => skin.price > stake && skin.price >= lower && skin.price <= upper &&
        (!terms || [skinName(skin), skin.wear, skin.starTrack ? 'startrack' : ''].join(' ')
          .toLocaleLowerCase('ru').replaceAll('ё', 'е').includes(terms)))
      .map(skin => ({ skin, bps: chanceFor(stake, skin) }))
      .filter(({ bps }) => validChance(bps) && Math.abs(bps - preferred) <= tolerance)
      .sort((a, b) => sort === 'low' ? a.skin.price - b.skin.price : sort === 'high' ? b.skin.price - a.skin.price :
        Math.abs(a.bps - preferred) - Math.abs(b.bps - preferred) || a.skin.price - b.skin.price);
  }

  function clearSpin() {
    lastSpin = null;
    angle = 0;
    needle.style.transform = '';
    upgradeStatus.dataset.outcome = '';
    upgradeStatus.textContent = '';
  }

  function pickCard(skin, pressed, disabled, label, onClick) {
    const card = skinCard(skin);
    const button = make('button', '', 'skin-pick');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(pressed));
    button.disabled = disabled;
    card.dataset.selected = String(pressed);
    card.append(button);
    button.onclick = event => {
      const grid = card.parentElement;
      const index = [...grid.children].indexOf(card);
      onClick();
      if (event.detail === 0) grid.children[index]?.querySelector('button')?.focus({ preventScroll: true });
    };
    return card;
  }

  function renderUpgrade() {
    const user = SD.user;
    const balance = user?.balance ?? 0;
    coinAmount = Math.min(coinAmount, balance);
    const rows = selectedRows();
    const stake = totalPrice(rows) + coinAmount;
    const candidates = rows.length ? availableTargets(stake) : [];
    const selected = rows.length && upgradeSkins?.find(skin => skin.variantCode === targetCode);
    const targetBps = selected ? chanceFor(stake, selected) : 0;
    const target = selected && selected.price > stake && validChance(targetBps) ? selected : null;
    if (!target && !upgradeBusy) targetCode = null;
    const shownChance = target ? targetBps : lastSpin?.chanceBps ?? (rows.length || previewPreset ? preferredChanceBps() : 0);
    $('upgrade-percent').value = shownChance ? asChance(shownChance) : '—';
    $('upgrade-wheel-caption').textContent = target || lastSpin ? 'Шанс выигрыша' : 'Примерный шанс';
    setWheelChance(shownChance);
    $('upgrade-source-count').textContent = `${rows.length} / 6`;
    $('upgrade-source-value').value = stake ? `Итого: ${coins(stake)}` : '';
    coinSlider.max = balance;
    coinSlider.value = coinAmount;
    coinSlider.disabled = !user || upgradeBusy || balance === 0;
    coinSlider.setAttribute('aria-valuetext', coins(coinAmount));
    $('upgrade-coins-value').value = coins(coinAmount);
    $('upgrade-coins-max').textContent = `Доступно ${coins(balance)}`;
    $('upgrade-source').replaceChildren(...(rows.length ? rows.map(row => {
      const skin = inventoryCard(row);
      return pickCard(skin, true, upgradeBusy, `Убрать ${skinName(skin)} из ставки`, () => toggleSource(row.id));
    }) : [make('p', 'Выберите до шести предметов из списка ниже.', 'upgrade-placeholder')]));
    const displayedTarget = target ?? lastSpin?.target;
    $('upgrade-target').replaceChildren(displayedTarget ? skinCard(displayedTarget) :
      make('p', 'Цель появится здесь после выбора из каталога.', 'upgrade-placeholder'));
    upgradeSubmit.disabled = !user || upgradeBusy || !target;
    gear.disabled = upgradeBusy;
    for (const [index, button] of presetButtons.entries()) {
      button.dataset.chance = settings.presets[index];
      button.textContent = `${settings.presets[index]}%`;
      button.disabled = upgradeBusy;
      button.setAttribute('aria-pressed', String(index === presetIndex));
    }
    for (const input of filters) input.disabled = upgradeBusy;

    $('upgrade-inventory-count').textContent = user ? String(SD.inventory.length) : '';
    const inventoryEmpty = $('upgrade-inventory-empty');
    inventoryEmpty.replaceChildren();
    if (!user || !SD.inventory.length) {
      const link = make('a', user ? 'Открыть кейс' : 'Войти');
      link.href = user ? '#catalog' : '#login';
      inventoryEmpty.append(user ? 'В инвентаре пока пусто. ' : 'Войдите, чтобы выбрать предметы. ', link);
    }
    $('upgrade-inventory-grid').replaceChildren(...SD.inventory.map(row => {
      const skin = inventoryCard(row);
      const selected = selectedIds.has(row.id);
      return pickCard(skin, selected, upgradeBusy || (!selected && rows.length === 6),
        `${selected ? 'Убрать' : 'Добавить'} ${skinName(skin)}, ${coins(row.price)}`, () => toggleSource(row.id));
    }));

    $('upgrade-catalog-count').textContent = candidates.length ? String(candidates.length) : '';
    const catalogEmpty = $('upgrade-catalog-empty');
    catalogEmpty.textContent = candidates.length ? '' : catalogError ||
      (!user ? 'Каталог целей доступен после входа.' : !rows.length ? 'Сначала добавьте предметы в ставку.' :
        !upgradeSkins ? 'Загружаем цели…' : 'Подходящих целей нет. Попробуйте другой шанс или измените фильтры.');
    $('upgrade-catalog-grid').replaceChildren(...candidates.map(({ skin, bps }) => {
      const card = pickCard(skin, skin.variantCode === targetCode, upgradeBusy,
        `Выбрать ${skinName(skin)}, ${coins(skin.price)}, шанс ${asChance(bps)}`, () => {
          clearSpin();
          targetCode = skin.variantCode;
          renderUpgrade();
        });
      card.dataset.chanceBps = bps;
      card.querySelector('.skin-detail').append(make('span', asChance(bps), 'upgrade-chance-tag'));
      return card;
    }));
  }

  function toggleSource(id) {
    if (upgradeBusy) return;
    if (selectedIds.has(id)) selectedIds.delete(id);
    else if (selectedIds.size < 6) selectedIds.add(id);
    clearSpin();
    renderUpgrade();
  }

  async function showUpgrade() {
    renderUpgrade();
    const userId = SD.user?.id;
    if (!userId || upgradeSkins || catalogRequest) return;
    catalogError = '';
    const lookup = SD.api('/upgrader/catalog');
    catalogRequest = lookup;
    try {
      const data = await lookup;
      if (SD.user?.id === userId && catalogRequest === lookup) upgradeSkins = data.variants;
    } catch (error) {
      if (SD.user?.id === userId && catalogRequest === lookup) catalogError = error.message;
    } finally {
      if (catalogRequest === lookup) {
        catalogRequest = null;
        if (!upgradeBusy) renderUpgrade();
      }
    }
  }

  for (const [index, button] of presetButtons.entries()) {
    button.onclick = () => {
      presetIndex = index;
      previewPreset = true;
      targetCode = null;
      clearSpin();
      renderUpgrade();
    };
  }
  coinSlider.addEventListener('input', () => {
    coinAmount = coinSlider.valueAsNumber;
    clearSpin();
    renderUpgrade();
  });
  for (const input of filters) input.addEventListener('input', renderUpgrade);

  async function animateNeedle(roll, chanceBps) {
    const resultAngle = (540 + (roll + .5 - chanceBps / 2) * 360 / 10_000) % 360;
    const end = angle + (360 + resultAngle - angle % 360) % 360 + 5 * 360;
    if (!motion.matches) {
      const anim = needle.animate([{ transform: `rotate(${angle}deg)` }, { transform: `rotate(${end}deg)` }],
        { duration: spinDurations[settings.speed], easing: 'cubic-bezier(.13,.62,.18,1)', fill: 'forwards' });
      try { await anim.finished; } finally { anim.cancel(); }
    }
    angle = resultAngle;
    needle.style.transform = `rotate(${angle}deg)`;
  }

  upgradeForm.onsubmit = async event => {
    event.preventDefault();
    if (upgradeBusy || !targetCode || !selectedIds.size || !SD.user) return;
    const userId = SD.user.id;
    const sourceIds = [...selectedIds].sort((a, b) => a - b);
    const variantCode = targetCode;
    const added = coinAmount;
    upgradeBusy = true;
    upgradeStatus.dataset.outcome = '';
    upgradeStatus.textContent = 'Стрелка вращается…';
    renderUpgrade();
    try {
      const result = await order(`upgrade:${sourceIds.join(',')}:${variantCode}:${added}`, '/upgrader',
        { sourceIds, variantCode, coinAmount: added });
      if (SD.user?.id !== userId) return;
      await animateNeedle(result.roll, result.chanceBps);
      if (SD.user?.id !== userId) return;
      lastSpin = result;
      selectedIds.clear();
      targetCode = null;
      coinAmount = 0;
      SD.setBalance(result.balance);
      upgradeStatus.textContent = result.won ? `Получен предмет «${result.target.name}».` :
        'Стрелка вне цветного сектора. Ставка израсходована.';
      upgradeStatus.dataset.outcome = result.won ? 'win' : 'loss';
      await SD.refreshAccount();
    } catch (error) {
      if (SD.user?.id === userId) {
        if (error.code === 'item_not_found') await SD.refreshAccount();
        if (typeof error.details?.balance === 'number') SD.setBalance(error.details.balance);
        upgradeStatus.textContent = error.message;
      }
    } finally {
      upgradeBusy = false;
      removeUnavailableSources();
      renderUpgrade();
    }
  };


  function refreshInventory() {
    if (!($('inventory-panel').hidden || $('account').hidden)) {
      const cards = SD.inventory.map(row => {
        const skin = inventoryCard(row);
        return skinCard(skin, { action: { label: 'Продать', run: () => openSale(skin, row.id) } });
      });
      $('bag').replaceChildren(...(cards.length ? cards : [make('p', 'Здесь появятся находки из кейсов и предметы, полученные при апгрейде.', 'skin-muted')]));
    }
    if (!$('upgrade').hidden && !upgradeBusy) {
      removeUnavailableSources();
      renderUpgrade();
    }
  }

  let activeUser;
  document.addEventListener('scrumdrop:user', ({ detail: user }) => {
    if (activeUser !== user?.id) {
      activeUser = user?.id;
      pending.clear();
      selectedIds.clear();
      targetCode = null;
      coinAmount = 0;
      settings = loadSettings();
      presetIndex = 3;
      previewPreset = false;
      if (settingsDialog.open) settingsDialog.close();
      upgradeSkins = undefined;
      catalogRequest = null;
      catalogError = '';
      clearSpin();
      $('inventory-status').textContent = '';
    }
    if (!$('upgrade').hidden && !upgradeBusy && Number(coinSlider.max) !== (user?.balance ?? 0)) renderUpgrade();
  });
  window.ScrumDropSkins = Object.freeze({
    openCase,
    showUpgrade,
    refreshInventory,
    /** Карточка предмета инвентаря (для админ-панели): row — элемент из /api/inventory. */
    inventoryCard: row => skinCard(inventoryCard(row)),
  });
})();
