#!/usr/bin/env node
/**
 * 打印 PDF：用本机 Chrome 把 md-to-html.py 排好的页面打印成 A4 的 PDF，并报出页数，用来实测篇幅。
 *
 * 用法：node <技能目录>/scripts/html-to-pdf.mjs <输入.html> <输出.pdf>
 *
 * 在任何目录下运行都行，相对路径按当前目录解析。纸张与页边距取页面里的 @page（md-to-html.py 写的是 A4）。
 * 输出的 PDF 放在系统临时目录，不要放进文档目录。
 * Playwright 与浏览器的查找同 render-figures.mjs（lib/launch-browser.mjs）：环境变量 FIGURE_PLAYWRIGHT_DIR、
 * 当前目录及其下一级子目录；浏览器用本机 Chrome，环境变量 FIGURE_BROWSER_CHANNEL 可换通道。
 * 参数不对、找不到输入文件、Playwright 或浏览器时以退出码 2 结束。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchBrowser } from './lib/launch-browser.mjs';

const arg_list = process.argv.slice(2);
if (arg_list.length !== 2) {
  console.error('用法：node <技能目录>/scripts/html-to-pdf.mjs <输入.html> <输出.pdf>');
  process.exit(2);
}
const [input_path, output_path] = arg_list.map((item) => path.resolve(item));
if (!fs.existsSync(input_path)) {
  console.error(`找不到 ${arg_list[0]}`);
  process.exit(2);
}
let browser;
try {
  browser = await launchBrowser();
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
try {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(input_path).href);
  await page.waitForLoadState('networkidle');
  await page.pdf({ path: output_path, format: 'A4', preferCSSPageSize: true });
} finally {
  await browser.close();
}
const page_count = (fs.readFileSync(output_path, 'latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
console.log(`页数：${page_count}`);
