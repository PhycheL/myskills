#!/usr/bin/env node
/**
 * 层次框图生成：把框图定义（JSON）生成单文件 HTML（CSS 盒模型，白底黑字细实线直角），并自检数量与命名。
 *
 * 用法：node gen-layers.mjs <定义.json> <输出.html>
 *
 * 定义的写法见 ../references/rules.md 的“定义的写法”。要点：
 * - diagrams 里每张图的 layers 自上而下书写，与图里从上到下的顺序一致。
 * - 层：{ name, zones: [{ name?, cols, atoms: [...] }], sources?: [...], source_row?: boolean }
 *   zone 不写 name 时不画分区框，原子框直接放在层里；sources 是数据源，画成圆柱。
 * - 层间说明：{ support: "××支撑" }，夹在两层之间；不写时两层之间只留一道小间隙。
 *
 * 自检有“需留意”时照常生成 HTML，退出码仍为 0：逐条处理，或在汇报里说明保留的理由。
 */
import fs from 'node:fs';
import path from 'node:path';

const [data_path, out_path] = process.argv.slice(2);
if (!data_path || !out_path) {
  console.error('用法：node gen-layers.mjs <定义.json> <输出.html>');
  process.exit(2);
}

const data = JSON.parse(fs.readFileSync(path.resolve(data_path), 'utf8'));
const LIMITS = { layers: [3, 4], zones: [5, 8], atoms: [15, 22], name_length: [5, 10], ...(data.limits || {}) };
const FLAG_WORD_LIST = data.flag_words || ['自动', '智能', '推导'];

const DIAGRAM_WIDTH = 1080;
const PAD = 12;
const LABEL = 58;
const BODY_PAD = 14;
const ZONE_GAP = 14;
const ZONE_CHROME = 30;
const ATOM_GAP = 12;
const ATOM_MAX = 168;
const ATOM_MIN = 136;
const LAYER_GAP = 6;
const INLINE_COL_MAX = 5;

/**
 * 转义写进 HTML 的文字。
 * @param {string} text 原文
 * @returns {string} 转义后的文字
 */
function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * 数据源是否另起一行：定义里写了 source_row 就照它；没写时，分区列数加数据源个数超过一行放得下的列数就另起一行。
 * @param {object} layer 层定义
 * @returns {boolean} 是否另起一行
 */
function sourcesOnOwnRow(layer) {
  if (!layer.sources || !layer.sources.length) return false;
  if (typeof layer.source_row === 'boolean') return layer.source_row;
  const col_count = (layer.zones || []).reduce((sum, zone) => sum + zone.cols, 0);
  return col_count + layer.sources.length > INLINE_COL_MAX;
}

/**
 * 一层里每个原子框最多能有多宽。
 * @param {object} layer 层定义
 * @returns {number} 像素
 */
function atomWidthLimit(layer) {
  const base = DIAGRAM_WIDTH - PAD * 2 - 2 - LABEL - BODY_PAD * 2;
  const zone_list = layer.zones || [];
  const source_count = (layer.sources || []).length;
  const stacked = sourcesOnOwnRow(layer);
  const inline_source = stacked ? 0 : source_count;
  const block_count = zone_list.length + (inline_source ? 1 : 0);
  const col_count = zone_list.reduce((sum, zone) => sum + zone.cols, 0) + inline_source;
  const chrome = zone_list.filter((zone) => zone.name).length * ZONE_CHROME;
  const gap_count = zone_list.reduce((sum, zone) => sum + zone.cols - 1, 0) + Math.max(0, inline_source - 1);
  let limit = col_count ? Math.floor((base - Math.max(0, block_count - 1) * ZONE_GAP - chrome - gap_count * ATOM_GAP) / col_count) : ATOM_MAX;
  if (stacked) limit = Math.min(limit, Math.floor((base - (source_count - 1) * ATOM_GAP) / source_count));
  return limit;
}

/**
 * 生成一张框图的 HTML 片段与统计。
 * @param {object} diagram 一张图的定义
 * @param {number} index 第几张（从 0 起）
 * @returns {{ id: string, html: string, stat: object }} 片段与统计
 */
function renderDiagram(diagram, index) {
  const id = diagram.id || `diagram-${index + 1}`;
  const layer_list = diagram.layers.filter((item) => !item.support);
  const atom_width = Math.min(ATOM_MAX, ...layer_list.map(atomWidthLimit));
  // zones 是套框的分区；plain_groups 是不套分区框、直接放在层里的一组框（两个以上才算，孤框不算）
  const stat = { layers: layer_list.length, zones: 0, plain_groups: 0, atoms: 0, supports: 0, atom_width };
  const line_list = [`  <div class="diagram" id="${escapeHtml(id)}" style="--atom-w: ${atom_width}px">`];
  for (const item of diagram.layers) {
    if (item.support) {
      stat.supports += 1;
      line_list.push(`    <div class="support">⇧<span>${escapeHtml(item.support)}</span>⇧</div>`);
      continue;
    }
    const stacked = sourcesOnOwnRow(item);
    line_list.push('    <div class="layer">', `      <div class="layer-name">${escapeHtml(item.name)}</div>`, `      <div class="layer-body${stacked ? ' stack' : ''}">`);
    if (stacked) line_list.push('        <div class="row">');
    for (const zone of item.zones || []) {
      stat.atoms += zone.atoms.length;
      const grid = [
        `          <div class="grid" style="grid-template-columns: repeat(${zone.cols}, var(--atom-w))">`,
        ...zone.atoms.map((atom) => `            <div class="atom">${escapeHtml(atom)}</div>`),
        '          </div>',
      ];
      if (zone.name) {
        stat.zones += 1;
        line_list.push(`        <div class="zone" style="flex: ${zone.cols}">`, `          <div class="zone-name">${escapeHtml(zone.name)}</div>`, ...grid, '        </div>');
      } else {
        if (zone.atoms.length >= 2) stat.plain_groups += 1;
        line_list.push(`        <div class="plain" style="flex: ${zone.cols}">`, ...grid, '        </div>');
      }
    }
    if (stacked) line_list.push('        </div>');
    if (item.sources && item.sources.length) {
      line_list.push(`        <div class="source" style="flex: ${stacked ? 'none' : item.sources.length}">`, ...item.sources.map((name) => `          <div class="cylinder">${escapeHtml(name)}</div>`), '        </div>');
    }
    line_list.push('      </div>', '    </div>');
  }
  line_list.push('  </div>');
  return { id, html: line_list.join('\n'), stat };
}

const CSS = `
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: #fff; color: #000;
    font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; }
  /* 页面说明文字：不属于框图，导出图片时只截 .diagram */
  h1 { font-size: 22px; margin: 0 0 8px; }
  nav { font-size: 14px; line-height: 1.9; margin-bottom: 24px; }
  nav a { color: #000; margin-right: 18px; white-space: nowrap; }
  section { margin: 0 0 48px; }
  h2 { font-size: 18px; margin: 0 0 4px; }
  .note { font-size: 13px; margin: 0 0 10px; }

  /* 框图本体：白底、黑字、黑色细实线、直角 */
  .diagram { width: ${DIAGRAM_WIDTH}px; padding: ${PAD}px; background: #fff; color: #000; font-size: 16px; line-height: 1.2; }
  .layer { display: flex; width: 100%; border: 1px solid #000; }
  .layer + .layer { margin-top: ${LAYER_GAP}px; }
  .layer-name { flex: 0 0 ${LABEL}px; border-right: 1px solid #000; display: flex; align-items: center; justify-content: center;
    writing-mode: vertical-rl; text-orientation: upright; font-weight: 700; font-size: 17px; letter-spacing: 1px;
    white-space: nowrap; padding: 8px 0; }
  .layer-body { flex: 1; min-width: 0; display: flex; gap: ${ZONE_GAP}px; padding: ${BODY_PAD}px; align-items: stretch; }
  .layer-body.stack { flex-direction: column; }
  .row { display: flex; gap: ${ZONE_GAP}px; align-items: stretch; }
  .zone { border: 1px solid #000; padding: 10px 14px 14px; display: flex; flex-direction: column; align-items: center; min-width: 0; }
  .zone-name { font-weight: 700; font-size: 16px; margin-bottom: 10px; white-space: nowrap; }
  .plain { display: flex; align-items: center; justify-content: center; min-width: 0; }
  .grid { display: grid; gap: 10px ${ATOM_GAP}px; margin: auto 0; }
  .atom { width: var(--atom-w); height: 44px; border: 1px solid #000; display: flex; align-items: center; justify-content: center;
    white-space: nowrap; font-size: 15px; }
  .support { height: 40px; display: flex; align-items: center; justify-content: center; font-size: 16px; letter-spacing: 1px; }
  .support span { margin: 0 12px; }
  .source { display: flex; gap: ${ATOM_GAP}px; align-items: center; justify-content: center; min-width: 0; }
  .cylinder { position: relative; width: var(--atom-w); height: 46px; margin-top: 12px; border: 1px solid #000; border-top: none;
    border-radius: 0 0 50% 50% / 0 0 10px 10px; display: flex; align-items: center; justify-content: center;
    white-space: nowrap; font-size: 15px; padding-top: 8px; }
  .cylinder::before { content: ""; position: absolute; left: -1px; right: -1px; top: -10px; height: 20px;
    border: 1px solid #000; border-radius: 50%; background: #fff; }
`;

const page_title = data.title || '层次框图';
const part_list = data.diagrams.map((diagram, index) => ({ diagram, ...renderDiagram(diagram, index) }));
const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtml(page_title)}</title>
<style>${CSS}</style>
</head>
<body>
<h1>${escapeHtml(page_title)}</h1>
<nav>
${part_list.map(({ diagram, id }) => `  <a href="#${escapeHtml(id)}">${escapeHtml(diagram.title || id)}</a>`).join('\n')}
</nav>

${part_list.map(({ diagram, id, html: fragment, stat }) => `<section>
  <h2>${escapeHtml(diagram.title || id)}</h2>
  <p class="note">${stat.layers} 层、${stat.zones + stat.plain_groups} 个分区${stat.plain_groups ? `（其中 ${stat.plain_groups} 个不套分区框）` : ''}、${stat.atoms} 个原子框</p>
${fragment}
</section>`).join('\n\n')}
</body>
</html>
`;
fs.mkdirSync(path.dirname(path.resolve(out_path)), { recursive: true });
fs.writeFileSync(path.resolve(out_path), html);

/**
 * 数值是否落在闭区间内。
 * @param {number} value 数值
 * @param {[number, number]} range 下限与上限
 * @returns {boolean} 是否在范围内
 */
function within(value, range) {
  return value >= range[0] && value <= range[1];
}

// 自检：数量范围、命名长度、重名、括注、承诺做法的词、并排过多
let notice_count = 0;
const owner_map = new Map();
for (const { diagram, id, stat } of part_list) {
  const label = diagram.title || id;
  const atom_name_list = diagram.layers.flatMap((layer) => (layer.zones || []).flatMap((zone) => zone.atoms));
  const every_name_list = [
    ...atom_name_list,
    ...diagram.layers.flatMap((layer) => (layer.support ? [layer.support] : [layer.name, ...(layer.zones || []).map((zone) => zone.name).filter(Boolean), ...(layer.sources || [])])),
  ];
  const problem_list = [];
  if (!within(stat.layers, LIMITS.layers)) problem_list.push(`层数 ${stat.layers}，约定 ${LIMITS.layers.join('～')}`);
  const zone_total = stat.zones + stat.plain_groups;
  if (!within(zone_total, LIMITS.zones)) problem_list.push(`分区数 ${zone_total}（套框的 ${stat.zones} 个），约定 ${LIMITS.zones.join('～')}`);
  if (!within(stat.atoms, LIMITS.atoms)) problem_list.push(`原子框数 ${stat.atoms}，约定 ${LIMITS.atoms.join('～')}`);
  if (stat.atom_width < ATOM_MIN) problem_list.push(`有一层并排的列太多，框宽只剩 ${stat.atom_width} 像素，改成两行或减少并排的分区`);
  for (const zone of diagram.layers.flatMap((layer) => layer.zones || [])) {
    if (zone.name && zone.atoms.length < 2) problem_list.push(`分区“${zone.name}”只有一个框，并进同一维度的分区，或者不套分区框`);
    if (zone.atoms.length % zone.cols !== 0) problem_list.push(`分区“${zone.name || zone.atoms[0]}”的网格没有排满（${zone.atoms.length} 个框排 ${zone.cols} 列）`);
  }
  const duplicate_list = [...new Set(atom_name_list.filter((name, index) => atom_name_list.indexOf(name) !== index))];
  if (duplicate_list.length) problem_list.push(`图内重名：${duplicate_list.join('、')}`);
  const odd_list = atom_name_list.filter((name) => !within([...name.replace(/\s/g, '')].length, LIMITS.name_length));
  if (odd_list.length) problem_list.push(`框名字数不在 ${LIMITS.name_length.join('～')} 之间：${odd_list.join('、')}`);
  const paren_list = every_name_list.filter((name) => /[（）()]/.test(name));
  if (paren_list.length) problem_list.push(`带括注：${paren_list.join('、')}`);
  const flagged_list = every_name_list.filter((name) => FLAG_WORD_LIST.some((word) => name.includes(word)));
  if (flagged_list.length) problem_list.push(`名称里有承诺做法的词（${FLAG_WORD_LIST.join('、')}）：${flagged_list.join('、')}`);
  for (const name of new Set(atom_name_list)) {
    if (!owner_map.has(name)) owner_map.set(name, []);
    owner_map.get(name).push(label);
  }
  console.log(`${label}：${stat.layers} 层 / ${zone_total} 分区（套框 ${stat.zones}） / ${stat.atoms} 框 / 层间说明 ${stat.supports} 条 / 框宽 ${stat.atom_width}`);
  for (const problem of problem_list) console.log(`  需留意：${problem}`);
  notice_count += problem_list.length;
}
for (const [name, owner_list] of owner_map) {
  if (owner_list.length > 1) {
    console.log(`需留意：“${name}”同时出现在 ${owner_list.join('、')}，按分界归到一张图`);
    notice_count += 1;
  }
}
console.log(`已生成 ${path.resolve(out_path)}`);
console.log(notice_count ? `自检：${notice_count} 处需留意` : '自检：数量与命名没有问题');
