(() => {
  const tiles = {
    ash: { mark: '░', name: 'Пепел', hp: 1, points: 0 },
    shale: { mark: '≋', name: 'Сланец', hp: 2, points: 5 },
    amber: { mark: '◆', name: 'Янтарь', hp: 3, points: 20 },
    crystal: { mark: '✦', name: 'Кристалл', hp: 4, points: 35 }
  };
  const palettes = {
    ash: ['#765039','#b58155'], shale: ['#545260','#8f8999'],
    amber: ['#645451','#ffc451'], crystal: ['#42465e','#66f2e5']
  };
  function sprite(kind) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext('2d');
    for (let x=0; x<32; x++) {
      const dx = x-16;
      const roof = 2+Math.floor(Math.abs(dx)/2);
      const seam = 18-Math.floor(Math.abs(dx)/2);
      for (let y=roof; y<seam+13; y++) {
        const grain = Math.abs(Math.sin((x>>1)*31+(y>>1)*47)*981) % 1;
        ctx.fillStyle = palettes[kind][grain>.76 ? 1 : 0];
        ctx.fillRect(x,y,1,1);
        ctx.fillStyle = y<seam ? '#ffffff28' : dx>0 ? '#00000048' : '#00000013';
        ctx.fillRect(x,y,1,1);
      }
    }
    return canvas.toDataURL();
  }
  const sprites = Object.fromEntries(Object.keys(tiles).map(kind => [kind,sprite(kind)]));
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
        if (block.hp) {
          const image = document.createElement('img');
          image.src = sprites[block.kind];
          image.alt = tiles[block.kind].name;
          cell.append(image);
          cell.dataset.damaged = block.hp < tiles[block.kind].hp;
          const label = document.createElement('small');
          label.textContent = block.hp+' HP · +'+tiles[block.kind].points;
          cell.append(label);
        } else cell.textContent = '·';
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

  let striking = false;
  async function dig(index) {
    if (striking || !turns) return;
    striking = true;
    const target = columns[index].querySelector('.mine-block:not([data-kind="empty"])');
    const effect = document.createElement('span');
    effect.className = tool.blast ? 'mine-charge' : 'mine-pick';
    effect.setAttribute('aria-hidden','true');
    target.append(effect);
    const drop = target.getBoundingClientRect().top - board.getBoundingClientRect().top + 45;
    const animation = effect.animate([
      {transform:'translateY(-'+drop+'px) rotate(-35deg)',opacity:0},
      {opacity:1,offset:.2},
      {transform:'translateY(0) rotate(15deg)',opacity:1}
    ], {duration:matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 420,easing:'ease-in',fill:'forwards'});
    await animation.finished;
    effect.remove();
    striking = false;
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
    mine = columns.map(() => ['ash', 'shale', pick(['shale', 'amber']), pick(['shale','amber','amber','crystal']), pick(['amber','amber','crystal'])].map(kind => ({ kind, hp: tiles[kind].hp })));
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
