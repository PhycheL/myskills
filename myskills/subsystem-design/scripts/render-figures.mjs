#!/usr/bin/env node
/**
 * 截图与自检：用本机 Chrome 打开目录里每个 .html，把图本体（.figure）截成同名 .png（2 倍像素密度），
 * 打印每张图的宽高，并在浏览器里逐项检查，有问题逐条报出：
 * - 文字越出所在的框、被图的边界截断、一行文字意外折行；
 * - 节点互相重叠、连线穿过节点、两条连线叠成一条；
 * - 标签压住节点、别的标签或连线；
 * - 图宽超过 1100 像素，或宽高比大于 2.2；
 * - 图中出现不在放行清单里的英文单词（«actor» 这类构造型不算）。
 *
 * 用法：node <技能目录>/scripts/render-figures.mjs <html 目录> [文件名关键字] [--allow 词,词] [--sheet <对照图目录>] [--per-sheet 4]
 * 处理目录里的全部 .html（不进子目录），给了关键字时只处理文件名含它的；PNG 与 HTML 同目录同名。
 * --allow 追加放行的英文词；--sheet 把本次截的图拼成对照图（每页 --per-sheet 张，4～6，缺省 4），写到给定目录。
 * 在任何目录下运行都行，相对路径按当前目录解析。
 *
 * Playwright 的查找（lib/launch-browser.mjs）：环境变量 FIGURE_PLAYWRIGHT_DIR 指向装有 playwright 或 playwright-core 的目录；
 * 没设时依次找当前目录及其下一级子目录；都找不到时报错，并给出在系统临时目录安装 playwright-core 的命令。
 * 浏览器用本机安装的 Chrome，可用环境变量 FIGURE_BROWSER_CHANNEL 换成别的通道。
 *
 * 有问题时以退出码 1 结束，截图与对照图照常生成；参数不对、找不到 Playwright 或浏览器时以退出码 2 结束。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { launchBrowser } from './lib/launch-browser.mjs';

const MAX_WIDTH = 1100;
const MAX_ASPECT = 2.2;
const SHEET_COLUMNS = 2;
const SHEET_WIDTH = 2400;

/** 放行的英文：通行缩写、格式与产品名、UML 片段关键字 */
const ALLOWED_WORD_LIST = [
  'TCP', 'UDP', 'DDS', 'CRC', 'IDL', 'XML', 'ID', 'CPU', 'Java', 'C', 'C++', 'PNG', 'SVG', 'PDF', 'JSON', 'Word', 'Excel',
  'ICD', 'GJB438', 'LSB', 'MSB', 'BCD', 'UML', 'IP', 'IPv4', 'IPv6', 'HTTP', 'HTTPS', 'QoS', 'CSV', 'alt', 'opt', 'loop',
];

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { allow: { type: 'string', default: '' }, sheet: { type: 'string' }, 'per-sheet': { type: 'string', default: '4' } },
});
const [html_dir, keyword = ''] = positionals;
const per_sheet = Number(values['per-sheet']);
if (!html_dir || positionals.length > 2 || !(per_sheet >= 4 && per_sheet <= 6)) {
  console.error('用法：node <技能目录>/scripts/render-figures.mjs <html 目录> [文件名关键字] [--allow 词,词] [--sheet <对照图目录>] [--per-sheet 4～6]');
  process.exit(2);
}
const allowed_word_list = [...ALLOWED_WORD_LIST, ...values.allow.split(',').map((word) => word.trim()).filter(Boolean)];

/**
 * 在页面里检查图本体（在浏览器中执行）。
 * @param {string[]} allowed_list 放行的英文词
 * @returns {{ width: number, height: number, problem_list: string[] }} 宽高与问题
 */
function inspectFigure(allowed_list) {
  const figure = document.querySelector('.figure');
  if (!figure) return { width: 0, height: 0, problem_list: ['页面里没有 .figure'] };
  const origin = figure.getBoundingClientRect();
  const problem_list = [];
  const rectOf = (element) => {
    const rect = element.getBoundingClientRect();
    return { x1: rect.left - origin.left, y1: rect.top - origin.top, x2: rect.right - origin.left, y2: rect.bottom - origin.top };
  };
  const shrink = (rect, by) => ({ x1: rect.x1 + by, y1: rect.y1 + by, x2: rect.x2 - by, y2: rect.y2 - by });
  const overlap = (a, b) => Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1) > 0.5 && Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1) > 0.5;
  const nameOf = (element) => {
    const text = element.textContent.trim().replace(/\s+/g, ' ');
    return text ? `“${text.slice(0, 16)}”` : element.dataset.id ? `“${element.dataset.id}”` : '（无文字）';
  };
  const text_list = [...figure.querySelectorAll('.node, .lbl, .ttl')].filter((element) => element.textContent.trim());

  // 文字越出框、意外折行：横向看字形的范围，纵向看行框（字形框比行高高，不能拿来比）
  for (const element of text_list) {
    const box = element.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    const rect_list = [...range.getClientRects()].filter((rect) => rect.width > 0);
    const line_rect_list = [...element.querySelectorAll('.tl')].map((line) => line.getBoundingClientRect());
    if (!rect_list.length || !line_rect_list.length) continue;
    const left = Math.min(...rect_list.map((rect) => rect.left));
    const right = Math.max(...rect_list.map((rect) => rect.right));
    const top = Math.min(...line_rect_list.map((rect) => rect.top));
    const bottom = Math.max(...line_rect_list.map((rect) => rect.bottom));
    if (left < box.left - 0.5 || right > box.right + 0.5 || top < box.top - 0.5 || bottom > box.bottom + 0.5) {
      problem_list.push(`文字越出框：${nameOf(element)}（文字 ${Math.round(right - left)}×${Math.round(bottom - top)}，框 ${Math.round(box.width)}×${Math.round(box.height)}）`);
    }
    for (const line of element.querySelectorAll('.tl')) {
      const line_range = document.createRange();
      line_range.selectNodeContents(line);
      if (new Set([...line_range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1) problem_list.push(`意外折行：${nameOf(line)}`);
    }
  }

  // 被图的边界截断
  const width = origin.width;
  const height = origin.height;
  for (const element of figure.querySelectorAll('.node, .lbl, .ttl, .ln, .ah, .sl')) {
    const rect = rectOf(element);
    if (rect.x1 < -0.5 || rect.y1 < -0.5 || rect.x2 > width + 0.5 || rect.y2 > height + 0.5) problem_list.push(`超出图的边界、被截断：${nameOf(element)}`);
  }

  // 节点重叠
  const node_list = [...figure.querySelectorAll('.node')].map((element) => ({ element, rect: rectOf(element) }));
  for (let i = 0; i < node_list.length; i += 1) {
    for (let j = i + 1; j < node_list.length; j += 1) {
      if (overlap(node_list[i].rect, node_list[j].rect)) problem_list.push(`节点重叠：${nameOf(node_list[i].element)} 与 ${nameOf(node_list[j].element)}`);
    }
  }

  // 连线穿过节点、两条线叠成一条（生命线与注释折角除外）
  const line_list = [...figure.querySelectorAll('.ln')]
    .filter((element) => !element.classList.contains('ll') && !element.classList.contains('fold'))
    .map((element) => ({ element, rect: rectOf(element), edge: element.dataset.edge || '' }));
  for (const line of line_list) {
    for (const node of node_list) {
      if (overlap(line.rect, shrink(node.rect, 1.5))) problem_list.push(`连线穿过节点：${nameOf(node.element)}`);
    }
  }
  for (let i = 0; i < line_list.length; i += 1) {
    for (let j = i + 1; j < line_list.length; j += 1) {
      const [a, b] = [line_list[i], line_list[j]];
      if (a.edge && a.edge === b.edge) continue;
      const a_horizontal = a.rect.x2 - a.rect.x1 > a.rect.y2 - a.rect.y1;
      const b_horizontal = b.rect.x2 - b.rect.x1 > b.rect.y2 - b.rect.y1;
      if (a_horizontal !== b_horizontal) continue;
      const same_line = a_horizontal ? Math.abs(a.rect.y1 - b.rect.y1) < 1.5 : Math.abs(a.rect.x1 - b.rect.x1) < 1.5;
      const shared = a_horizontal ? Math.min(a.rect.x2, b.rect.x2) - Math.max(a.rect.x1, b.rect.x1) : Math.min(a.rect.y2, b.rect.y2) - Math.max(a.rect.y1, b.rect.y1);
      if (same_line && shared > 2) problem_list.push(`两条线叠在一起（${Math.round(shared)} 像素）：在 ${a_horizontal ? `y=${Math.round(a.rect.y1)}` : `x=${Math.round(a.rect.x1)}`} 处`);
    }
  }

  // 标签压住节点、别的标签、连线或箭头
  const label_list = [...figure.querySelectorAll('.lbl, .ttl')].map((element) => ({ element, rect: rectOf(element) }));
  const mark_list = [...line_list, ...[...figure.querySelectorAll('.ah, .sl')].map((element) => ({ element, rect: rectOf(element) }))];
  for (let i = 0; i < label_list.length; i += 1) {
    const label = label_list[i];
    for (const node of node_list) if (overlap(label.rect, shrink(node.rect, 1))) problem_list.push(`标签压住节点：${nameOf(label.element)} 压住 ${nameOf(node.element)}`);
    for (let j = i + 1; j < label_list.length; j += 1) if (overlap(label.rect, label_list[j].rect)) problem_list.push(`标签互相压住：${nameOf(label.element)} 与 ${nameOf(label_list[j].element)}`);
    for (const mark of mark_list) if (overlap(shrink(label.rect, 0.5), mark.rect)) problem_list.push(`标签压线：${nameOf(label.element)}`);
  }

  // 尺寸
  if (width > 1100) problem_list.push(`图宽 ${Math.round(width)}，超过 1100`);
  if (width / height > 2.2) problem_list.push(`宽高比 ${(width / height).toFixed(2)}，大于 2.2`);

  // 英文词：去掉 «…» 构造型后找
  const plain = [...figure.querySelectorAll('.tl')].map((element) => element.textContent.replace(/«[^»]*»/g, ' ')).join('\n');
  const word_set = new Set();
  for (const match of plain.matchAll(/[A-Za-z][A-Za-z0-9_]*(?:\+\+|#)?/g)) if (!allowed_list.includes(match[0])) word_set.add(match[0]);
  if (word_set.size) problem_list.push(`不在放行清单里的英文：${[...word_set].join('、')}（确需保留时用 --allow 追加）`);
  return { width: Math.round(width), height: Math.round(height), problem_list: [...new Set(problem_list)] };
}

const dir = path.resolve(html_dir);
if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
  console.error(`找不到目录 ${html_dir}`);
  process.exit(2);
}
const html_list = fs
  .readdirSync(dir)
  .filter((name) => name.endsWith('.html') && name.includes(keyword))
  .sort();
if (!html_list.length) {
  console.error(`${html_dir} 里没有${keyword ? `含“${keyword}”的` : ''} .html`);
  process.exit(2);
}
let browser;
try {
  browser = await launchBrowser();
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
let problem_count = 0;
const shot_list = [];
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1200 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  for (const html_name of html_list) {
    await page.goto(pathToFileURL(path.join(dir, html_name)).href);
    await page.evaluate(() => document.fonts.ready);
    const report = await page.evaluate(inspectFigure, allowed_word_list);
    const png_path = path.join(dir, html_name.replace(/\.html$/, '.png'));
    if (report.width) {
      await page.locator('.figure').screenshot({ path: png_path });
      shot_list.push(png_path);
    }
    console.log(`${html_name}：${report.width}×${report.height}${report.problem_list.length ? '' : '，没有问题'}`);
    for (const problem of report.problem_list) console.log(`  问题：${problem}`);
    problem_count += report.problem_list.length;
  }

  // 对照图：每页若干张，两列排开，供整体过目
  if (values.sheet && shot_list.length) {
    const sheet_dir = path.resolve(values.sheet);
    fs.mkdirSync(sheet_dir, { recursive: true });
    const sheet_context = await browser.newContext({ viewport: { width: SHEET_WIDTH, height: 1200 }, deviceScaleFactor: 1 });
    const sheet_page = await sheet_context.newPage();
    for (let start = 0; start < shot_list.length; start += per_sheet) {
      const body = shot_list
        .slice(start, start + per_sheet)
        .map((shot_path) => `<figure><figcaption>${path.basename(shot_path)}</figcaption><img src="data:image/png;base64,${fs.readFileSync(shot_path).toString('base64')}"></figure>`)
        .join('');
      await sheet_page.setContent(`<!doctype html><meta charset="utf-8"><style>
        body { margin: 0; background: #fff; font-family: sans-serif; }
        main { display: grid; grid-template-columns: repeat(${SHEET_COLUMNS}, 1fr); gap: 24px; padding: 24px; align-items: start; }
        figure { margin: 0; border: 1px solid #999; } figcaption { background: #eee; font-size: 20px; padding: 4px 8px; }
        img { display: block; max-width: 100%; margin: 12px auto; }
      </style><main>${body}</main>`);
      await sheet_page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0));
      const sheet_path = path.join(sheet_dir, `sheet-${start / per_sheet + 1}.png`);
      await sheet_page.locator('main').screenshot({ path: sheet_path });
      console.log(`对照图 ${sheet_path}`);
    }
  }
} finally {
  await browser.close();
}
console.log(problem_count ? `自检：${problem_count} 处问题` : `自检：${html_list.length} 张图都没有问题`);
process.exit(problem_count ? 1 : 0);
