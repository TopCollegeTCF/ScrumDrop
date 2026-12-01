import { randomInt } from 'node:crypto';

// Выплаты — в сотых долях полной ставки за одну линию.
export const slotSymbols = [
  { code: 'cherry', weight: 22, multiplier: 240 },
  { code: 'lemon', weight: 20, multiplier: 280 },
  { code: 'bell', weight: 16, multiplier: 380 },
  { code: 'star', weight: 13, multiplier: 530 },
  { code: 'gem', weight: 10, multiplier: 730 },
  { code: 'seven', weight: 9, multiplier: 1150 },
  { code: 'wild', weight: 4, multiplier: 2500 },
  { code: 'scatter', weight: 6, multiplier: 0 },
] as const;

export type SlotSymbol = (typeof slotSymbols)[number]['code'];

// Индексы слева направо, сетка хранится построчно.
export const slotLines = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 4, 8], [6, 4, 2]] as const;
export const slotBonusSpins = 3;
export const slotScatterCount = 3;
const totalWeight = slotSymbols.reduce((sum, symbol) => sum + symbol.weight, 0);

function rollSymbol(): SlotSymbol {
  let value = randomInt(totalWeight);
  for (const symbol of slotSymbols) {
    if (value < symbol.weight) return symbol.code;
    value -= symbol.weight;
  }
  throw new Error('В таблице слотов не найден выпавший символ');
}

export function scoreSlotGrid(grid: readonly SlotSymbol[]) {
  return slotLines.flatMap((cells, line) => {
    const symbols = cells.map((cell) => grid[cell]);
    const match = symbols.find((symbol) => symbol !== 'wild') ?? 'wild';
    const multiplier = slotSymbols.find((symbol) => symbol.code === match)?.multiplier ?? 0;
    if (!multiplier || !symbols.every((symbol) => symbol === match || symbol === 'wild')) return [];
    return [{ line, cells, symbol: match, multiplier }];
  });
}

function rollGrid() {
  const grid = Array.from({ length: 9 }, rollSymbol);
  return { grid, wins: scoreSlotGrid(grid), scatters: grid.filter((symbol) => symbol === 'scatter').length };
}

export function playSlots(amount: number) {
  const first = rollGrid();
  const bonus = first.scatters >= slotScatterCount;
  const spins = bonus ? [first, ...Array.from({ length: slotBonusSpins }, rollGrid)] : [first];
  let multiplier = 0;
  const frames = spins.map((spin) => {
    const previousPayout = Math.floor(amount * multiplier / 100);
    multiplier += spin.wins.reduce((sum, win) => sum + win.multiplier, 0);
    return { ...spin, payout: Math.floor(amount * multiplier / 100) - previousPayout };
  });
  return { spins: frames, bonus, payout: Math.floor(amount * multiplier / 100) };
}

export type SlotResult = ReturnType<typeof playSlots>;
