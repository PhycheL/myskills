#!/usr/bin/env python3
r"""投标文件技术部分全链路综合自动化门禁脚本。

融合 bid-overall-design / bid-requirements-analysis / subsystem-design / software-project-docs /
patent-disclosure-skill 五大技能核心门禁，支持单章自检与全书整合终检：

1. 格式纯净度：禁止正文加粗（系统性能设计节内自动放行整行加粗原文段 **1. XXX**，独立一级短标题 1. **标题** 下接（1）自动放行，--allow-perf-bold 放行顶层序号加粗）、斜体、代码块、
   反引号、HTML 标签、emoji 及非公文间隔号。
2. 零无序列表与公文三级编号：禁止 Markdown 无序列表及 ①/(1)/1、；校验全角括号二级项（1）（2）
   上下空行防折叠且缩进 <= 3 空格；可选 --pandoc-check 调用 Pandoc 实测 <ul>=0、<pre>=0 与零折叠。
3. 图表四件套与连续编号：
   - 图：引出句、图片文件存在、非原型图具备同名 .html 图源、同名 .json 合法且无禁词、紧贴同名图注、
     图后“图 ... 中，”说明、PNG 宽 <= 2200 且折算 620 宽排版高 <= 850；
   - 表：出表前引用、表注在表上方且空一行、引出段不以“表 ...”开头、复述型汇总大表预警；
   - 连续编号（自动兼容按章编号与单级编号，禁止混用）与零悬空引用，禁止“上图/下图/上表/下表”。
4. 工程红线与行文净化：
   - 独立成文（零招标条款号报幕）、零研发期设计留白（待后续评审明确/TBD）、可行性分析零性能算术警戒；
   - 内置四大红线禁用词 + --allow-words 甲方原词白名单 + --forbid / --forbid-regex + --order-pairs；
   - 需求分析章节（--scope requirements）额外拦截 sequence 时序图、中文构造型与英文方法论黑话。
5. 吸收 patent-disclosure-skill 门禁：
   - 行内 LaTeX 定界符硬检（拦截普通括号包裹 \mathrm / _{ } 导致 Word 公式渲染失败）；
   - 文末清洁检查（拦截残留自检清单、AI 过程注记、草稿或仓库路径脚注）。
6. 章节编号连续性与跨节引用闭环校验（复用 renumber_all.py 规则）。

用法：
  python3 check_bid.py <文档.md> [--scope full|requirements|overall|subsystem|perf] [选项]
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import struct
import subprocess
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from renumber_all import check_sections_and_refs, compute_skip_lines, detect_chapter_level

DEFAULT_FORBID_WORDS = [
    # 实现状态、绘图口头词与工程元话语
    '现有系统', '现有界面', '已实现', '已经实现', '待开发', '尚未实现', '系统截图',
    'Mermaid', '功能框', '原子框',
    # 典型前端微观与底层编码实现词
    '视口按需渲染', '闲置视图资源回收', '销毁闲置画布', '大对象引用', '事件引用',
    '粒子密度', '防误触阈值', '悬停序号', '环形缓冲', '环形缓存', '异步队列',
    '空间网格', '四叉树', '防抖', '深拷贝', '乐观锁', '库仑斥力', '模拟退火',
    '强连通分量', '/proc/stat',
    # 压缩电报缩写
    '禁删', '禁兼', '缩权', '隔峰值', '验票', '维会话', '透上下文',
    '免改源码发版', '回传文模', '保稳', '消差', '直映', '生码', '改码',
    '防撞', '呈现严界', '字段建联', '详情直查', '同步直报',
    # 虚浮营销腔、互联网开发黑话与非工业排期词
    '赋能', '抓手', '唯一真源', '秒级评估', '零歧义', '撑爆',
    '胶水代码', '一刀切', '僵尸子图', '带病发布', '人工心算',
    '死胡同', '稳稳控制', '稳低于', '轻松支撑',
    '上旬', '中旬', '下旬',
    '单测', '抢跑', '扎堆', '压茬', '收口', '盯控', '改口', '封板', '出包', '快反',
]

REQ_EXTRA_JARGON = [
    '痛点', '双态', '双模', '五维', '内生', '收敛', '契约', '门禁',
    '针对消解', '能力落地', '群落', '横切', '打回', '跑通', '守住底线', '筑牢防线',
]

SCHEDULE_EXTRA_FORBID = ['旬', '收敛']
SCHEDULE_STD_RE = re.compile(r'\b(?:GJB|GB/T)\s*\d[\dA-Za-z.\-]*', re.IGNORECASE)
SCHEDULE_MILESTONE_RE = re.compile(r'里程碑|\bM[1-9]\b')
SCHEDULE_FAKE_PRECISION_RE = re.compile(
    r'15\s*分钟站会|[1-9]\d?\s*小时内?(?:上报|升级|响应|修复)'
    r'|(?:24|48|72)\s*小时内?(?:完成|修复|解决|响应)|提前\s*[2-9]\s*周(?:发单|下单|预警)'
)

DESIGN_GAP_RE = re.compile(
    r'待后续(?:专项)?评审(?:进一步)?(?:明确|确定|细化)'
    r'|待后续(?:进一步)?(?:明确|确定|补充|完善)'
    r'|后续专项评审|评审接口细化|后续通过评审(?:进一步)?确定'
    r'|随.{0,4}评审确定|适配后续评审|外部契约适配层'
    r'|待定（?TBD）?|\bTBD\b|\bTBS\b|\bTBR\b'
)
CLAUSE_REPORTING_RE = re.compile(
    r'技术要求第.{0,8}[章条节]|满足第.{0,6}[章条节]|响应第.{0,6}[章条节]'
    r'|对照第.{0,6}[章表]|依据条款|对应技术要求|（对应\s*\d+\.\d+'
)
FEASIBILITY_PERF_RE = re.compile(
    r'毫秒|\bms\b|兆字节|\bMB\b|\bGB\b|预算表|倍以上裕度|安全余量|合计.{0,8}[秒分]'
)
ENGLISH_METHOD_RE = re.compile(r'\bMECE\b|Scope\s*In|Scope\s*Out', re.IGNORECASE)
TAIL_PREVIEW_RE = re.compile(r'下文将(?:从|进一步|依次|围绕)|将进一步剖析|将在下一节|下面将依次|下文进一步')
TRAILING_NOISE_RE = re.compile(r'自检清单|不构成任何法律|教学示例|disclosure_draft|bid-technical-proposal')

UNORDERED_LIST_RE = re.compile(r'^(\s*)([-*+•·▪◦○●★☆])\s+')
BAD_NUMBER_RE = re.compile(r'^\s*(?:[①②③④⑤⑥⑦⑧⑨⑩]|\(\d+\)|\d+、)')
LEVEL2_PAREN_RE = re.compile(r'^(\s*)（(\d+)）(.*)$')
LEVEL4_FORBID_RE = re.compile(r'^(\s*)(?:（[a-z]）|\([a-z]\)|[ivxIVX]+\.\s+)')
PERF_TOP_BOLD_RE = re.compile(r'^(?:\d+\.\s+\*\*[^*]+\*\*|\*\*\d+\.\s+[^*]+\*\*\s*$)')
STANDALONE_L1_BOLD_RE = re.compile(r'^\d+\.\s+\*\*[^*]+\*\*\s*$')
GLUED_L1_L2_RE = re.compile(r'^\d+\.\s+\*\*[^*]+\*\*.*（1）')

HEADING_RE = re.compile(r'^(#{1,6})\s+(.+?)\s*$')
IMAGE_RE = re.compile(r'^!\[(.+?)\]\((.+?)\)\s*$')
CHAPTER_CAPTION_RE = re.compile(r'^(图|表) (\d+)-(\d+) (\S.*)$')
FLAT_CAPTION_RE = re.compile(r'^(图|表) (\d+) (\S.*)$')
CHAPTER_REF_RE = re.compile(r'(图|表) ?(\d+)-(\d+)')
FLAT_REF_RE = re.compile(r'(图|表) ?(\d+)(?!-\d|\d)')
RELATIVE_REF_RE = re.compile(r'(?:上图|下图|上表|下表)')
RECAP_TABLE_RE = re.compile(r'汇总表|总表|一览表|措施汇总|映射表')
HTML_TAG_RE = re.compile(r'</?[A-Za-z][A-Za-z0-9]*(?:\s[^>]*)?/?>')
EMOJI_RE = re.compile(r'[\U0001F300-\U0001FAFF\u2600-\u27BF\uFE0F]')
CHINESE_RE = re.compile(r'[\u4e00-\u9fff]')
ENGLISH_WORD_RE = re.compile(r'\b[A-Za-z][A-Za-z0-9_+#-]*\b')
FIGURE_TEXT_KEYS = {'title', 'name', 'text', 'label', 'guard', 'note', 'activity', 'attributes'}

# LaTeX 定界符检查（吸收自 patent-disclosure-skill/tools/latex_delimiters.py）
_LATEX_CMD = (
    r'\\(?:mathrm|operatorname|mathbf|mathit|text|frac|sqrt|left|right'
    r'|leq|geq|leqslant|geqslant|le\b|ge\b|cdot|times'
    r'|alpha|beta|gamma|delta|lambda|mu|sigma|omega|varepsilon|varphi'
    r'|sum|prod|int|max|min|tag|quad|qquad|overline|underline|,|;|!)'
)
BARE_PAREN_LATEX_RE = re.compile(rf'(?<!\\)\((?=([^()\n]{{0,200}}{_LATEX_CMD}))([^()\n]{{1,200}})\)')
BARE_PAREN_SUB_RE = re.compile(r'(?<!\\)\([A-Za-z][A-Za-z0-9]*_\{[^()\n]{0,120}\}')


def fail(message: str) -> None:
    print(f'错误：{message}', file=sys.stderr)
    sys.exit(2)


def split_csv(raw: str) -> list[str]:
    return [item.strip() for item in re.split(r'[,，]', raw) if item.strip()]


def mask_allow_words(text: str, allow_list: list[str]) -> str:
    masked = text
    for phrase in sorted(allow_list, key=len, reverse=True):
        if phrase in masked:
            masked = masked.replace(phrase, ' ' * len(phrase))
    return masked


def strip_valid_math(text: str) -> str:
    """移除合法定界的 LaTeX 公式，避免其中的 * / _ 误报 Markdown 格式错。"""
    cleaned = re.sub(r'\$\$.*?\$\$', ' ', text)
    cleaned = re.sub(r'(?<!\$)\$(?!\$)(?:\\.|[^$\n])+?\$(?!\$)', ' ', cleaned)
    cleaned = re.sub(r'\\\[.*?\\\]', ' ', cleaned)
    cleaned = re.sub(r'\\\(.*?\\\)', ' ', cleaned)
    return cleaned


def read_png_size(png_path: Path) -> tuple[int, int] | None:
    try:
        header = png_path.read_bytes()[:24]
    except OSError:
        return None
    if len(header) < 24 or header[:8] != b'\x89PNG\r\n\x1a\n':
        return None
    return struct.unpack('>II', header[16:24])


def iter_figure_texts(node, path: str = ''):
    if isinstance(node, dict):
        for k, v in node.items():
            sub = f'{path}.{k}' if path else k
            if k in FIGURE_TEXT_KEYS and isinstance(v, str):
                yield sub, v
            elif k in FIGURE_TEXT_KEYS and isinstance(v, list):
                for idx, item in enumerate(v):
                    if isinstance(item, str):
                        yield f'{sub}[{idx}]', item
            else:
                yield from iter_figure_texts(v, sub)
    elif isinstance(node, list):
        for idx, item in enumerate(node):
            yield from iter_figure_texts(item, f'{path}[{idx}]')


def feasibility_line_set(lines: list[str]) -> set[int]:
    headings: list[tuple[int, int, str]] = []
    for idx, line in enumerate(lines):
        m = HEADING_RE.match(line)
        if m:
            headings.append((idx, len(m.group(1)), m.group(2)))
    result: set[int] = set()
    for pos, (start, lvl, title) in enumerate(headings):
        if '可行性分析' not in title or '性能' in title:
            continue
        end = next((i for i, olvl, _ in headings[pos + 1:] if olvl <= lvl), len(lines))
        for i in range(start + 1, end):
            result.add(i)
    return result


def run_pandoc_check(lines: list[str], skip_lines: set[int]) -> list[str]:
    pandoc_bin = shutil.which('pandoc')
    if not pandoc_bin:
        return ['启用了 --pandoc-check，但本机未找到 pandoc 命令']
    filtered_lines: list[str] = []
    in_toc = False
    for idx, line in enumerate(lines):
        hm = HEADING_RE.match(line)
        if hm:
            in_toc = hm.group(2).strip() == '目录'
        if idx in skip_lines or in_toc:
            continue
        filtered_lines.append(line)
    proc = subprocess.run(
        [pandoc_bin, '-f', 'markdown', '-t', 'html'],
        input='\n'.join(filtered_lines),
        text=True,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        return [f'Pandoc 预渲染失败：{proc.stderr.strip()}']
    html = proc.stdout
    errors: list[str] = []
    ul_count = len(re.findall(r'<ul\b', html))
    pre_count = len(re.findall(r'<pre\b', html))
    if ul_count > 0:
        errors.append(f'Pandoc 预渲染检出 {ul_count} 个 <ul> 无序列表（正式公文正文须零无序列表）')
    if pre_count > 0:
        errors.append(f'Pandoc 预渲染检出 {pre_count} 个 <pre> 代码块（检查围栏代码块或 >=4 空格缩进）')
    folded = sum(1 for m in re.finditer(r'<p\b[^>]*>(.*?)</p>', html, flags=re.S) if re.search(r'\n\s*（\d+）', m.group(1)))
    if folded > 0:
        errors.append(f'Pandoc 预渲染检出 {folded} 处二级全角括号条目（1）（2）粘连折叠（前后须各空一行）')
    return errors


def check_document(doc_path: Path, args: argparse.Namespace) -> tuple[list[str], list[str], dict]:
    raw_text = doc_path.read_text(encoding='utf-8').replace('\r\n', '\n')
    lines = raw_text.split('\n')
    if lines and lines[-1] == '':
        lines.pop()

    chapter_level = args.chapter_level or detect_chapter_level(lines)
    skip_titles = split_csv(args.skip_sections)
    skip_lines = compute_skip_lines(lines, skip_titles)
    feas_lines = feasibility_line_set(lines)

    forbid_words = list(DEFAULT_FORBID_WORDS)
    if args.scope == 'requirements':
        forbid_words.extend(REQ_EXTRA_JARGON)
    elif args.scope == 'schedule':
        forbid_words = [w for w in forbid_words if w not in ('上旬', '中旬', '下旬')]
        forbid_words.extend(SCHEDULE_EXTRA_FORBID)
    forbid_words.extend(split_csv(args.forbid))
    allow_words = split_csv(args.allow_words)

    forbid_regexes: list[tuple[str, re.Pattern]] = []
    for raw_pat in args.forbid_regex.split(';;'):
        raw_pat = raw_pat.strip()
        if raw_pat:
            try:
                forbid_regexes.append((raw_pat, re.compile(raw_pat)))
            except re.error as err:
                fail(f'--forbid-regex 语法错误 {raw_pat!r}：{err}')

    order_pairs: list[tuple[str, str]] = []
    for item in split_csv(args.order_pairs):
        if ':' not in item:
            fail(f'--order-pairs 项格式应为 甲:乙，当前为 {item!r}')
        a, b = [x.strip() for x in item.split(':', 1)]
        order_pairs.append((a, b))

    errors: list[str] = []
    warnings: list[str] = []

    # 1. 章节编号连续性与跨节引用闭环
    if not args.no_section_check:
        sec_errors, sec_warns, _ = check_sections_and_refs(
            lines, chapter_level, skip_lines, start_chapter=args.start_chapter
        )
        errors.extend(sec_errors)
        warnings.extend(sec_warns)

    # 2. 逐行扫描格式、列表、红线、LaTeX、图表四件套
    doc_dir = doc_path.parent
    in_toc = False
    in_math_block = False
    in_schedule_risk = False
    in_perf_section = False
    perf_section_level = 0
    fig_captions: list[tuple[int, str, str, str]] = []  # (line_no, style, key, title)
    tab_captions: list[tuple[int, str, str, str]] = []
    fig_style_set: set[str] = set()
    tab_style_set: set[str] = set()
    fig_keys: dict[str, int] = {}
    tab_keys: dict[str, int] = {}
    english_words: set[str] = set()
    word_count = 0

    for idx, line in enumerate(lines):
        line_no = idx + 1
        stripped = line.strip()

        if stripped == '$$' or stripped in (r'\[', r'\]'):
            in_math_block = not in_math_block
            continue
        if in_math_block:
            continue

        hm = HEADING_RE.match(line)
        if hm:
            hlvl = len(hm.group(1))
            htitle = hm.group(2).strip()
            in_toc = htitle == '目录'
            if '系统性能设计' in htitle:
                in_perf_section = True
                perf_section_level = hlvl
            elif in_perf_section and hlvl <= perf_section_level:
                in_perf_section = False
                perf_section_level = 0
            if args.scope == 'schedule' and any(kw in htitle for kw in ('风险控制', '进度保障与风险控制', '风险与应对')):
                in_schedule_risk = True
            if '**' in htitle or '`' in htitle:
                errors.append(f'第 {line_no} 行：标题中不得使用加粗或反引号')
            word_count += len(re.sub(r'\s', '', htitle))
            continue
        if in_toc or idx in skip_lines or not stripped:
            continue

        # 统计字数（排除图片行和表格分隔行）
        if not IMAGE_RE.match(line) and not re.match(r'^\|[-| :]+\|$', stripped):
            word_count += len(re.sub(r'\s', '', line))

        # 2.1 代码块与纯文本纯净度
        if stripped.startswith('```') or stripped.startswith('~~~'):
            errors.append(f'第 {line_no} 行：禁止出现代码块围栏')
            continue
        if '`' in line:
            errors.append(f'第 {line_no} 行：禁止出现行内反引号')
        if HTML_TAG_RE.search(line):
            errors.append(f'第 {line_no} 行：禁止出现行内 HTML 标签')
        if EMOJI_RE.search(line):
            errors.append(f'第 {line_no} 行：禁止出现 emoji')

        # 2.2 行内 LaTeX 定界符检查（在 strip_valid_math 之前执行）
        masked_valid_math = strip_valid_math(line)
        for cre in (BARE_PAREN_LATEX_RE, BARE_PAREN_SUB_RE):
            m_bare = cre.search(masked_valid_math)
            if m_bare:
                errors.append(
                    f'第 {line_no} 行：疑似用普通括号包裹 LaTeX 公式“{m_bare.group(0)[:60]}”，须改用 $...$ 或 \\(...\\)'
                )
                break

        # 加粗检查：
        # 1) 独立一级短小标题“1. **标题**”下接空行与“（1）”属于正式允许排版（规则十二）；
        # 2) 系统性能设计小节内自动放行整行加粗性能要求原文段“**1. XXX**”及顶层性能序号项；
        # 3) --allow-l1-bold / --allow-perf-bold 放行顶层序号项加粗；
        # 4) 拦截“1. **标题**（1）”粘连及其他任意正文加粗。
        if GLUED_L1_L2_RE.match(line):
            errors.append(f'第 {line_no} 行：一级加粗小标题与“（1）”粘连在同一段，须独立成段并空一行后再写“（1）”')
        elif '**' in masked_valid_math:
            next_non_empty = next((lines[k].strip() for k in range(idx + 1, min(len(lines), idx + 4)) if lines[k].strip()), '')
            is_standalone_l1_heading = bool(STANDALONE_L1_BOLD_RE.match(line) and next_non_empty.startswith('（1）'))
            allow_l1 = args.allow_perf_bold or args.allow_l1_bold or in_perf_section
            if not (is_standalone_l1_heading or (allow_l1 and PERF_TOP_BOLD_RE.match(line))):
                errors.append(f'第 {line_no} 行：正文中禁止使用加粗语法（**）')

        # 2.3 无序列表与公文三级编号防折叠
        if UNORDERED_LIST_RE.match(line):
            errors.append(f'第 {line_no} 行：禁止使用无序列表符号，请改为公文三级有序编号（1. / （1） / a.）')
        if BAD_NUMBER_RE.match(line):
            errors.append(f'第 {line_no} 行：禁止使用非规范列表符（①/(1)/1、），请使用 1. / （1） / a.')
        if LEVEL4_FORBID_RE.match(line):
            errors.append(f'第 {line_no} 行：禁止使用未经约定的四级列表符')

        m_l2 = LEVEL2_PAREN_RE.match(line)
        if m_l2:
            indent_len = len(m_l2.group(1))
            if indent_len >= 4:
                errors.append(f'第 {line_no} 行：二级全角括号条目缩进 {indent_len} 空格（>=4 会触发代码块），应为 0～3 空格')
            if idx > 0 and lines[idx - 1].strip() != '':
                errors.append(f'第 {line_no} 行：二级全角括号条目“（{m_l2.group(2)}）”上方缺少空行，转 Word 易发生段落折叠')

        # 2.4 相对引用、条款报幕、设计留白、文末噪声
        if RELATIVE_REF_RE.search(line):
            errors.append(f'第 {line_no} 行：禁止使用“上图/下图/上表/下表”，请写明确图表编号')
        if CLAUSE_REPORTING_RE.search(line) and not line.startswith('|'):
            errors.append(f'第 {line_no} 行：命中招标条款号报幕（应独立成文，条款映射集中于对照表）')
        if DESIGN_GAP_RE.search(line):
            errors.append(f'第 {line_no} 行：命中研发期设计留白或 TBD 表述“{DESIGN_GAP_RE.search(line).group(0)}”')
        if TRAILING_NOISE_RE.search(line):
            errors.append(f'第 {line_no} 行：正文疑似残留自检清单或过程脚注“{TRAILING_NOISE_RE.search(line).group(0)}”')
        if args.scope == 'requirements':
            if ENGLISH_METHOD_RE.search(line):
                errors.append(f'第 {line_no} 行：需求章禁止英文咨询黑话“{ENGLISH_METHOD_RE.search(line).group(0)}”')
            if TAIL_PREVIEW_RE.search(line):
                errors.append(f'第 {line_no} 行：需求章禁止节尾预告下文“{TAIL_PREVIEW_RE.search(line).group(0)}”')
        if args.scope == 'schedule':
            if not in_schedule_risk and ('春节' in line or '假期' in line):
                errors.append(f'第 {line_no} 行：正式进度安排节（风险控制节之前）不得混入节假日/春节表述，请归口风险控制节')
            for m_std in SCHEDULE_STD_RE.finditer(line):
                warnings.append(f'第 {line_no} 行：进度章正文夹带通用标准号“{m_std.group(0)}”（通用标准应仅列于第 1 章参考标准）')
            if not args.allow_milestones:
                for m_ms in SCHEDULE_MILESTONE_RE.finditer(line):
                    warnings.append(f'第 {line_no} 行：进度章出现“{m_ms.group(0)}”（除非招标明文要求里程碑并传 --allow-milestones，否则统一称进度节点）')
            for m_fp in SCHEDULE_FAKE_PRECISION_RE.finditer(line):
                warnings.append(f'第 {line_no} 行：进度风控出现疑似假精度承诺“{m_fp.group(0)}”，建议改为务实定性机制')
        if idx in feas_lines and FEASIBILITY_PERF_RE.search(line):
            warnings.append(f'第 {line_no} 行：可行性分析小节出现性能算术词“{FEASIBILITY_PERF_RE.search(line).group(0)}”，请核查是否应归口系统性能设计')

        # 2.5 禁用词、正则与语序对
        masked_text = mask_allow_words(masked_valid_math, allow_words)
        for word in forbid_words:
            if word == '禁删':
                if re.search(r'(?<!严)禁删(?!除)', masked_text):
                    errors.append(f'第 {line_no} 行：命中禁用词“{word}”')
            elif word in masked_text:
                errors.append(f'第 {line_no} 行：命中禁用词“{word}”')
        for raw_pat, compiled in forbid_regexes:
            m_reg = compiled.search(masked_text)
            if m_reg:
                errors.append(f'第 {line_no} 行：命中自定义禁词正则 {raw_pat}（“{m_reg.group(0)}”）')
        for first, second in order_pairs:
            for clause in re.split(r'[。！？；，、]', masked_valid_math):
                if re.search(f'{re.escape(second)}.{{0,8}}{re.escape(first)}', clause):
                    errors.append(f'第 {line_no} 行：语序倒置（应先“{first}”后“{second}”）')
                    break

        # 2.6 图片与图四件套检查
        im = IMAGE_RE.match(line)
        if im:
            alt, rel_path = im.group(1), im.group(2).strip()
            img_path = (doc_dir / rel_path).resolve()
            if not img_path.is_file():
                errors.append(f'第 {line_no} 行：找不到图片文件 {rel_path}')
            else:
                dims = read_png_size(img_path)
                if dims:
                    pw, ph = dims
                    if pw > 2200:
                        warnings.append(f'第 {line_no} 行：图片 {rel_path} 宽 {pw}px 偏宽（建议 <= 2200px）')
                    disp_w = min(620, round(pw / 2))
                    disp_h = round(disp_w * ph / pw) if pw else 0
                    if disp_h > 850:
                        warnings.append(f'第 {line_no} 行：图片 {rel_path} 折算单页排版高 {disp_h}px 超过 850px')
                is_ui = img_path.name.startswith(args.ui_prefix)
                if not is_ui and not img_path.with_suffix('.html').is_file():
                    errors.append(f'第 {line_no} 行：非原型图 {rel_path} 缺少同名 .html 图源（转 Visio 必需）')
                json_path = img_path.with_suffix('.json')
                if json_path.is_file():
                    try:
                        jdata = json.loads(json_path.read_text(encoding='utf-8'))
                        if args.scope == 'requirements' and jdata.get('type') == 'sequence':
                            errors.append(f'第 {line_no} 行：{json_path.name} 使用了需求分析禁用的 sequence 时序图')
                        for node in jdata.get('nodes', []) if isinstance(jdata.get('nodes'), list) else []:
                            st = node.get('stereotype', '') if isinstance(node, dict) else ''
                            if isinstance(st, str) and CHINESE_RE.search(st):
                                errors.append(f'第 {line_no} 行：{json_path.name} 节点 {node.get("id")} 使用了中文构造型“{st}”')
                        for fpath, text_val in iter_figure_texts(jdata):
                            clean_v = mask_allow_words(text_val.replace('\n', ''), allow_words)
                            for word in forbid_words:
                                if word in clean_v:
                                    errors.append(f'第 {line_no} 行：图源 {json_path.name}（{fpath}）命中禁用词“{word}”')
                    except (OSError, json.JSONDecodeError) as err:
                        errors.append(f'第 {line_no} 行：图定义 {json_path.name} JSON 解析失败：{err}')

            # 检查紧贴下一行图注
            next_line = lines[idx + 1] if idx + 1 < len(lines) else ''
            if next_line != alt:
                errors.append(f'第 {line_no} 行：图片下一行图注“{next_line}”与替代文字“{alt}”不一致')
            else:
                cm = CHAPTER_CAPTION_RE.match(next_line)
                fm = FLAT_CAPTION_RE.match(next_line)
                if cm and cm.group(1) == '图':
                    fig_key = f'{cm.group(2)}-{cm.group(3)}'
                    fig_style_set.add('chapter')
                    fig_title = cm.group(4)
                elif fm and fm.group(1) == '图':
                    fig_key = fm.group(2)
                    fig_style_set.add('flat')
                    fig_title = fm.group(3)
                else:
                    fig_key, fig_title = '', ''
                    errors.append(f'第 {line_no + 1} 行：图注格式不规范“{next_line}”，应为“图 X-Y 名称”或“图 N 名称”')
                if fig_key:
                    if fig_key in fig_keys:
                        errors.append(f'第 {line_no + 1} 行：图号“图 {fig_key}”与第 {fig_keys[fig_key]} 行重复')
                    fig_keys[fig_key] = line_no + 1
                    fig_captions.append((line_no + 1, 'chapter' if '-' in fig_key else 'flat', fig_key, fig_title))
                    if len(fig_title) > args.max_caption_len:
                        warnings.append(f'第 {line_no + 1} 行：图题“{fig_title}”长度 {len(fig_title)} 偏长')
                    # 检查引出句
                    prev_text = next((lines[k] for k in range(idx - 1, max(-1, idx - 5), -1) if lines[k].strip()), '')
                    if f'图 {fig_key}' not in prev_text and f'图{fig_key}' not in prev_text:
                        errors.append(f'第 {line_no} 行：图片上方未找到引出“图 {fig_key}”的引出句')
                    # 检查图后说明
                    after_text = next((lines[k] for k in range(idx + 2, min(len(lines), idx + 6)) if lines[k].strip()), '')
                    if not (after_text.startswith(f'图 {fig_key}中，') or after_text.startswith(f'图 {fig_key} 中，') or after_text.startswith(f'图{fig_key}中，')):
                        warnings.append(f'第 {line_no + 1} 行：图注后首段未以“图 {fig_key} 中，”开头')
            continue

        # 2.7 表注与表格规范
        if line.startswith('|') and (idx == 0 or not lines[idx - 1].startswith('|')):
            # 表格首行：检查上方是否为表注 + 空行（修订记录表豁免）
            prev_non_empty_idx = next((k for k in range(idx - 1, -1, -1) if lines[k].strip()), -1)
            prev_text = lines[prev_non_empty_idx].strip() if prev_non_empty_idx >= 0 else ''
            if prev_text == '## 修订记录' or prev_text == '# 修订记录':
                continue
            if idx < 2 or lines[idx - 1].strip() != '':
                errors.append(f'第 {line_no} 行：表格上方须为“表注 + 空行”')
                continue
            cap_line = lines[idx - 2].strip()
            cm = CHAPTER_CAPTION_RE.match(cap_line)
            fm = FLAT_CAPTION_RE.match(cap_line)
            if cm and cm.group(1) == '表':
                tab_key = f'{cm.group(2)}-{cm.group(3)}'
                tab_style_set.add('chapter')
                tab_title = cm.group(4)
            elif fm and fm.group(1) == '表':
                tab_key = fm.group(2)
                tab_style_set.add('flat')
                tab_title = fm.group(3)
            else:
                errors.append(f'第 {line_no} 行：表格上方缺少规范表注（当前为“{cap_line[:30]}”）')
                continue
            if tab_key in tab_keys:
                errors.append(f'第 {line_no - 2} 行：表号“表 {tab_key}”与第 {tab_keys[tab_key]} 行重复')
            tab_keys[tab_key] = line_no - 2
            tab_captions.append((line_no - 2, 'chapter' if '-' in tab_key else 'flat', tab_key, tab_title))
            if RECAP_TABLE_RE.search(tab_title):
                warnings.append(f'第 {line_no - 2} 行：表题“{tab_title}”疑似复述型汇总大表，请核查是否必要')
            if len(tab_title) > args.max_caption_len:
                warnings.append(f'第 {line_no - 2} 行：表题“{tab_title}”长度 {len(tab_title)} 偏长')
            # 检查表前引用且引出段不以“表 X-Y”开头
            ref_para = next((lines[k].strip() for k in range(idx - 3, max(-1, idx - 12), -1) if lines[k].strip()), '')
            if f'表 {tab_key}' not in ref_para and f'表{tab_key}' not in ref_para:
                errors.append(f'第 {line_no - 2} 行：表注上方段落未先引用“表 {tab_key}”')
            elif ref_para.startswith(f'表 {tab_key}') or ref_para.startswith(f'表{tab_key}'):
                errors.append(f'第 {line_no - 2} 行：引出段不得以“表 {tab_key}”开头（防止转 Word 误判为表注）')
            continue

        # 2.8 文字墙与英文词采集
        if not line.startswith('|') and len(stripped) > args.wall_limit:
            warnings.append(f'第 {line_no} 行：单段长度 {len(stripped)} 字超过阈值 {args.wall_limit}，建议拆分')
        for w in ENGLISH_WORD_RE.findall(masked_valid_math):
            english_words.add(w)

    # 3. 图表编号连续性与混用检查
    if len(fig_style_set) > 1:
        errors.append('全文图号混用了按章编号（图 X-Y）与单级编号（图 N）')
    if len(tab_style_set) > 1:
        errors.append('全文表号混用了按章编号（表 X-Y）与单级编号（表 N）')

    for kind, cap_list in (('图', fig_captions), ('表', tab_captions)):
        seq_map: dict[str, int] = {}
        for line_no, style, key, _ in cap_list:
            if style == 'chapter':
                ch, num_s = key.split('-')
                expected = seq_map.get(ch, 0) + 1
                if int(num_s) != expected:
                    errors.append(f'第 {line_no} 行：{kind}号“{kind} {key}”不连续（期望 {kind} {ch}-{expected}）')
                seq_map[ch] = int(num_s)
            else:
                expected = seq_map.get('flat', 0) + 1
                if int(key) != expected:
                    errors.append(f'第 {line_no} 行：{kind}号“{kind} {key}”不连续（期望 {kind} {expected}）')
                seq_map['flat'] = int(key)

    # 4. Pandoc 防折叠实测
    if args.pandoc_check:
        errors.extend(run_pandoc_check(lines, skip_lines))

    stats = {
        'words': word_count,
        'figures': len(fig_captions),
        'tables': len(tab_captions),
        'english_words': sorted(english_words),
    }
    return errors, warnings, stats


def main() -> None:
    parser = argparse.ArgumentParser(
        prog='check_bid.py',
        description='投标技术方案综合自动化门禁（支持单章与全书校验）。',
    )
    parser.add_argument('doc', help='待检查的 Markdown 文档路径')
    parser.add_argument('--scope', choices=('full', 'requirements', 'overall', 'subsystem', 'perf', 'schedule'), default='full',
                        help='检查范围：full（全书默认）、requirements（需求章）、overall（总体章）、subsystem（分系统）、perf（性能章）、schedule（项目实施/进度章）')
    parser.add_argument('--chapter-level', type=int, default=0, help='顶层章标题井号数（0 表示自动推断）')
    parser.add_argument('--start-chapter', type=int, default=1, help='顶层章起始编号（完整标书默认 1；局部合稿如第 2~4 章可设为 2）')
    parser.add_argument('--skip-sections', default='技术要求,技术响应偏离表', help='跳过红线检查的照录小节标题，逗号分隔，默认“技术要求,技术响应偏离表”')
    parser.add_argument('--ui-prefix', default='ui-', help='界面原型图前缀（豁免同名 .html 检查），默认 ui-')
    parser.add_argument('--allow-l1-bold', action='store_true', help='允许顶层序号项“1. **标题**”或“**1. 原文**”加粗（系统性能设计节内与独立标题下接（1）已自动放行）')
    parser.add_argument('--allow-perf-bold', action='store_true', help='兼容别名，同 --allow-l1-bold')
    parser.add_argument('--allow-milestones', action='store_true', help='进度章仅当招标明文要求里程碑时豁免“里程碑/M1~M9”预警')
    parser.add_argument('--forbid', default='', help='追加项目级禁用词，逗号分隔')
    parser.add_argument('--forbid-regex', default='', help='追加自定义禁用正则，双分号 ;; 分隔')
    parser.add_argument('--allow-words', default='', help='甲方原词免改白名单，逗号分隔')
    parser.add_argument('--order-pairs', default='', help='全局语序对（甲:乙,甲2:乙2），如 本地:云上')
    parser.add_argument('--pandoc-check', action='store_true', help='调用 Pandoc 实测 <ul>=0、<pre>=0 与二级括号零折叠')
    parser.add_argument('--no-section-check', action='store_true', help='跳过章节编号连续性与跨节引用闭环检查')
    parser.add_argument('--wall-limit', type=int, default=450, help='单段文字墙预警阈值，默认 450')
    parser.add_argument('--max-caption-len', type=int, default=28, help='图题/表题偏长预警阈值，默认 28')
    parser.add_argument('--show-english', action='store_true', help='打印正文中出现的所有英文词清单供人工核查')
    parser.add_argument('--strict-warnings', action='store_true', help='将预警项也视为失败（退出码 1）')
    args = parser.parse_args()

    doc_path = Path(args.doc).resolve()
    if not doc_path.is_file():
        fail(f'找不到文档：{doc_path}')

    errors, warnings, stats = check_document(doc_path, args)
    print(f'=== {doc_path.name}（scope={args.scope}）===')
    print(f'统计：非空字数 {stats["words"]}，图 {stats["figures"]} 张，表 {stats["tables"]} 张')
    if args.show_english:
        print(f'正文英文词（{len(stats["english_words"])} 个）：' + ', '.join(stats['english_words']))

    if warnings:
        print(f'\n预警（{len(warnings)} 项）：')
        for w in warnings:
            print(f'  [WARN] {w}')
    if errors:
        print(f'\n错误（{len(errors)} 项）：')
        for e in errors:
            print(f'  [ERR]  {e}')

    failed = bool(errors) or (args.strict_warnings and bool(warnings))
    print('\n结果：' + ('不通过' if failed else '通过（零错误）'))
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
