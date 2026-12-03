// Правила слоёв (docs/ARCHITECTURE.md) проверяются тестом: нарушение — красный npm test.
//
//   core            ← ни от кого не зависит (только npm-пакеты и node:*)
//   domain          ← только core и shared/ (чистая логика: без БД, HTTP и Redis)
//   infrastructure  ← только core (PostgreSQL, Redis, миграции)
//   application     ← domain, core, infrastructure (сценарии с транзакциями; без Express)
//   api             ← application, domain, core (Express: разбор запроса → сценарий → JSON; без SQL)
//   app.ts, main.ts, scripts/ — сборка и точки входа, им можно всё.
//
// Фронтенд (frontend/js):
//   core            ← только core
//   ui              ← core, ui
//   features/<имя>  ← core, ui, своя папка и shared/ (разделы не импортируют друг друга — только через
//                     core/sections.js и core/events.js)
//   app             ← core, ui, features
//   main.js         — точка входа, ей можно всё.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const repoRoot = path.resolve(srcDir, '..', '..');

type Layer = 'core' | 'domain' | 'infrastructure' | 'application' | 'api' | 'root';

const ALLOWED: Record<Exclude<Layer, 'root'>, { layers: Layer[]; packages: RegExp }> = {
  core: { layers: ['core'], packages: /^(node:|zod$)/ },
  domain: { layers: ['domain', 'core'], packages: /^node:crypto$/ },
  infrastructure: { layers: ['infrastructure', 'core'], packages: /^(node:|pg$|redis$|embedded-postgres$)/ },
  application: { layers: ['application', 'domain', 'core', 'infrastructure'], packages: /^(node:|zod$|bcryptjs$|pg$)/ },
  api: { layers: ['api', 'application', 'domain', 'core'], packages: /^(node:|express$|zod$)/ },
};

function layerOf(file: string): Layer {
  const rel = path.relative(srcDir, file).split(path.sep);
  return (['core', 'domain', 'infrastructure', 'application', 'api'] as const).find((l) => l === rel[0]) ?? 'root';
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith('.ts') ? [full] : [];
  });
}

const IMPORT = /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

test('слои импортируют только то, что им разрешено', () => {
  const problems: string[] = [];
  for (const file of walk(srcDir)) {
    const layer = layerOf(file);
    if (layer === 'root') continue;
    const rules = ALLOWED[layer];
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(IMPORT)) {
      const spec = (match[1] ?? match[2])!;
      const where = `${path.relative(srcDir, file)} → ${spec}`;
      if (!spec.startsWith('.')) {
        if (!rules.packages.test(spec)) problems.push(`${where}: пакет не для слоя ${layer}`);
        continue;
      }
      const target = path.resolve(path.dirname(file), spec);
      if (!target.startsWith(srcDir)) {
        // Вне src можно только в shared/ (общие для браузера и сервера движки) — домену и сценариям.
        const shared = target.startsWith(path.join(repoRoot, 'shared') + path.sep);
        if (!(shared && (layer === 'domain' || layer === 'application'))) problems.push(`${where}: выход за пределы src`);
        continue;
      }
      const targetLayer = layerOf(target);
      if (targetLayer === 'root' || !rules.layers.includes(targetLayer)) {
        problems.push(`${where}: ${layer} не может зависеть от ${targetLayer}`);
      }
    }
  }
  assert.deepEqual(problems, [], `Нарушены правила слоёв:\n${problems.join('\n')}`);
});

const frontendDir = path.join(repoRoot, 'frontend', 'js');
const FRONT_ALLOWED: Record<string, string[]> = {
  core: ['core'],
  ui: ['core', 'ui'],
  features: ['core', 'ui'],
  app: ['core', 'ui', 'features'],
};

function walkJs(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walkJs(full) : full.endsWith('.js') ? [full] : [];
  });
}

test('фронтенд: модули импортируют только то, что им разрешено', () => {
  const problems: string[] = [];
  for (const file of walkJs(frontendDir)) {
    const [layer, feature] = path.relative(frontendDir, file).split(path.sep);
    if (layer === 'main.js') continue;
    const allowed = FRONT_ALLOWED[layer!];
    const source = readFileSync(file, 'utf8');
    if (!allowed) {
      problems.push(`${path.relative(frontendDir, file)}: неизвестный слой`);
      continue;
    }
    if (/window\.ScrumDrop/.test(source)) problems.push(`${path.relative(frontendDir, file)}: глобальный window.ScrumDrop*`);
    for (const match of source.matchAll(IMPORT)) {
      const spec = (match[1] ?? match[2])!;
      const where = `${path.relative(frontendDir, file)} → ${spec}`;
      if (!spec.startsWith('.')) {
        problems.push(`${where}: пакеты без сборки не подключить`);
        continue;
      }
      // Адрес модуля в браузере: frontend/js отдаётся как /js, shared — как /shared.
      const url = new URL(spec, 'http://site/js/' + path.relative(frontendDir, file).split(path.sep).join('/'));
      if (url.pathname.startsWith('/shared/')) {
        if (layer !== 'features') problems.push(`${where}: shared/ — только разделам`);
        continue;
      }
      if (!url.pathname.startsWith('/js/')) {
        problems.push(`${where}: выход за пределы frontend/js`);
        continue;
      }
      const [targetLayer, targetFeature] = url.pathname.slice(4).split('/');
      const sameFeature = layer === 'features' && targetLayer === 'features' && targetFeature === feature;
      if (!sameFeature && !allowed.includes(targetLayer!)) problems.push(`${where}: ${layer} не может зависеть от ${targetLayer}`);
    }
  }
  assert.deepEqual(problems, [], `Нарушены правила модулей фронтенда:\n${problems.join('\n')}`);
});
