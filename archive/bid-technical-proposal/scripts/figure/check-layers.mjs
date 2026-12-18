#!/usr/bin/env node
/**
 * 层次框图出图检查：用本机 Chrome 打开生成的 HTML，逐张检查文字溢出、换行、贴边、越出层框、层间间隙与侧栏的对齐，
 * 每张图截一张 PNG，再把这些图拼成几张对照图（sheet-N.png），供目视检查。
 *
 * 用法：node check-layers.mjs <框图.html> <输出目录> [--scale <像素倍数，缺省 2>]
 *
 * Playwright 的查找：环境变量 LAYER_PLAYWRIGHT_DIR 指向装有 playwright 或 playwright-core 的目录；
 * 没设时依次找当前目录及其下一级子目录。都找不到时，在系统临时目录执行
 *   npm install playwright-core --cache <临时目录>/npm-cache
 * （不下载浏览器；--cache 用来绕开用户级 npm 缓存的权限问题），再把 LAYER_PLAYWRIGHT_DIR 指过去。
 * 浏览器用本机安装的 Chrome，可用环境变量 LAYER_BROWSER_CHANNEL 换成别的通道。
 *
 * 有问题时逐条打印并以退出码 1 结束；截图与对照图照常生成。
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { scale: { type: 'string', default: '2' } } });
const [html_path, out_dir] = positionals;
if (!html_path || !out_dir) {
  console.error('用法：node check-layers.mjs <框图.html> <输出目录> [--scale <像素倍数>]');
  process.exit(2);
}
const SHEET_COLUMNS = 2;
const SHEET_TILES = 6;
const SHEET_WIDTH = 2400;

/**
 * 找到 Playwright 的 chromium。
 * @returns {any} chromium 对象
 */
function loadChromium() {
  const dir_list = [];
  if (process.env.LAYER_PLAYWRIGHT_DIR) dir_list.push(process.env.LAYER_PLAYWRIGHT_DIR);
  dir_list.push(process.cwd());
  for (const entry of fs.readdirSync(process.cwd(), { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') dir_list.push(path.join(process.cwd(), entry.name));
  }
  for (const dir of dir_list) {
    const require_from_dir = createRequire(path.join(path.resolve(dir), 'package.json'));
    for (const name of ['playwright', 'playwright-core']) {
      try {
        return require_from_dir(name).chromium;
      } catch {
        // 换下一个包名或目录
      }
    }
  }
  throw new Error('找不到 playwright 或 playwright-core。在系统临时目录执行 npm install playwright-core --cache <临时目录>/npm-cache，再设置 LAYER_PLAYWRIGHT_DIR 指向该目录。');
}

fs.mkdirSync(out_dir, { recursive: true });
const browser = await loadChromium().launch({ channel: process.env.LAYER_BROWSER_CHANNEL || 'chrome' });
let problem_count = 0;
const shot_list = [];
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: Number(values.scale) });
  const page = await context.newPage();
  await page.goto(pathToFileURL(path.resolve(html_path)).href);
  await page.waitForTimeout(300);
  const id_list = await page.evaluate(() => [...document.querySelectorAll('.diagram')].map((element) => element.id));
  for (const id of id_list) {
    const report = await page.evaluate((diagram_id) => {
      const root = document.getElementById(diagram_id);
      const problem_list = [];
      const root_box = root.getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(root).paddingLeft);
      for (const element of root.querySelectorAll('.atom, .cylinder, .zone-name, .layer-name, .support')) {
        const text = element.textContent.trim();
        if (element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1) problem_list.push(`溢出：${text}`);
        if (element.classList.contains('atom') || element.classList.contains('cylinder')) {
          const range = document.createRange();
          range.selectNodeContents(element);
          const rect_list = [...range.getClientRects()];
          const box = element.getBoundingClientRect();
          const text_width = Math.max(...rect_list.map((rect) => rect.right)) - Math.min(...rect_list.map((rect) => rect.left));
          if (text_width > box.width - 10) problem_list.push(`文字贴边：${text}（文字 ${Math.round(text_width)}，框 ${Math.round(box.width)}）`);
          if (new Set(rect_list.map((rect) => Math.round(rect.top))).size > 1) problem_list.push(`换行：${text}`);
        }
      }
      // 检查一摞层：左右对齐到所在的框，内容不越出层框，层名放得下，层与层之间有间隙
      const checkStack = (layer_list, frame_box, where) => {
        layer_list.forEach((layer, index) => {
          const layer_box = layer.getBoundingClientRect();
          if (Math.abs(layer_box.left - frame_box.left) > 1 || Math.abs(layer_box.right - frame_box.right) > 1) problem_list.push(`${where}层外框左右没有对齐`);
          for (const child of layer.querySelectorAll('.zone, .atom, .cylinder')) {
            const box = child.getBoundingClientRect();
            if (box.right > layer_box.right - 1 || box.left < layer_box.left + 1 || box.bottom > layer_box.bottom - 1 || box.top < layer_box.top) {
              problem_list.push(`越出层框：${child.textContent.trim().slice(0, 12)}`);
            }
          }
          const name = layer.querySelector('.layer-name');
          const range = document.createRange();
          range.selectNodeContents(name);
          if (range.getBoundingClientRect().height > name.getBoundingClientRect().height - 4) problem_list.push(`层名放不下：${name.textContent}`);
          const next = layer_list[index + 1];
          if (next && next.getBoundingClientRect().top - layer_box.bottom < 2) problem_list.push(`两层连在一起，没有间隙：${name.textContent}`);
        });
      };
      const childLayers = (element) => [...element.children].filter((child) => child.classList.contains('layer'));
      // 有侧栏时各层排在 .layers 里，左右以它为准
      const main = root.querySelector('.layers');
      const main_layer_list = childLayers(main || root);
      checkStack(main_layer_list, main ? main.getBoundingClientRect() : { left: root_box.left + pad, right: root_box.right - pad }, '');
      const side = root.querySelector('.side');
      if (side) {
        const side_box = side.getBoundingClientRect();
        const side_layer_list = childLayers(side);
        checkStack(side_layer_list, side_box, '侧栏的');
        const top = main_layer_list[0].getBoundingClientRect().top;
        const bottom = main_layer_list[main_layer_list.length - 1].getBoundingClientRect().bottom;
        if (Math.abs(side_box.top - top) > 1 || Math.abs(side_box.bottom - bottom) > 1) problem_list.push('侧栏没有与最上层、最底层齐平');
        if (side_layer_list.length && (Math.abs(side_layer_list[0].getBoundingClientRect().top - top) > 1 || Math.abs(side_layer_list[side_layer_list.length - 1].getBoundingClientRect().bottom - bottom) > 1)) {
          problem_list.push('侧栏里的层没有铺满侧栏');
        }
        if (Math.min(Math.abs(side_box.left - (root_box.left + pad)), Math.abs(side_box.right - (root_box.right - pad))) > 1) problem_list.push('侧栏没有贴齐图的左边或右边');
      }
      return { problem_list: [...new Set(problem_list)], height: Math.round(root_box.height) };
    }, id);
    const shot_path = path.resolve(out_dir, `${id}.png`);
    await page.locator(`#${id}`).screenshot({ path: shot_path });
    shot_list.push({ id, shot_path });
    console.log(`${id}：高 ${report.height}${report.problem_list.length ? '' : '，没有问题'}`);
    for (const problem of report.problem_list) console.log(`  问题：${problem}`);
    problem_count += report.problem_list.length;
  }

  // 拼对照图：每张最多 SHEET_TILES 幅，供一次查看多张
  const sheet_context = await browser.newContext({ viewport: { width: SHEET_WIDTH, height: 1200 }, deviceScaleFactor: 1 });
  const sheet_page = await sheet_context.newPage();
  for (let start = 0; start < shot_list.length; start += SHEET_TILES) {
    const tile_list = shot_list.slice(start, start + SHEET_TILES);
    // 图片内嵌成 data URI：空白页不能直接读本机文件
    const body = tile_list
      .map(({ id, shot_path }) => `<figure><figcaption>${id}</figcaption><img src="data:image/png;base64,${fs.readFileSync(shot_path).toString('base64')}"></figure>`)
      .join('');
    await sheet_page.setContent(`<!doctype html><meta charset="utf-8"><style>
      body { margin: 0; background: #fff; font-family: sans-serif; }
      main { display: grid; grid-template-columns: repeat(${SHEET_COLUMNS}, 1fr); gap: 0; }
      figure { margin: 0; } figcaption { background: #e6e6e6; color: #c00; font-size: 20px; padding: 4px 8px; }
      img { display: block; width: 100%; }
    </style><main>${body}</main>`);
    await sheet_page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0));
    const sheet_path = path.resolve(out_dir, `sheet-${start / SHEET_TILES + 1}.png`);
    await sheet_page.locator('main').screenshot({ path: sheet_path });
    console.log(`对照图 ${sheet_path}`);
  }
} finally {
  await browser.close();
}
console.log(problem_count ? `出图检查：${problem_count} 处问题` : '出图检查：没有问题');
process.exit(problem_count ? 1 : 0);
