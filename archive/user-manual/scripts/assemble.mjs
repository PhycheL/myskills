#!/usr/bin/env node
/**
 * 合并用户手册分稿：按给定顺序拼接分稿，统一图号，校正标题层级，检查图片、图题、章节引用与格式，写出成稿。
 *
 * 用法：node assemble.mjs --out <成稿.md> [--dry] [--forbid 词1,词2] <分稿1.md> <分稿2.md> ...
 * - 分稿按命令行顺序拼接；一节只在一份分稿里。
 * - 图片路径相对成稿所在目录，如 images/xxx.png；“未引用的图片”按成稿目录下的 images/ 统计。
 * - --dry 只检查不写文件；--forbid 覆盖缺省禁用词（缺省：暂不支持、尚未实现、后续版本、正在开发）。
 * - 有问题时退出码为 1。
 *
 * 分稿约定（与 references/brief-template.md 一致）：
 * - 图片行写 `![图 N 标题](images/xxx.png)`，其后的图题行写 `图 N 标题`，两处标题一致；本脚本按出现顺序编号。
 * - 编号标题以数字开头（如 `## 2 功能使用说明`、`#### 2.1.2 外部接口建模`）；
 *   不编号的小标题改成比它前面最近的编号标题低一级。
 * - 章节互引写“见 2.2.5 节”，本脚本检查被引用的编号存在。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' },
    dry: { type: 'boolean', default: false },
    forbid: { type: 'string', default: '暂不支持,尚未实现,后续版本,正在开发' },
  },
});
if (!values.out || positionals.length === 0) {
  console.error('用法：node assemble.mjs --out <成稿.md> [--dry] [--forbid 词1,词2] <分稿1.md> <分稿2.md> ...');
  process.exit(2);
}
const out_path = path.resolve(values.out);
const out_dir = path.dirname(out_path);

const body = positionals
  .map((file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim())
  .join('\n\n');

const lines = body.split('\n');
const problems = [];
const heading_numbers = new Set();
let fig = 0;
let pending = null;
let numbered_level = 1;
let in_code = false;
for (let i = 0; i < lines.length; i += 1) {
  if (/^```/.test(lines[i])) {
    in_code = !in_code;
    continue;
  }
  if (in_code) continue;
  const heading = lines[i].match(/^(#{2,6}) (.+)$/);
  if (heading) {
    const number = heading[2].match(/^(\d+(?:\.\d+)*) /);
    if (number) {
      numbered_level = heading[1].length;
      heading_numbers.add(number[1]);
    } else {
      lines[i] = `${'#'.repeat(Math.min(6, numbered_level + 1))} ${heading[2]}`;
    }
    continue;
  }
  const img = lines[i].match(/^!\[图 N (.+?)\]\(([^)]+)\)\s*$/);
  if (img) {
    if (pending) problems.push(`图题缺失：${pending.title}`);
    fig += 1;
    lines[i] = `![图 ${fig} ${img[1]}](${img[2]})`;
    pending = { n: fig, title: img[1] };
    if (!fs.existsSync(path.join(out_dir, img[2]))) problems.push(`图片不存在：${img[2]}`);
    continue;
  }
  const cap = lines[i].match(/^图 N (.+)$/);
  if (cap) {
    if (!pending) problems.push(`图题前没有图片：${cap[1]}`);
    else if (cap[1].trim() !== pending.title.trim()) problems.push(`图题与图片标题不一致：${pending.title} / ${cap[1]}`);
    lines[i] = `图 ${pending ? pending.n : '?'} ${cap[1]}`;
    pending = null;
  }
}
if (pending) problems.push(`图题缺失：${pending.title}`);
const out = `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;

// 正文检查（代码块除外）
const prose = out.replace(/^```[\s\S]*?^```/gm, '');
if (/图 N /.test(prose)) problems.push('仍有未编号的“图 N”');
if (/\*\*[^*\n]+\*\*/.test(prose)) problems.push('出现 Markdown 加粗（项目规范允许时可忽略）');
if (/(^|[\s(（])\/(Users|Volumes|home|private|tmp)\/|[A-Z]:\\/m.test(prose)) problems.push('出现本机绝对路径');
if (/<!--/.test(prose)) problems.push('残留 HTML 注释');
if (/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(prose)) problems.push('出现 emoji');
for (const word of values.forbid.split(',').map((w) => w.trim()).filter(Boolean)) {
  if (prose.includes(word)) problems.push(`出现禁用词“${word}”`);
}
for (const m of prose.matchAll(/见 ?(\d+(?:\.\d+)*) ?节/g)) {
  if (!heading_numbers.has(m[1])) problems.push(`引用的章节不存在：见 ${m[1]} 节`);
}

const referenced = new Set([...out.matchAll(/\]\(([^)]+)\)/g)].map((m) => path.normalize(m[1])));
const image_dir = path.join(out_dir, 'images');
const unused = fs.existsSync(image_dir)
  ? fs.readdirSync(image_dir).filter((f) => !referenced.has(path.normalize(`images/${f}`)))
  : [];

console.log(out.split('\n').filter((l) => /^#{1,6} /.test(l)).join('\n'));
console.log(`\n图片 ${fig} 张；未引用的图片 ${unused.length} 张${unused.length ? `：${unused.join('、')}` : ''}`);
if (problems.length) {
  console.log(`问题 ${problems.length} 项：\n- ${[...new Set(problems)].join('\n- ')}`);
  process.exitCode = 1;
} else {
  console.log('问题 0 项');
}
if (!values.dry) {
  fs.writeFileSync(out_path, out);
  console.log(`已写出 ${out_path}`);
}
