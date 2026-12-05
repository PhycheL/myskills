/**
 * 找到 Playwright 并启动本机浏览器：render-figures.mjs 与 html-to-pdf.mjs 共用这一份查找办法。
 *
 * Playwright（playwright 或 playwright-core 均可）依次在这些目录里找，每个目录按 Node 的规则找它及其上级目录的 node_modules：
 * 1. 环境变量 FIGURE_PLAYWRIGHT_DIR 指向的目录；
 * 2. 当前目录；
 * 3. 当前目录下一级的各子目录（不进以点开头的目录与 node_modules）。
 * 都找不到时报错，报错里给出在系统临时目录安装 playwright-core、再设置 FIGURE_PLAYWRIGHT_DIR 的命令。
 *
 * 浏览器用本机安装的 Chrome（通道 chrome），不另下载；环境变量 FIGURE_BROWSER_CHANNEL 可换成别的通道，如 msedge、chromium。
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR_ENV = 'FIGURE_PLAYWRIGHT_DIR';
const CHANNEL_ENV = 'FIGURE_BROWSER_CHANNEL';
const PACKAGE_LIST = ['playwright', 'playwright-core'];

/**
 * 从一个目录找 Playwright 的 chromium。
 * @param {string} dir 目录
 * @returns {any|null} chromium 对象；找不到时为 null
 */
function chromiumFrom(dir) {
  const require_from_dir = createRequire(path.join(path.resolve(dir), 'package.json'));
  for (const name of PACKAGE_LIST) {
    try {
      return require_from_dir(name).chromium;
    } catch {
      // 换下一个包名
    }
  }
  return null;
}

/**
 * 找不到 Playwright 时的说明：找过哪些地方，怎样在系统临时目录装一份。
 * @returns {string} 说明
 */
function notFoundMessage() {
  const env_dir = process.env[DIR_ENV];
  const install_dir = path.join(os.tmpdir(), 'figure-playwright');
  return [
    '找不到 playwright 或 playwright-core。找过：',
    `  - 环境变量 ${DIR_ENV}：${env_dir ? `${env_dir}（这里没有装）` : '没有设置'}`,
    `  - 当前目录 ${process.cwd()} 及其下一级子目录`,
    '在系统临时目录装一份 playwright-core（只装库、不下载浏览器，截图与打印用本机 Chrome）：',
    `  npm install playwright-core --prefix ${install_dir} --cache ${path.join(install_dir, 'npm-cache')}`,
    '装好后设置环境变量，再运行原来的命令：',
    `  export ${DIR_ENV}=${install_dir}`,
  ].join('\n');
}

/**
 * 找到 Playwright 的 chromium。
 * @returns {any} chromium 对象
 */
function loadChromium() {
  const dir_list = [];
  if (process.env[DIR_ENV]) dir_list.push(process.env[DIR_ENV]);
  dir_list.push(process.cwd());
  for (const entry of fs.readdirSync(process.cwd(), { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') dir_list.push(path.join(process.cwd(), entry.name));
  }
  for (const dir of dir_list) {
    const chromium = chromiumFrom(dir);
    if (chromium) return chromium;
  }
  throw new Error(notFoundMessage());
}

/**
 * 启动本机浏览器。找不到 Playwright 或浏览器起不来时，抛出带中文说明的错误。
 * @returns {Promise<any>} 浏览器对象
 */
export async function launchBrowser() {
  const chromium = loadChromium();
  const channel = process.env[CHANNEL_ENV] || 'chrome';
  try {
    return await chromium.launch({ channel });
  } catch (error) {
    throw new Error(`启动浏览器失败（通道 ${channel}）：确认本机装有 Google Chrome，或设置环境变量 ${CHANNEL_ENV} 换成别的通道（如 msedge、chromium）。\n原始报错：${String(error.message).split('\n')[0]}`);
  }
}
