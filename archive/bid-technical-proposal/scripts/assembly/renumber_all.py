#!/usr/bin/env python3
"""统一重编全书图号与表号，并执行章节编号连续性与跨章/跨节引用实存闭环校验。

核心能力：
1. 图表统一重编（一次性原子替换，避免旧号与新号连环覆盖）：
   - --mode chapter（默认）：按顶层章连续编号（图 X-Y / 表 X-Y），其中 X 自动取该图表实际所在的
     顶层章号（即使分章草稿里原为 图 2-1，合入第 4 章后自动归正为 图 4-1、图 4-2……）。
   - --mode flat：全书单级连续编号（图 1、图 2…… / 表 1、表 2……）。
   - 同步更新图片行的 ![图 ... ] 替代文字、图注行、表注行与正文全部引用。
   - 若存在重复图注/表注、混用未解析编号或悬空引用，拒绝修改文件并以退出码 1 返回。
2. 章节编号与引用闭环检查（--check-sections，默认开启，可 --no-check-sections 关闭）：
   - 核查所有带数字编号标题的同级连续性（无跳号、无倒序、无重号）、父子前缀一致性及 # 层级与编号深度匹配；
   - 扫描正文中的所有章节引用（如“第 3 章”“2.1 节”“第 4.1.2 节”“见 3.6 节”），核验每个编号在全书真实存在；
   - 自动排除常见国标/军标编号（GB/T、GJB、ISO、IEEE 等）与跳过小节（如招标原文照录“技术要求”）。
3. 可选重建 Markdown 目录（--refresh-toc，支持指定收录深度 --toc-depth，默认 3 级）。

用法：
  python3 renumber_all.py <文档.md> [--mode chapter|flat] [--chapter-level 2] [--refresh-toc] [--dry-run]
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

HEADING_RE = re.compile(r'^(#{1,6})\s+(.+?)\s*$')
NUM_TITLE_RE = re.compile(r'^(\d+(?:\.\d+)*)\s+(.+)$')
IMAGE_RE = re.compile(r'^!\[([^\]]*)\]\(([^)]+)\)\s*$')
CHAPTER_CAPTION_RE = re.compile(r'^(图|表)\s*(\d+)-(\d+)\s+(\S.*)$')
FLAT_CAPTION_RE = re.compile(r'^(图|表)\s*(\d+)\s+(\S.*)$')
CHAPTER_REF_RE = re.compile(r'(图|表) ?(\d+)-(\d+)')
FLAT_REF_RE = re.compile(r'(图|表) ?(\d+)(?!-\d|\d)')
FENCE_RE = re.compile(r'^\s*(```|~~~)')

# 正文跨章/跨节引用模式
CHAPTER_ONLY_REF_RE = re.compile(r'第\s*(\d+)\s*章')
SECTION_REF_PATTERNS = [
    re.compile(r'第\s*(\d+(?:\.\d+)+)\s*(?:节|小节)'),
    re.compile(r'(?<![\d.\-A-Za-z/])(\d+(?:\.\d+)+)\s*(?:节|小节)'),
]
STANDARD_CONTEXT_RE = re.compile(r'(?:GB/T|GB|GJB|ISO|IEC|IEEE|SJ|HB|YD/T|RFC)\s*[\d.\-]*$')
CLAUSE_CONTEXT_RE = re.compile(r'(?:技术要求|招标文件|标准|规范|合同|条款)\s*第?\s*$')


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


def detect_chapter_level(lines: list[str]) -> int:
    """自动推断顶层章标题的 # 数量：存在 '# 1 ...' 则为 1，否则若存在 '## 1 ...' 则为 2。"""
    has_h1_num = False
    has_h2_num = False
    in_fence = False
    for line in lines:
        if FENCE_RE.match(line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        m = HEADING_RE.match(line)
        if not m:
            continue
        lvl = len(m.group(1))
        if re.match(r'^\d+\s+\S', m.group(2)):
            if lvl == 1:
                has_h1_num = True
            elif lvl == 2:
                has_h2_num = True
    if has_h1_num:
        return 1
    if has_h2_num:
        return 2
    return 1


def compute_skip_lines(lines: list[str], skip_titles: list[str]) -> set[int]:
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
        plain = re.sub(r'^\d+(?:\.\d+)*\s+', '', title).strip()
        if any(plain == t or title.strip() == t for t in skip_titles):
            end = next((i for i, lvl, _ in headings[pos + 1:] if lvl <= level), len(lines))
            for i in range(start + 1, end):
                skip.add(i)
    return skip


def check_sections_and_refs(
    lines: list[str],
    chapter_level: int,
    skip_lines: set[int],
    start_chapter: int = 1,
) -> tuple[list[str], list[str], list[tuple[int, str]]]:
    """核查章节编号树连续性、父子前缀一致性与正文跨节引用闭环。"""
    errors: list[str] = []
    warnings: list[str] = []
    headings: list[tuple[int, int, str, str | None]] = []  # (line_no, level, title, num)
    in_fence = False

    for idx, line in enumerate(lines):
        if FENCE_RE.match(line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        m = HEADING_RE.match(line)
        if not m:
            continue
        lvl = len(m.group(1))
        title = m.group(2).strip()
        nm = NUM_TITLE_RE.match(title)
        num = nm.group(1) if nm else None
        headings.append((idx + 1, lvl, title, num))

    valid_nums: set[str] = set()
    seen_nums: dict[str, int] = {}
    siblings_by_parent: dict[tuple[str, int], list[tuple[int, int, str]]] = {}
    stack: list[tuple[int, str]] = []  # (level, num)
    toc_entries: list[tuple[int, str]] = []

    for line_no, lvl, title, num in headings:
        if lvl < chapter_level:
            continue
        if title in ('修订记录', '目录'):
            continue
        if num is None:
            if lvl == chapter_level:
                toc_entries.append((1, title))
            continue
        rel_depth = lvl - chapter_level + 1
        parts = num.split('.')
        if len(parts) != rel_depth:
            errors.append(f'第 {line_no} 行：标题层级（{"#" * lvl}）与编号深度“{num}”不匹配（“{title}”）')
        if num in seen_nums:
            errors.append(f'第 {line_no} 行：章节编号“{num}”与第 {seen_nums[num]} 行重复')
        seen_nums[num] = line_no
        valid_nums.add(num)
        toc_entries.append((rel_depth, title))

        while stack and stack[-1][0] >= lvl:
            stack.pop()
        if len(parts) > 1:
            expected_parent = '.'.join(parts[:-1])
            if not stack or stack[-1][1] != expected_parent:
                actual_parent = stack[-1][1] if stack else '无'
                errors.append(
                    f'第 {line_no} 行：节号“{num}”的父前缀应为“{expected_parent}”，实际位于“{actual_parent}”下'
                )
            parent_key = (expected_parent, lvl)
        else:
            parent_key = ('', lvl)
        siblings_by_parent.setdefault(parent_key, []).append((int(parts[-1]), line_no, num))
        stack.append((lvl, num))

    for (parent, _lvl), items in siblings_by_parent.items():
        expected = start_chapter if parent == '' else 1
        for val, line_no, num in items:
            if val != expected:
                scope = f'“{parent}”下' if parent else '顶层章'
                errors.append(f'第 {line_no} 行：{scope}编号跳号或起始错误，期望序号 {expected}，实际为“{num}”')
                expected = val + 1
            else:
                expected += 1

    # 检查正文中的章节引用是否全部指向真实存在的编号
    in_fence = False
    in_toc = False
    for idx, line in enumerate(lines):
        if FENCE_RE.match(line):
            in_fence = not in_fence
            continue
        if in_fence or idx in skip_lines:
            continue
        hm = HEADING_RE.match(line)
        if hm:
            in_toc = hm.group(2).strip() == '目录'
            continue
        if in_toc:
            continue

        # 检查 “第 N 章”
        for m in CHAPTER_ONLY_REF_RE.finditer(line):
            prefix = line[:m.start()]
            if CLAUSE_CONTEXT_RE.search(prefix):
                continue
            ch_num = m.group(1)
            if ch_num not in valid_nums:
                errors.append(f'第 {idx + 1} 行：引用了不存在的章号“第 {ch_num} 章”')

        # 检查 “N.M 节 / 第 N.M.K 节”
        seen_spans: set[tuple[int, int]] = set()
        for pat in SECTION_REF_PATTERNS:
            for m in pat.finditer(line):
                span = m.span(1)
                if span in seen_spans:
                    continue
                seen_spans.add(span)
                prefix = line[:m.start()]
                if STANDARD_CONTEXT_RE.search(prefix) or CLAUSE_CONTEXT_RE.search(prefix):
                    continue
                sec_num = m.group(1)
                if sec_num not in valid_nums:
                    errors.append(f'第 {idx + 1} 行：引用了不存在的节号“{sec_num}”')

    return errors, warnings, toc_entries


def rebuild_toc(lines: list[str], toc_entries: list[tuple[int, str]], toc_depth: int) -> list[str]:
    """若文档存在 ## 目录 标题，按最新正文标题重建其目录列表。"""
    toc_idx = None
    for idx, line in enumerate(lines):
        m = HEADING_RE.match(line)
        if m and m.group(2).strip() == '目录':
            toc_idx = idx
            break
    if toc_idx is None:
        return lines

    end_idx = toc_idx + 1
    while end_idx < len(lines):
        if HEADING_RE.match(lines[end_idx]):
            break
        end_idx += 1

    new_toc_lines = ['']
    for depth, title in toc_entries:
        if depth <= toc_depth:
            indent = '  ' * (depth - 1)
            new_toc_lines.append(f'{indent}- {title}')
    new_toc_lines.append('')
    return lines[:toc_idx + 1] + new_toc_lines + lines[end_idx:]


def renumber_captions(
    lines: list[str],
    mode: str,
    chapter_level: int,
    skip_lines: set[int],
) -> tuple[list[str], dict[str, dict[str, str]], list[str]]:
    """构造旧编号 → 新编号映射，并原子替换所有图注、表注、图片 alt 与正文引用。"""
    errors: list[str] = []
    mapping: dict[str, dict[str, str]] = {'图': {}, '表': {}}
    source_styles: dict[str, set[str]] = {'图': set(), '表': set()}
    counter: dict[str, dict[str, int]] = {'图': {}, '表': {}}
    current_chapter = '1'
    in_fence = False

    for idx, line in enumerate(lines):
        if FENCE_RE.match(line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        hm = HEADING_RE.match(line)
        if hm and len(hm.group(1)) == chapter_level:
            nm = NUM_TITLE_RE.match(hm.group(2).strip())
            if nm:
                current_chapter = nm.group(1).split('.')[0]
            continue
        if idx in skip_lines:
            continue

        cm = CHAPTER_CAPTION_RE.match(line)
        if cm and is_caption_line(lines, idx, cm.group(1)):
            kind = cm.group(1)
            old_key = f'{cm.group(2)}-{cm.group(3)}'
            source_styles[kind].add('chapter')
            if old_key in mapping[kind]:
                errors.append(f'第 {idx + 1} 行：重复的{kind}注编号“{kind} {old_key}”')
                continue
            if mode == 'chapter':
                ch = current_chapter
                counter[kind][ch] = counter[kind].get(ch, 0) + 1
                mapping[kind][old_key] = f'{ch}-{counter[kind][ch]}'
            else:
                counter[kind]['flat'] = counter[kind].get('flat', 0) + 1
                mapping[kind][old_key] = str(counter[kind]['flat'])
            continue

        fm = FLAT_CAPTION_RE.match(line)
        if fm and is_caption_line(lines, idx, fm.group(1)):
            kind = fm.group(1)
            old_key = fm.group(2)
            source_styles[kind].add('flat')
            if old_key in mapping[kind]:
                errors.append(f'第 {idx + 1} 行：重复的{kind}注编号“{kind} {old_key}”')
                continue
            if mode == 'chapter':
                ch = current_chapter
                counter[kind][ch] = counter[kind].get(ch, 0) + 1
                mapping[kind][old_key] = f'{ch}-{counter[kind][ch]}'
            else:
                counter[kind]['flat'] = counter[kind].get('flat', 0) + 1
                mapping[kind][old_key] = str(counter[kind]['flat'])

    dangling: set[str] = set()
    in_fence = False
    new_lines: list[str] = []

    for idx, line in enumerate(lines):
        if FENCE_RE.match(line):
            in_fence = not in_fence
            new_lines.append(line)
            continue
        if in_fence or idx in skip_lines:
            new_lines.append(line)
            continue

        # 一次性匹配本章双级号或单级号，避免旧号与新号互相踩踏
        combined_re = re.compile(r'(图|表) ?(?:(\d+)-(\d+)|(\d+)(?!-\d|\d))')

        def repl(m: re.Match[str]) -> str:
            kind = m.group(1)
            if m.group(2) is not None:
                old_key = f'{m.group(2)}-{m.group(3)}'
                if old_key in mapping[kind]:
                    return f'{kind} {mapping[kind][old_key]}'
                dangling.add(f'{kind} {old_key}')
                return m.group(0)
            old_key = m.group(4)
            if 'flat' not in source_styles[kind]:
                # 正文里未启用单级编号时，若仍出现“图 1”这类单级引用，报悬空供人工核对
                if mapping[kind]:
                    dangling.add(f'{kind} {old_key}')
                return m.group(0)
            if old_key in mapping[kind]:
                return f'{kind} {mapping[kind][old_key]}'
            dangling.add(f'{kind} {old_key}')
            return m.group(0)

        new_lines.append(combined_re.sub(repl, line))

    if dangling:
        errors.append('正文引用了不存在的图号或表号：' + '、'.join(sorted(dangling)))
    return new_lines, mapping, errors


def main() -> None:
    parser = argparse.ArgumentParser(
        prog='renumber_all.py',
        description='全书图表统一重编与章节编号/引用闭环校验工具。',
    )
    parser.add_argument('doc', help='待处理的 Markdown 文档路径')
    parser.add_argument('--mode', choices=('chapter', 'flat'), default='chapter',
                        help='图表编号模式：chapter 按顶层章编号（图 X-Y，默认）；flat 全文单级编号（图 N）')
    parser.add_argument('--chapter-level', type=int, default=0,
                        help='顶层章标题的 # 数量（0 表示自动推断）')
    parser.add_argument('--start-chapter', type=int, default=1,
                        help='顶层章起始编号（完整标书默认 1；局部合稿如第 2~4 章可设为 2）')
    parser.add_argument('--skip-sections', default='技术要求,技术响应偏离表',
                        help='跳过图表与引用改写的照录小节标题，逗号分隔，默认“技术要求,技术响应偏离表”')
    parser.add_argument('--check-sections', dest='check_sections', action='store_true', default=True,
                        help='执行章节编号连续性与跨节引用闭环检查（默认开启）')
    parser.add_argument('--no-check-sections', dest='check_sections', action='store_false',
                        help='关闭章节编号与引用检查')
    parser.add_argument('--refresh-toc', action='store_true', help='同步重建 ## 目录 下的目录条目')
    parser.add_argument('--toc-depth', type=int, default=3, help='目录收录的相对深度（1=仅章，2=章与节，3=含三级标题），默认 3')
    parser.add_argument('--dry-run', action='store_true', help='仅检查与打印结果，不回写文件')
    args = parser.parse_args()

    doc_path = Path(args.doc).resolve()
    if not doc_path.is_file():
        fail(f'找不到文档：{doc_path}')

    raw_text = doc_path.read_text(encoding='utf-8').replace('\r\n', '\n')
    lines = raw_text.split('\n')
    if lines and lines[-1] == '':
        lines.pop()

    chapter_level = args.chapter_level or detect_chapter_level(lines)
    skip_titles = [s.strip() for s in args.skip_sections.split(',') if s.strip()]
    skip_lines = compute_skip_lines(lines, skip_titles)

    all_errors: list[str] = []
    toc_entries: list[tuple[int, str]] = []

    if args.check_sections:
        sec_errors, sec_warnings, toc_entries = check_sections_and_refs(
            lines, chapter_level, skip_lines, start_chapter=args.start_chapter
        )
        all_errors.extend(sec_errors)
        for w in sec_warnings:
            print(f'警告：{w}')

    new_lines, mapping, cap_errors = renumber_captions(lines, args.mode, chapter_level, skip_lines)
    all_errors.extend(cap_errors)

    if all_errors:
        print(f'{doc_path.name}：校验未通过，共 {len(all_errors)} 项问题：', file=sys.stderr)
        for err in all_errors:
            print(f'  - {err}', file=sys.stderr)
        print('未修改文件', file=sys.stderr)
        sys.exit(1)

    if args.refresh_toc:
        if not toc_entries:
            _, _, toc_entries = check_sections_and_refs(
                new_lines, chapter_level, skip_lines, start_chapter=args.start_chapter
            )
        new_lines = rebuild_toc(new_lines, toc_entries, args.toc_depth)

    changed = sum(1 for k in mapping for old, new in mapping[k].items() if old != new)
    if not args.dry_run:
        doc_path.write_text('\n'.join(new_lines) + '\n', encoding='utf-8')

    mode_label = '按章编号' if args.mode == 'chapter' else '全文单级编号'
    action = '（试运行未写入）' if args.dry_run else ''
    print(
        f'{doc_path.name}：通过{action} | 模式：{mode_label}（顶层章 #×{chapter_level}）| '
        f'图 {len(mapping["图"])} 个、表 {len(mapping["表"])} 个（改号 {changed} 个）'
        + (f' | 章节核验通过（{len(toc_entries)} 个编号标题）' if args.check_sections else '')
    )


if __name__ == '__main__':
    main()
