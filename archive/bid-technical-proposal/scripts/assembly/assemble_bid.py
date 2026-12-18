#!/usr/bin/env python3
"""将分章节编写的投标技术方案 Markdown 整合为统一全书成稿。

核心能力：
1. 按 manifest JSON 或命令行文件列表有序拼装各章节 / 各分系统成稿（分章文件保持为唯一修改源）。
2. 自动调整标题层级偏移（heading_shift）并可注入容器章标题（如 "# 4 分系统设计方案"）与总标题/目录占位。
3. 单篇作用域隔离重映射：在拼装前先将每篇分章内部的图号/表号（含正文引用与图片 alt）映射到互不重叠的
   临时号段，彻底解决多篇分系统各自使用 "图 2-1"、"表 2-1" 合并后重号冲突的难题，供后续 renumber_all.py
   一次性连续重编。
4. 自动重写图片相对路径；可选 --collect-assets 将各分章图目录中的 .png/.html/.json 统一汇集到单一目录
   （按分章前缀去重防碰撞），便于后续批量 HTML→Visio 与 MD→Docx。
5. 支持冻结跳过招标原文照录小节（如 "技术要求"），避免误改动甲方原文。

manifest.json 示例：
{
  "title": "XX项目技术方案",
  "include_toc": true,
  "chapter_heading_level": 2,
  "assets_dir": "images",
  "collect_assets": true,
  "sections": [
    {"file": "chapters/01-概述.md", "target_chapter": 1, "heading_shift": 1},
    {"file": "chapters/02-需求理解分析.md", "target_chapter": 2, "heading_shift": 1},
    {"file": "chapters/03-总体技术方案设计.md", "target_chapter": 3, "heading_shift": 1},
    {"heading": "## 4 分系统设计方案", "target_chapter": 4},
    {"file": "chapters/4.1-某分系统.md", "target_chapter": 4, "heading_shift": 1, "asset_prefix": "s4-1", "skip_sections": ["技术要求"]}
  ]
}

用法：
  python3 assemble_bid.py --manifest manifest.json -o 投标技术方案.md [--renumber chapter|flat]
  python3 assemble_bid.py ch1.md ch2.md ch3.md -o 投标技术方案.md [--title "项目技术方案"] [--heading-shift 0]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

HEADING_RE = re.compile(r'^(#{1,6})\s+(.+?)\s*$')
IMAGE_RE = re.compile(r'^!\[([^\]]*)\]\(([^)]+)\)\s*$')
CHAPTER_CAPTION_RE = re.compile(r'^(图|表)\s*(\d+)-(\d+)\s+(\S.*)$')
FLAT_CAPTION_RE = re.compile(r'^(图|表)\s*(\d+)\s+(\S.*)$')
CHAPTER_REF_RE = re.compile(r'(图|表) ?(\d+)-(\d+)')
FLAT_REF_RE = re.compile(r'(图|表) ?(\d+)(?!-\d|\d)')
FENCE_RE = re.compile(r'^\s*(```|~~~)')


def fail(message: str) -> None:
    print(f'错误：{message}', file=sys.stderr)
    sys.exit(2)


def is_caption_line(lines: list[str], idx: int, kind: str) -> bool:
    if kind == '图':
        return idx > 0 and IMAGE_RE.match(lines[idx - 1]) is not None
    for j in range(idx + 1, min(len(lines), idx + 5)):
        stripped = lines[j].strip()
        if stripped:
            return stripped.startswith('|')
    return False


def detect_first_chapter_num(lines: list[str]) -> int | None:
    for line in lines:
        m = HEADING_RE.match(line)
        if m:
            num_m = re.match(r'^(\d+)\b', m.group(2))
            if num_m:
                return int(num_m.group(1))
    return None


def compute_skip_lines(lines: list[str], skip_titles: list[str]) -> set[int]:
    """标记需要冻结保护的小节行号集合（如 '技术要求' 原文照录区）。"""
    if not skip_titles:
        return set()
    headings: list[tuple[int, int, str]] = []
    in_fence = False
    for idx, line in enumerate(lines):
        if FENCE_RE.match(line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        m = HEADING_RE.match(line)
        if m:
            headings.append((idx, len(m.group(1)), m.group(2)))
    skip: set[int] = set()
    for pos, (start, level, title) in enumerate(headings):
        plain_title = re.sub(r'^\d+(?:\.\d+)*\s+', '', title).strip()
        if any(plain_title == target or title.strip() == target for target in skip_titles):
            end = next((i for i, lvl, _ in headings[pos + 1:] if lvl <= level), len(lines))
            for line_no in range(start + 1, end):
                skip.add(line_no)
    return skip


def shift_headings(lines: list[str], shift: int) -> list[str]:
    if shift == 0:
        return lines
    out: list[str] = []
    in_fence = False
    for line in lines:
        if FENCE_RE.match(line):
            in_fence = not in_fence
            out.append(line)
            continue
        if in_fence:
            out.append(line)
            continue
        m = HEADING_RE.match(line)
        if m:
            new_level = max(1, min(6, len(m.group(1)) + shift))
            out.append(f'{"#" * new_level} {m.group(2)}')
        else:
            out.append(line)
    return out


def isolate_captions(
    lines: list[str],
    section_index: int,
    target_chapter: int,
    skip_lines: set[int],
) -> tuple[list[str], int, int]:
    """将单篇内的所有图号、表号映射到全局唯一的临时作用域编号，消除合稿重号冲突。"""
    base_offset = section_index * 1000
    mapping: dict[str, dict[str, str]] = {'图': {}, '表': {}}
    style_seen: dict[str, set[str]] = {'图': set(), '表': set()}
    counters = {'图': 0, '表': 0}

    for idx, line in enumerate(lines):
        if idx in skip_lines:
            continue
        cm = CHAPTER_CAPTION_RE.match(line)
        if cm and is_caption_line(lines, idx, cm.group(1)):
            kind = cm.group(1)
            old_key = f'{cm.group(2)}-{cm.group(3)}'
            style_seen[kind].add('chapter')
            if old_key not in mapping[kind]:
                counters[kind] += 1
                mapping[kind][old_key] = f'{target_chapter}-{base_offset + counters[kind]}'
            continue
        fm = FLAT_CAPTION_RE.match(line)
        if fm and is_caption_line(lines, idx, fm.group(1)):
            kind = fm.group(1)
            old_key = fm.group(2)
            style_seen[kind].add('flat')
            if old_key not in mapping[kind]:
                counters[kind] += 1
                mapping[kind][old_key] = f'{target_chapter}-{base_offset + counters[kind]}'

    if not mapping['图'] and not mapping['表']:
        return lines, 0, 0

    def rewrite_line(line: str) -> str:
        def repl_chapter(m: re.Match[str]) -> str:
            kind = m.group(1)
            old_key = f'{m.group(2)}-{m.group(3)}'
            if old_key in mapping[kind]:
                return f'{kind} {mapping[kind][old_key]}'
            return m.group(0)

        def repl_flat(m: re.Match[str]) -> str:
            kind = m.group(1)
            if 'flat' not in style_seen[kind]:
                return m.group(0)
            old_key = m.group(2)
            if old_key in mapping[kind]:
                return f'{kind} {mapping[kind][old_key]}'
            return m.group(0)

        new_line = CHAPTER_REF_RE.sub(repl_chapter, line)
        if 'flat' in style_seen['图'] or 'flat' in style_seen['表']:
            new_line = FLAT_REF_RE.sub(repl_flat, new_line)
        return new_line

    out = [line if idx in skip_lines else rewrite_line(line) for idx, line in enumerate(lines)]
    return out, counters['图'], counters['表']


def rewrite_images(
    lines: list[str],
    src_dir: Path,
    out_dir: Path,
    collect_assets: bool,
    assets_dir: Path | None,
    asset_prefix: str,
    copied_map: dict[Path, Path],
    used_names: set[str],
) -> tuple[list[str], int]:
    """重写图片相对路径；启用 collect_assets 时同步收集 .png 与同名 .html/.json。"""
    out: list[str] = []
    image_count = 0
    for line in lines:
        m = IMAGE_RE.match(line)
        if not m:
            out.append(line)
            continue
        alt, raw_path = m.group(1), m.group(2).strip()
        if re.match(r'^https?://', raw_path):
            out.append(line)
            continue
        src_img = (src_dir / raw_path).resolve()
        if not src_img.is_file():
            fail(f'找不到图片文件：{raw_path}（来源目录 {src_dir}）')
        image_count += 1
        if collect_assets and assets_dir is not None:
            assets_dir.mkdir(parents=True, exist_ok=True)
            if src_img in copied_map:
                dst_img = copied_map[src_img]
            else:
                stem = src_img.stem
                suffix = src_img.suffix
                candidate = f'{asset_prefix}-{stem}{suffix}' if asset_prefix and not stem.startswith(f'{asset_prefix}-') else f'{stem}{suffix}'
                # 保留 ui- 前缀在最前，确保门禁脚本仍能识别界面原型图
                if stem.startswith('ui-') and asset_prefix:
                    candidate = f'ui-{asset_prefix}-{stem[3:]}{suffix}'
                base_candidate = candidate
                seq = 2
                while candidate in used_names:
                    candidate = f'{Path(base_candidate).stem}-{seq}{suffix}'
                    seq += 1
                used_names.add(candidate)
                dst_img = assets_dir / candidate
                shutil.copy2(src_img, dst_img)
                copied_map[src_img] = dst_img
                # 同步复制同名 .html 与 .json 图源，便于后续批量转 Visio 与质检
                for ext in ('.html', '.json'):
                    sibling = src_img.with_suffix(ext)
                    if sibling.is_file():
                        shutil.copy2(sibling, dst_img.with_suffix(ext))
            rel = os.path.relpath(dst_img, out_dir).replace(os.sep, '/')
        else:
            rel = os.path.relpath(src_img, out_dir).replace(os.sep, '/')
        out.append(f'![{alt}]({rel})')
    return out, image_count


def sanitize_prefix(raw: str) -> str:
    cleaned = re.sub(r'[^a-zA-Z0-9_-]+', '-', raw).strip('-').lower()
    return cleaned


def load_manifest(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError) as err:
        fail(f'无法读取清单文件 {path}：{err}')
        raise


def main() -> None:
    parser = argparse.ArgumentParser(
        prog='assemble_bid.py',
        description='分章节投标技术方案整合器：拼装分章 Markdown、隔离重映射图表号、统一资源路径。',
    )
    parser.add_argument('files', nargs='*', help='按顺序待整合的分章 Markdown 文件（与 --manifest 二选一）')
    parser.add_argument('--manifest', help='整合清单 JSON 路径')
    parser.add_argument('-o', '--output', required=True, help='输出的全书整合 Markdown 路径')
    parser.add_argument('--title', default='', help='全书总标题（命令行模式使用，写入文档第 1 行 # 标题）')
    parser.add_argument('--include-toc', action='store_true', help='在总标题后插入 ## 目录 占位块')
    parser.add_argument('--heading-shift', type=int, default=0, help='命令行模式下统一应用的标题层级偏移（如 +1 把 # 降为 ##）')
    parser.add_argument('--collect-assets', action='store_true', help='将各分章引用的图片及同名 .html/.json 统一汇集到输出同级目录')
    parser.add_argument('--assets-dir', default='images', help='汇集资源的目录名（相对输出文件目录），默认 images')
    parser.add_argument('--renumber', choices=('none', 'chapter', 'flat'), default='none',
                        help='整合完成后是否自动调用同目录 renumber_all.py 重编图表号，默认 none')
    parser.add_argument('--chapter-level', type=int, default=0, help='传给 renumber_all.py 的顶层章井号数（0 表示自动推断）')
    parser.add_argument('--start-chapter', type=int, default=0, help='传给 renumber_all.py 的顶层章起始编号（0 表示从清单读取或默认 1）')
    parser.add_argument('--toc-depth', type=int, default=0, help='传给 renumber_all.py 的目录深度（0 表示从清单读取或默认 3）')
    args = parser.parse_args()

    out_path = Path(args.output).resolve()
    out_dir = out_path.parent
    out_dir.mkdir(parents=True, exist_ok=True)

    if args.manifest:
        manifest_path = Path(args.manifest).resolve()
        manifest_dir = manifest_path.parent
        cfg = load_manifest(manifest_path)
        doc_title = cfg.get('title', args.title)
        include_toc = bool(cfg.get('include_toc', args.include_toc))
        collect_assets = bool(cfg.get('collect_assets', args.collect_assets))
        assets_dir_name = cfg.get('assets_dir', args.assets_dir)
        sections = cfg.get('sections', [])
        default_chapter_level = int(cfg.get('chapter_heading_level', 2 if doc_title else 1))
        default_start_chapter = int(cfg.get('start_chapter', 1))
        default_toc_depth = int(cfg.get('toc_depth', 3))
        if not sections:
            fail('manifest.json 中缺少 sections 列表')
    else:
        if not args.files:
            fail('请传入分章 Markdown 文件列表或通过 --manifest 指定清单 JSON')
        manifest_dir = Path.cwd()
        doc_title = args.title
        include_toc = args.include_toc
        collect_assets = args.collect_assets
        assets_dir_name = args.assets_dir
        default_chapter_level = 2 if doc_title else 1
        default_start_chapter = 1
        default_toc_depth = 3
        sections = [{'file': f, 'heading_shift': args.heading_shift} for f in args.files]

    assets_dir = (out_dir / assets_dir_name).resolve() if collect_assets else None
    copied_map: dict[Path, Path] = {}
    used_names: set[str] = set()

    chunks: list[str] = []
    if doc_title:
        chunks.append(f'# {doc_title}')
    if include_toc:
        chunks.append('## 目录')

    total_figs = 0
    total_tabs = 0
    total_imgs = 0
    file_count = 0
    collected_skip_sections: list[str] = ['技术要求']

    for idx, entry in enumerate(sections, start=1):
        for st in entry.get('skip_sections', []):
            st_clean = str(st).strip()
            if st_clean and st_clean not in collected_skip_sections:
                collected_skip_sections.append(st_clean)
        if 'heading' in entry and 'file' not in entry:
            heading_text = str(entry['heading']).strip()
            intro = str(entry.get('intro', '')).strip()
            block = heading_text + (f'\n\n{intro}' if intro else '')
            chunks.append(block)
            continue

        raw_file = entry.get('file')
        if not raw_file:
            fail(f'第 {idx} 项缺少 file 或 heading 字段')
        src_path = Path(raw_file)
        if not src_path.is_absolute():
            src_path = (manifest_dir / src_path).resolve()
        if not src_path.is_file():
            fail(f'找不到分章文件：{src_path}')

        raw_text = src_path.read_text(encoding='utf-8').replace('\r\n', '\n').strip('\n')
        lines = raw_text.split('\n')

        shift = int(entry.get('heading_shift', 0))
        skip_titles = list(entry.get('skip_sections', []))
        skip_lines = compute_skip_lines(lines, skip_titles)
        lines = shift_headings(lines, shift)

        target_chapter = entry.get('target_chapter')
        if target_chapter is None:
            target_chapter = detect_first_chapter_num(lines) or idx
        target_chapter = int(target_chapter)

        if not entry.get('keep_captions', False):
            lines, fig_n, tab_n = isolate_captions(lines, idx, target_chapter, skip_lines)
            total_figs += fig_n
            total_tabs += tab_n

        asset_prefix = str(entry.get('asset_prefix', '')).strip()
        if collect_assets and not asset_prefix:
            asset_prefix = sanitize_prefix(f'c{target_chapter}-{idx}')

        lines, img_n = rewrite_images(
            lines,
            src_path.parent,
            out_dir,
            collect_assets,
            assets_dir,
            asset_prefix,
            copied_map,
            used_names,
        )
        total_imgs += img_n
        file_count += 1
        chunks.append('\n'.join(lines).strip('\n'))

    assembled_text = '\n\n'.join(chunk for chunk in chunks if chunk.strip()) + '\n'
    out_path.write_text(assembled_text, encoding='utf-8')
    print(
        f'已整合 {file_count} 个分章文件 → {out_path}\n'
        f'  隔离重映射图表：图 {total_figs}、表 {total_tabs}；重写图片路径：{total_imgs} 处'
        + (f'（已汇集至 {assets_dir}）' if collect_assets and assets_dir else '')
    )

    if args.renumber != 'none':
        renumber_script = Path(__file__).resolve().parent / 'renumber_all.py'
        chapter_level = args.chapter_level or default_chapter_level
        start_chapter = args.start_chapter or default_start_chapter
        toc_depth = args.toc_depth or default_toc_depth
        cmd = [
            sys.executable,
            str(renumber_script),
            str(out_path),
            '--mode',
            args.renumber,
            '--chapter-level',
            str(chapter_level),
            '--start-chapter',
            str(start_chapter),
            '--skip-sections',
            ','.join(collected_skip_sections),
            '--check-sections',
        ]
        if include_toc:
            cmd.extend(['--refresh-toc', '--toc-depth', str(toc_depth)])
        proc = subprocess.run(cmd, check=False)
        if proc.returncode != 0:
            sys.exit(proc.returncode)


if __name__ == '__main__':
    main()
