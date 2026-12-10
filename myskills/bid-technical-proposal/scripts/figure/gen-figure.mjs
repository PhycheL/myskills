#!/usr/bin/env node
/**
 * 图生成：把图的定义（JSON）生成只用 HTML 与 CSS 画出的黑白 UML 图，每个定义一个同名 .html。
 *
 * 用法：node <技能目录>/scripts/gen-figure.mjs <定义.json 或 定义目录> <输出目录>
 *
 * 在任何目录下运行都行，相对路径按当前目录解析。给目录时取其中全部 .json（不进子目录）；输出目录不存在时自动建。
 * 定义里的 type 区分图的种类：sequence（时序图）、activity（活动图）、state（状态图）、
 * class（概念数据关系图）、component（组件图）。各种图的写法见 <技能目录>/references/figure-definition.md。
 * 定义有错时逐条报出、不生成该图，退出码为 1；“需留意”只提示，照常生成；参数不对时退出码为 2。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createIssueList, isPlainObject } from './lib/definition-check.mjs';
import { pageHtml } from './lib/html-kit.mjs';
import { checkSequence, renderSequence } from './lib/sequence-figure.mjs';
import { GRID_TYPE_LIST, checkGridFigure, renderGridFigure } from './lib/grid-figures.mjs';

const TYPE_LIST = ['sequence', ...GRID_TYPE_LIST];

/**
 * 列出要生成的定义文件：给的是文件就只有它，给的是目录就取其中全部 .json（不进子目录）。
 * @param {string} input_path 定义文件或目录
 * @returns {string[]} 定义文件的绝对路径
 */
function listDefinitionFiles(input_path) {
  const resolved = path.resolve(input_path);
  if (!fs.existsSync(resolved)) throw new Error(`找不到 ${input_path}`);
  if (fs.statSync(resolved).isFile()) return [resolved];
  return fs
    .readdirSync(resolved)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => path.join(resolved, name));
}

/**
 * 生成一个定义：读入、检查、排版、写出 HTML。
 * @param {string} file_path 定义文件
 * @param {string} out_dir 输出目录
 * @returns {{ ok: boolean, line_list: string[] }} 是否生成成功与要打印的各行
 */
function generateOne(file_path, out_dir) {
  const name = path.basename(file_path, '.json');
  const issue = createIssueList();
  let definition;
  try {
    definition = JSON.parse(fs.readFileSync(file_path, 'utf8'));
  } catch (error) {
    return { ok: false, line_list: [`${name}：JSON 写法有误：${error.message}`] };
  }
  if (!isPlainObject(definition)) return { ok: false, line_list: [`${name}：定义应为一个对象`] };
  if (!TYPE_LIST.includes(definition.type)) {
    return { ok: false, line_list: [`${name}：type 取值 ${JSON.stringify(definition.type)} 不对（可选：${TYPE_LIST.join('、')}）`] };
  }
  if (definition.title !== undefined && typeof definition.title !== 'string') issue.error('title', '应为字符串');
  if (definition.type === 'sequence') checkSequence(definition, issue);
  else checkGridFigure(definition, issue);
  if (issue.error_list.length) {
    return { ok: false, line_list: [`${name}：定义有 ${issue.error_list.length} 处错误，未生成`, ...issue.error_list.map((item) => `  错误：${item}`)] };
  }
  let figure;
  try {
    figure = definition.type === 'sequence' ? renderSequence(definition, issue) : renderGridFigure(definition, issue);
  } catch (error) {
    return { ok: false, line_list: [`${name}：排版失败，未生成：${error.message}`] };
  }
  const out_path = path.join(out_dir, `${name}.html`);
  fs.writeFileSync(out_path, pageHtml(definition.title || name, definition.type, figure.width, figure.height, figure.body));
  // 输出在当前目录之下时打印相对路径，否则打印绝对路径
  const shown_path = path.relative(process.cwd(), out_path).startsWith('..') ? out_path : path.relative(process.cwd(), out_path);
  return {
    ok: true,
    line_list: [`${name}：${definition.type}，${Math.round(figure.width)}×${Math.round(figure.height)} → ${shown_path}`, ...issue.warn_list.map((item) => `  需留意：${item}`)],
  };
}

const [input_path, out_dir] = process.argv.slice(2);
if (!input_path || !out_dir) {
  console.error('用法：node <技能目录>/scripts/gen-figure.mjs <定义.json 或 定义目录> <输出目录>');
  process.exit(2);
}
let file_list;
try {
  file_list = listDefinitionFiles(input_path);
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
if (!file_list.length) {
  console.error(`${input_path} 里没有 .json 定义`);
  process.exit(2);
}
fs.mkdirSync(path.resolve(out_dir), { recursive: true });
let failure_count = 0;
for (const file_path of file_list) {
  const result = generateOne(file_path, path.resolve(out_dir));
  if (!result.ok) failure_count += 1;
  console.log(result.line_list.join('\n'));
}
console.log(failure_count ? `${failure_count} 个定义有错，未生成` : `已生成 ${file_list.length} 张图`);
process.exit(failure_count ? 1 : 0);
