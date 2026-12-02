(() => {
  const tiles = {
    ash: { mark: '░', name: 'Пепел', hp: 1, points: 0 },
    shale: { mark: '≋', name: 'Сланец', hp: 2, points: 5 },
    amber: { mark: '◆', name: 'Янтарь', hp: 3, points: 20 },
    crystal: { mark: '✦', name: 'Кристалл', hp: 4, points: 35 }
  };
  const tools = [
    { name: 'Кирка', power: 3 },
    { name: 'Тяжёлая кирка', power: 5 },
    { name: 'Взрыв', blast: true }
  ];
  const bestKey = 'scrumdrop-rift-best-v1';
  const byId = id => document.getElementById(id);
  const board = byId('mine-board');
  const status = byId('mine-status');
  const start = byId('mine-start');
  let mine = [];
  let tool;
  let turns = 0;
  let score = 0;
  let bonusUsed = false;
  let best = Number(localStorage.getItem(bestKey)) || 0;

  const pick = values => values[Math.floor(Math.random() * values.length)];
  const columns = Array.from({ length: 4 }, (_, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mine-column';
    button.onclick = () => dig(index);
    board.append(button);
    return button;
  });

  function draw() {
    byId('mine-score').textContent = score;
    byId('mine-turns').textContent = turns;
    byId('mine-best').textContent = best;
    byId('mine-tool').textContent = turns ? tool.name + (tool.blast ? ' · до трёх столбцов' : ' · ' + tool.power + ' удара') : '';
    start.disabled = turns > 0;
    for (const [index, column] of columns.entries()) {
      const blocks = mine[index] || [];
      const next = blocks.find(block => block.hp > 0);
      column.disabled = !turns || !next;
      column.setAttribute('aria-label', 'Столбец ' + (index + 1) + (next ? ' · ' + tiles[next.kind].name + ', прочность ' + next.hp : ''));
      column.replaceChildren();
      for (const block of blocks) {
        const cell = document.createElement('span');
        cell.className = 'mine-block';
        cell.dataset.kind = block.hp ? block.kind : 'empty';
        cell.title = block.hp ? tiles[block.kind].name : 'Расчищено';
        cell.innerHTML = block.hp ? '<strong>' + tiles[block.kind].mark + '</strong>' + block.hp : '·';
        column.append(cell);
      }
      const chest = document.createElement('span');
      chest.className = next ? 'mine-chest' : 'mine-chest open';
      chest.textContent = !blocks.length || next ? '▣ Сундук' : '✓ +60';
      column.append(chest);
    }
    board.hidden = !mine.length;
  }

  function hit(index, power, blast = false) {
    const blocks = mine[index];
    if (!blocks) return;
    let block = blocks.find(block => block.hp > 0);
    if (!block) return;
    if (blast) power = block.hp;
    while (block && power > 0) {
      const damage = Math.min(power, block.hp);
      power -= damage;
      block.hp -= damage;
      if (block.hp) break;
      score += tiles[block.kind].points;
      if (block.kind === 'crystal' && !bonusUsed) {
        bonusUsed = true;
        turns += 2;
      }
      block = blocks.find(block => block.hp > 0);
      if (!block) score += 60;
    }
  }

  function dig(index) {
    const previousScore = score;
    const hadBonus = bonusUsed;
    turns--;
    if (tool.blast) {
      for (const lane of [index - 1, index, index + 1]) hit(lane, 0, true);
    } else {
      hit(index, tool.power);
    }
    const bonus = !hadBonus && bonusUsed ? ' Кристалл дал ещё два хода.' : '';
    if (mine.every(lane => lane.every(block => !block.hp))) turns = 0;
    if (turns) {
      status.textContent = 'За ход · +' + (score - previousScore) + ' очков.' + bonus;
      tool = pick(tools);
    } else {
      if (score > best) {
        localStorage.setItem(bestKey, score);
        best = score;
      }
      status.textContent = 'Раунд завершён. Очки · ' + score + '.';
      start.textContent = 'Новый раунд';
    }
    draw();
    if (!turns) start.focus();
    else if (columns[index].disabled) columns.find(button => !button.disabled)?.focus();
  }

  start.onclick = () => {
    mine = columns.map(() => ['ash', 'shale', pick(['shale', 'amber']), pick(['amber', 'crystal']), 'crystal'].map(kind => ({ kind, hp: tiles[kind].hp })));
    turns = 7;
    score = 0;
    bonusUsed = false;
    tool = tools[0];
    status.textContent = 'Выбери столбец.';
    draw();
    columns[0].focus();
  };
  draw();
})();
