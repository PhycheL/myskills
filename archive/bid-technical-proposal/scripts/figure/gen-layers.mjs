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
 * - 侧栏：图里写 side，排在各层一侧、从最上层贯通到最底层。写成 "名称" 是右侧一个纵向的框；
 *   写成 { name 或 layers, position?: "left" } 可以改到左侧，或在侧栏里再分层、分区、原子框（层只写 name 与 zones）。
 * - 外层可选：limits（数量与框名字数范围）、width（图宽，缺省 1080）、atom_max（框宽上限，缺省 168）。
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

// 图宽与框宽上限可在定义的外层用 width、atom_max 改，供框名长的图（如总体图）用
const DIAGRAM_WIDTH = data.width || 1080;
const PAD = 12;
const LABEL = 58;
const BODY_PAD = 14;
const ZONE_GAP = 14;
const ZONE_CHROME = 30;
const ATOM_GAP = 12;
const ATOM_MAX = data.atom_max || 168;
const ATOM_MIN = 136;
const LAYER_GAP = 6;
const SIDE_BOX = 58;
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
 * 读出一张图的侧栏：只有一项功能时是 { position, name }，再分层时是 { position, layers }；没有侧栏返回 null。
 * @param {object} diagram 一张图的定义
 * @returns {{ position: string, name?: string, layers?: object[] } | null} 侧栏
 */
function readSide(diagram) {
  if (!diagram.side) return null;
  if (typeof diagram.side === 'string') return { position: 'right', name: diagram.side };
  return { position: diagram.side.position === 'left' ? 'left' : 'right', name: diagram.side.name, layers: diagram.side.layers };
}

/**
 * 侧栏的一个分区连同外框有多宽，写成“固定像素 + 列数 × 框宽”。
 * @param {object} zone 分区定义
 * @returns {{ fixed: number, cols: number }} 固定像素与列数
 */
function sideZoneShape(zone) {
  return { fixed: 2 + LABEL + BODY_PAD * 2 + (zone.name ? ZONE_CHROME : 0) + (zone.cols - 1) * ATOM_GAP, cols: zone.cols };
}

/**
 * 侧栏从各层那里占掉的宽度（含与各层之间的间隙）。侧栏的宽度取它最宽的分区，各分区列数不同时每个分区各算一种可能。
 * @param {object | null} side 侧栏
 * @returns {{ fixed: number, cols: number }[]} 各种可能的固定像素与列数
 */
function sideShapes(side) {
  if (!side) return [{ fixed: 0, cols: 0 }];
  if (!side.layers) return [{ fixed: SIDE_BOX + LAYER_GAP, cols: 0 }];
  return side.layers.flatMap((layer) => layer.zones.map(sideZoneShape)).map((shape) => ({ fixed: shape.fixed + LAYER_GAP, cols: shape.cols }));
}

/**
 * 一层里每个原子框最多能有多宽。
 * @param {object} layer 层定义
 * @param {{ fixed: number, cols: number }} shape 侧栏占掉的宽度，见 sideShapes
 * @returns {number} 像素
 */
function atomWidthLimit(layer, shape) {
  const base = DIAGRAM_WIDTH - PAD * 2 - 2 - LABEL - BODY_PAD * 2 - shape.fixed;
  const zone_list = layer.zones || [];
  const source_count = (layer.sources || []).length;
  const stacked = sourcesOnOwnRow(layer);
  const inline_source = stacked ? 0 : source_count;
  const block_count = zone_list.length + (inline_source ? 1 : 0);
  const col_count = zone_list.reduce((sum, zone) => sum + zone.cols, 0) + inline_source;
  const chrome = zone_list.filter((zone) => zone.name).length * ZONE_CHROME;
  const gap_count = zone_list.reduce((sum, zone) => sum + zone.cols - 1, 0) + Math.max(0, inline_source - 1);
  let limit = col_count ? Math.floor((base - Math.max(0, block_count - 1) * ZONE_GAP - chrome - gap_count * ATOM_GAP) / (col_count + shape.cols)) : ATOM_MAX;
  if (stacked) limit = Math.min(limit, Math.floor((base - (source_count - 1) * ATOM_GAP) / (source_count + shape.cols)));
  return limit;
}

/**
 * 生成一层的 HTML 行，并把分区数、框数计入统计。
 * @param {object} item 层定义
 * @param {object} stat 统计，就地累加
 * @param {boolean} in_side 这一层是不是在侧栏里：侧栏里分区上下排，不画数据源
 * @returns {string[]} HTML 行
 */
function renderLayer(item, stat, in_side) {
  const stacked = !in_side && sourcesOnOwnRow(item);
  const line_list = ['    <div class="layer">', `      <div class="layer-name">${escapeHtml(item.name)}</div>`, `      <div class="layer-body${stacked ? ' stack' : ''}">`];
  if (stacked) line_list.push('        <div class="row">');
  for (const zone of item.zones || []) {
    stat.atoms += zone.atoms.length;
    const flex = in_side ? 'none' : zone.cols;
    const grid = [
      `          <div class="grid" style="grid-template-columns: repeat(${zone.cols}, var(--atom-w))">`,
      ...zone.atoms.map((atom) => `            <div class="atom">${escapeHtml(atom)}</div>`),
      '          </div>',
    ];
    if (zone.name) {
      stat.zones += 1;
      line_list.push(`        <div class="zone" style="flex: ${flex}">`, `          <div class="zone-name">${escapeHtml(zone.name)}</div>`, ...grid, '        </div>');
    } else {
      if (zone.atoms.length >= 2) stat.plain_groups += 1;
      line_list.push(`        <div class="plain" style="flex: ${flex}">`, ...grid, '        </div>');
    }
  }
  if (stacked) line_list.push('        </div>');
  if (!in_side && item.sources && item.sources.length) {
    line_list.push(`        <div class="source" style="flex: ${stacked ? 'none' : item.sources.length}">`, ...item.sources.map((name) => `          <div class="cylinder">${escapeHtml(name)}</div>`), '        </div>');
  }
  line_list.push('      </div>', '    </div>');
  return line_list;
}

/**
 * 生成侧栏的 HTML 行，并把它的分区数、框数计入统计。
 * @param {{ name?: string, layers?: object[] }} side 侧栏
 * @param {object} stat 统计，就地累加
 * @returns {string[]} HTML 行
 */
function renderSide(side, stat) {
  if (!side.layers) {
    stat.atoms += 1;
    return [`    <div class="side side-box">${escapeHtml(side.name)}</div>`];
  }
  const width = Math.max(...side.layers.flatMap((layer) => layer.zones.map(sideZoneShape)).map((shape) => shape.fixed + shape.cols * stat.atom_width));
  return [`    <div class="side side-stack" style="flex: 0 0 ${width}px">`, ...side.layers.flatMap((layer) => renderLayer(layer, stat, true)), '    </div>'];
}

/**
 * 生成一张框图的 HTML 片段与统计。
 * @param {object} diagram 一张图的定义
 * @param {number} index 第几张（从 0 起）
 * @returns {{ id: string, html: string, stat: object, side: object | null }} 片段、统计与侧栏
 */
function renderDiagram(diagram, index) {
  const id = diagram.id || `diagram-${index + 1}`;
  const side = readSide(diagram);
  const layer_list = diagram.layers.filter((item) => !item.support);
  const atom_width = Math.min(ATOM_MAX, ...layer_list.flatMap((layer) => sideShapes(side).map((shape) => atomWidthLimit(layer, shape))));
  // zones 是套框的分区；plain_groups 是不套分区框、直接放在层里的一组框（两个以上才算，孤框不算）；侧栏里的分区与框一并计入
  const stat = { layers: layer_list.length, zones: 0, plain_groups: 0, atoms: 0, supports: 0, atom_width, side_atoms: 0 };
  const main_list = [];
  for (const item of diagram.layers) {
    if (item.support) {
      stat.supports += 1;
      main_list.push(`    <div class="support">⇧<span>${escapeHtml(item.support)}</span>⇧</div>`);
      continue;
    }
    main_list.push(...renderLayer(item, stat, false));
  }
  const line_list = [`  <div class="diagram" id="${escapeHtml(id)}" style="--atom-w: ${atom_width}px">`];
  if (side) {
    const main_atoms = stat.atoms;
    const part_list = [['    <div class="layers">', ...main_list, '    </div>'], renderSide(side, stat)];
    stat.side_atoms = stat.atoms - main_atoms;
    if (side.position === 'left') part_list.reverse();
    line_list.push('    <div class="with-side">', ...part_list.flat(), '    </div>');
  } else {
    line_list.push(...main_list);
  }
  line_list.push('  </div>');
  return { id, html: line_list.join('\n'), stat, side };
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
    white-space: nowrap; font-size: 15px; font-weight: 700; }
  .support { height: 40px; display: flex; align-items: center; justify-content: center; font-size: 16px; letter-spacing: 1px; }
  .support span { margin: 0 12px; }
  .source { display: flex; gap: ${ATOM_GAP}px; align-items: center; justify-content: center; min-width: 0; }
  .cylinder { position: relative; width: var(--atom-w); height: 46px; margin-top: 12px; border: 1px solid #000; border-top: none;
    border-radius: 0 0 50% 50% / 0 0 10px 10px; display: flex; align-items: center; justify-content: center;
    white-space: nowrap; font-size: 15px; font-weight: 700; padding-top: 8px; }
  .cylinder::before { content: ""; position: absolute; left: -1px; right: -1px; top: -10px; height: 20px;
    border: 1px solid #000; border-radius: 50%; background: #fff; }
`;
const SIDE_CSS = `  /* 侧栏：排在各层一侧、从最上层贯通到最底层。侧栏比各层高时各层等量拉高，各层比侧栏高时侧栏里的层等量拉高 */
  .with-side { display: flex; gap: ${LAYER_GAP}px; align-items: stretch; }
  .layers { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .layers > .layer, .side-stack > .layer { flex: 1 1 auto; }
  .layers .layer-body.stack { justify-content: center; }
  .side-box { flex: 0 0 ${SIDE_BOX}px; border: 1px solid #000; display: flex; align-items: center; justify-content: center;
    writing-mode: vertical-rl; text-orientation: upright; white-space: nowrap; font-size: 15px; font-weight: 700; letter-spacing: 1px; padding: 8px 0; }
  .side-stack { display: flex; flex-direction: column; }
  .side-stack .layer-body { flex-direction: column; justify-content: center; }
`;

const page_title = data.title || '层次框图';
const part_list = data.diagrams.map((diagram, index) => ({ diagram, ...renderDiagram(diagram, index) }));
const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtml(page_title)}</title>
<style>${CSS}${data.diagrams.some((diagram) => diagram.side) ? SIDE_CSS : ''}</style>
</head>
<body>
<h1>${escapeHtml(page_title)}</h1>
<nav>
${part_list.map(({ diagram, id }) => `  <a href="#${escapeHtml(id)}">${escapeHtml(diagram.title || id)}</a>`).join('\n')}
</nav>

${part_list.map(({ diagram, id, html: fragment, stat, side }) => `<section>
  <h2>${escapeHtml(diagram.title || id)}</h2>
  <p class="note">${stat.layers} 层、${stat.zones + stat.plain_groups} 个分区${stat.plain_groups ? `（其中 ${stat.plain_groups} 个不套分区框）` : ''}、${stat.atoms} 个原子框${side ? `（含侧栏的 ${stat.side_atoms} 个）` : ''}</p>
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

// 自检：数量范围、命名长度、重名、括注、承诺做法的词、并排过多；侧栏里的名称一并检查
let notice_count = 0;
const owner_map = new Map();
for (const { diagram, id, stat, side } of part_list) {
  const label = diagram.title || id;
  const side_layer_list = (side && side.layers) || [];
  const every_layer_list = [...diagram.layers, ...side_layer_list];
  const atom_name_list = [...every_layer_list.flatMap((layer) => (layer.zones || []).flatMap((zone) => zone.atoms)), ...(side && !side.layers ? [side.name] : [])];
  const every_name_list = [
    ...atom_name_list,
    ...every_layer_list.flatMap((layer) => (layer.support ? [layer.support] : [layer.name, ...(layer.zones || []).map((zone) => zone.name).filter(Boolean), ...(layer.sources || [])])),
  ];
  const problem_list = [];
  if (!within(stat.layers, LIMITS.layers)) problem_list.push(`层数 ${stat.layers}，约定 ${LIMITS.layers.join('～')}`);
  const zone_total = stat.zones + stat.plain_groups;
  if (!within(zone_total, LIMITS.zones)) problem_list.push(`分区数 ${zone_total}（套框的 ${stat.zones} 个），约定 ${LIMITS.zones.join('～')}`);
  if (!within(stat.atoms, LIMITS.atoms)) problem_list.push(`原子框数 ${stat.atoms}，约定 ${LIMITS.atoms.join('～')}`);
  if (stat.atom_width < ATOM_MIN) problem_list.push(`有一层并排的列太多，框宽只剩 ${stat.atom_width} 像素，改成两行或减少并排的分区`);
  if (side_layer_list.some((layer) => layer.sources || layer.support)) problem_list.push('侧栏里的层只写 name 与 zones：数据源放到最底层，层间说明不画');
  for (const zone of every_layer_list.flatMap((layer) => layer.zones || [])) {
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
  console.log(`${label}：${stat.layers} 层 / ${zone_total} 分区（套框 ${stat.zones}） / ${stat.atoms} 框 / 层间说明 ${stat.supports} 条 / 框宽 ${stat.atom_width}${side ? ` / 侧栏（${side.position === 'left' ? '左' : '右'}）${side.layers ? `${side.layers.length} 层 ` : ''}${stat.side_atoms} 框` : ''}`);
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
