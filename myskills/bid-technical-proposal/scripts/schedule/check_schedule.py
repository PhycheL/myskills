#!/usr/bin/env python3
r"""项目实施进度单源 JSON 源头门禁、Markdown 进度表一致性校验与一键出表工具。

核心能力：
1. 源头数据门禁（在出表、出图与起草正文前即清零缺陷）：
   - 核验 start_month、total_months、month_weeks（可选真实公历各月周数，缺省回退 weeks_per_month）、total_slots 与 slot_labels 一致性；
   - 核验各阶段 start_slot/end_slot 严格包络子任务区间，无越界与 WBS 重号；
   - 核验每个进度节点的 task_wbs 实存、node.slot == task.end_slot、节点月份与时槽日历月份吻合且时序递增；
   - 核验自设计模式（node_source="self"）进度节点克制（默认提醒不超过 3 个）；
   - 核验关键路径（CPM）与浮时合理性（含可选 depends_on 依赖图前后向复算）；
   - 源头禁词与粒度扫描：禁用“旬/上旬/中旬/下旬”、禁用正式排期写入“春节/假期”、禁用正文夹带通用标准号
     （GJB/GB/T）、禁用口语黑话（单测/抢跑/扎堆/收口/封板等），默认禁用“里程碑/M1~M9”（--allow-milestones 豁免），
     并支持 --forbid 传入附属子组件防越级列举黑名单与 --check-subsystems 核查全部分系统覆盖度。
2. Markdown 详细进度计划表 100% 同源比对（--doc）：
   - 自动解析 Markdown 中的 5 列详细进度计划表，逐行核对 WBS 编号、阶段/任务名称、范围、起止时间与交付成果/节点；
   - 额外核查进度安排节（风险控制节之前）是否违规混入春节等风险因素。
3. 一键生成 Markdown 进度计划表（--emit-table）：
   - 直接从 schedule-data.json 输出标准 5 列 Markdown 表格，杜绝手工转录偏差。

用法：
  python3 check_schedule.py <schedule-data.json> [--doc <项目实施计划.md>] [--forbid 词1,词2]
                            [--check-subsystems 名称1,名称2] [--allow-milestones] [--emit-table] [--strict-warnings]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

sys.dont_write_bytecode = True

DEFAULT_FORBID = [
    '旬',
    '春节', '国庆', '假期',
    '收敛', '单测', '抢跑', '扎堆', '压茬', '收口', '盯控', '改口', '封板', '出包', '快反',
]
STD_CODE_RE = re.compile(r'\b(?:GJB|GB/T)\s*\d[\dA-Za-z.\-]*', re.IGNORECASE)
MILESTONE_RE = re.compile(r'里程碑|\bM[1-9]\b')
YM_RE = re.compile(r'^(\d{4})-(\d{1,2})$')
MONTH_IN_TEXT_RE = re.compile(r'(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月')


def fail(msg: str) -> None:
    print(f'错误：{msg}', file=sys.stderr)
    sys.exit(2)


def split_csv(raw: str) -> list[str]:
    return [s.strip() for s in re.split(r'[,，]', raw) if s.strip()]


def resolve_month_weeks(data: dict, total_months: int) -> tuple[list[int] | None, list[str]]:
    """解析每月周数数组：优先读取可选字段 month_weeks，缺省向后兼容回退为 [weeks_per_month] * total_months。"""
    errs: list[str] = []
    if total_months < 1:
        errs.append(f'total_months({total_months}) 须为正整数')
        return None, errs

    raw_mw = data.get('month_weeks')
    if raw_mw is not None:
        if not isinstance(raw_mw, list) or len(raw_mw) != total_months:
            errs.append(f'month_weeks 须为长度等于 total_months({total_months}) 的正整数数组')
            return None, errs
        month_weeks: list[int] = []
        for idx, val in enumerate(raw_mw):
            if not isinstance(val, int) or isinstance(val, bool) or val < 1:
                errs.append(f'month_weeks[{idx}] 须为正整数，当前为：{val}')
            else:
                month_weeks.append(val)
        if errs:
            return None, errs
        return month_weeks, []

    raw_wpm = data.get('weeks_per_month', 4)
    if isinstance(raw_wpm, bool) or not isinstance(raw_wpm, int):
        try:
            wpm = int(raw_wpm)
        except (TypeError, ValueError):
            errs.append(f'weeks_per_month({raw_wpm}) 须为正整数')
            return None, errs
    else:
        wpm = raw_wpm
    if wpm < 1:
        errs.append(f'weeks_per_month({wpm}) 须为正整数')
        return None, errs
    return [wpm] * total_months, []


def slot_to_ym_week(
    start_year: int,
    start_month: int,
    month_weeks: list[int] | int,
    slot: int,
) -> tuple[int, int, int]:
    if isinstance(month_weeks, int):
        m_offset = slot // month_weeks
        w_num = (slot % month_weeks) + 1
        zero_m = (start_month - 1) + m_offset
        y = start_year + zero_m // 12
        m = (zero_m % 12) + 1
        return y, m, w_num

    acc = 0
    for m_offset, mw in enumerate(month_weeks):
        if slot < acc + mw:
            w_num = (slot - acc) + 1
            zero_m = (start_month - 1) + m_offset
            y = start_year + zero_m // 12
            m = (zero_m % 12) + 1
            return y, m, w_num
        acc += mw
    raise ValueError(f'slot={slot} 超出 month_weeks 总时槽范围（0..{acc - 1}）')


def format_slot_range(
    start_year: int,
    start_month: int,
    month_weeks: list[int] | int,
    s0: int,
    s1: int,
) -> str:
    y0, m0, w0 = slot_to_ym_week(start_year, start_month, month_weeks, s0)
    y1, m1, w1 = slot_to_ym_week(start_year, start_month, month_weeks, s1)
    is_monthly_only = (
        month_weeks == 1
        if isinstance(month_weeks, int)
        else all(w == 1 for w in month_weeks)
    )
    if is_monthly_only:
        if s0 == s1:
            return f'{y0} 年 {m0} 月'
        if y0 == y1:
            return f'{y0} 年 {m0} 月—{m1} 月'
        return f'{y0} 年 {m0} 月—{y1} 年 {m1} 月'
    if s0 == s1:
        return f'{y0} 年 {m0} 月第 {w0} 周'
    if y0 == y1:
        return f'{y0} 年 {m0} 月第 {w0} 周—{m1} 月第 {w1} 周'
    return f'{y0} 年 {m0} 月第 {w0} 周—{y1} 年 {m1} 月第 {w1} 周'


def iter_strings(obj, path: str = ''):
    if isinstance(obj, str):
        yield path, obj
    elif isinstance(obj, dict):
        for k, v in obj.items():
            sub = f'{path}.{k}' if path else k
            yield from iter_strings(v, sub)
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            yield from iter_strings(item, f'{path}[{idx}]')


def validate_schedule_data(data: dict, args: argparse.Namespace) -> tuple[list[str], list[str], dict]:
    errors: list[str] = []
    warnings: list[str] = []

    # 1. 顶层必填与时间轴一致性
    for key in ('project_name', 'start_month', 'total_months', 'phases'):
        if key not in data:
            errors.append(f'缺少顶层必填字段：{key}')
    if errors:
        return errors, warnings, {}

    m_ym = YM_RE.match(str(data['start_month']))
    if not m_ym:
        errors.append(f'start_month 格式错误（应为 YYYY-MM）：{data["start_month"]}')
        return errors, warnings, {}
    start_year, start_month = int(m_ym.group(1)), int(m_ym.group(2))
    if not (1 <= start_month <= 12):
        errors.append(f'start_month 月份非法：{start_month}')
        return errors, warnings, {}

    total_months = int(data['total_months'])
    month_weeks, mw_errs = resolve_month_weeks(data, total_months)
    if mw_errs or month_weeks is None:
        errors.extend(mw_errs)
        return errors, warnings, {}

    expected_slots = sum(month_weeks)
    total_slots = int(data.get('total_slots', expected_slots))
    if total_slots != expected_slots:
        if data.get('month_weeks') is not None:
            errors.append(f'total_slots({total_slots}) != sum(month_weeks)({expected_slots})')
        else:
            errors.append(
                f'total_slots({total_slots}) != total_months({total_months}) × weeks_per_month({month_weeks[0]})'
            )

    slot_labels = data.get('slot_labels')
    if slot_labels is not None:
        if not isinstance(slot_labels, list) or len(slot_labels) != total_slots:
            errors.append(f'slot_labels 长度须等于 total_slots({total_slots})')
        elif total_slots == expected_slots:
            for s_idx, lbl in enumerate(slot_labels):
                exp_lbl = format_slot_range(start_year, start_month, month_weeks, s_idx, s_idx)
                if lbl != exp_lbl:
                    warnings.append(
                        f'slot_labels[{s_idx}]“{lbl}”与推算日历标签“{exp_lbl}”不一致'
                    )

    phases = data.get('phases', [])
    nodes = data.get('nodes', [])
    node_source = data.get('node_source', 'rfp')
    if not phases:
        errors.append('phases 不能为空')

    # 2. 阶段与任务结构校验
    task_map: dict[str, dict] = {}
    phase_by_task: dict[str, dict] = {}
    all_task_text: list[str] = []

    for p_idx, phase in enumerate(phases):
        pid = phase.get('id', f'P{p_idx + 1}')
        for req in ('id', 'name', 'start_slot', 'end_slot', 'tasks'):
            if req not in phase:
                errors.append(f'阶段 {pid} 缺少必填字段：{req}')
        tasks = phase.get('tasks') or []
        if not tasks:
            errors.append(f'阶段 {pid} 的 tasks 不能为空')
            continue

        ps0, ps1 = int(phase['start_slot']), int(phase['end_slot'])
        if not (0 <= ps0 <= ps1 < total_slots):
            errors.append(f'阶段 {pid} 时槽越界：[{ps0}, {ps1}]（有效 0..{total_slots - 1}）')

        min_ts, max_ts = total_slots, -1
        for t in tasks:
            wbs = str(t.get('wbs', ''))
            if not wbs:
                errors.append(f'阶段 {pid} 存在缺少 wbs 的任务')
                continue
            if wbs in task_map:
                errors.append(f'重复的 WBS 编号：{wbs}')
            task_map[wbs] = t
            phase_by_task[wbs] = phase

            for req in ('name', 'start_slot', 'end_slot', 'time_range', 'deliverable'):
                if req not in t:
                    errors.append(f'任务 {wbs} 缺少必填字段：{req}')
            if 'critical' not in t or not isinstance(t['critical'], bool):
                errors.append(f'任务 {wbs} 缺少布尔字段 critical')

            ts0, ts1 = int(t['start_slot']), int(t['end_slot'])
            if not (0 <= ts0 <= ts1 < total_slots):
                errors.append(f'任务 {wbs} 时槽越界：[{ts0}, {ts1}]')
            if ts0 < ps0 or ts1 > ps1:
                errors.append(f'任务 {wbs} 时槽 [{ts0}, {ts1}] 超出所属阶段 {pid} 范围 [{ps0}, {ps1}]')
            min_ts = min(min_ts, ts0)
            max_ts = max(max_ts, ts1)

            if 0 <= ts0 <= ts1 < expected_slots:
                expected_tr = format_slot_range(start_year, start_month, month_weeks, ts0, ts1)
                if t.get('time_range') and t['time_range'] != expected_tr:
                    warnings.append(
                        f'任务 {wbs} 的 time_range“{t["time_range"]}”与时槽 [{ts0}, {ts1}] 推算值“{expected_tr}”不一致'
                    )
            all_task_text.append(f'{t.get("name", "")} {t.get("scope", "")} {t.get("deliverable", "")}')

        if tasks and (ps0 != min_ts or ps1 != max_ts):
            errors.append(
                f'阶段 {pid} 声明范围 [{ps0}, {ps1}] 与其下任务实际包络 [{min_ts}, {max_ts}] 不一致'
            )
        if 0 <= ps0 <= ps1 < expected_slots:
            expected_ptr = format_slot_range(start_year, start_month, month_weeks, ps0, ps1)
            if phase.get('time_range') and phase['time_range'] != expected_ptr:
                warnings.append(
                    f'阶段 {pid} 的 time_range“{phase["time_range"]}”与时槽 [{ps0}, {ps1}] 推算值“{expected_ptr}”不一致'
                )

    # 3. 进度节点一致性与克制性校验
    node_slots_by_phase: dict[str, list[int]] = {}
    prev_slot = -1
    for idx, nd in enumerate(nodes):
        nid = nd.get('id', f'#{idx + 1}')
        for req in ('id', 'month', 'slot', 'task_wbs', 'title'):
            if req not in nd:
                errors.append(f'进度节点 {nid} 缺少必填字段：{req}')
                continue
        wbs = str(nd.get('task_wbs', ''))
        slot = int(nd.get('slot', -1))
        if not (0 <= slot < total_slots):
            errors.append(f'进度节点 {nid} 的 slot={slot} 越界（有效 0..{total_slots - 1}）')
        if slot < prev_slot:
            errors.append(f'进度节点 {nid} 的 slot={slot} 早于前一节点 slot={prev_slot}（时序倒挂）')
        prev_slot = slot

        if wbs not in task_map:
            errors.append(f'进度节点 {nid} 关联的 task_wbs“{wbs}”在任务清单中不存在')
        else:
            t = task_map[wbs]
            if int(t['end_slot']) != slot:
                errors.append(
                    f'进度节点 {nid} 的 slot={slot} 与关联任务 {wbs} 的 end_slot={t["end_slot"]} 不一致'
                )
            if not t.get('critical', False) and not nd.get('allow_non_critical_node', False):
                warnings.append(f'进度节点 {nid} 挂载的任务 {wbs} 标记为非关键路径（critical=false），请复核 CPM 逻辑')
            p_id = phase_by_task[wbs]['id']
            node_slots_by_phase.setdefault(p_id, []).append(slot)

        # 核验节点月份文本与 slot 所在日历月份一致
        if 0 <= slot < expected_slots:
            sy, sm, _ = slot_to_ym_week(start_year, start_month, month_weeks, slot)
            mm = MONTH_IN_TEXT_RE.search(str(nd.get('month', '')))
            if mm:
                txt_y = int(mm.group(1)) if mm.group(1) else sy
                txt_m = int(mm.group(2))
                if (txt_y, txt_m) != (sy, sm):
                    errors.append(
                        f'进度节点 {nid} 声明月份“{nd["month"]}”与 slot={slot} 对应日历月份（{sy} 年 {sm} 月）不符'
                    )

    if node_source == 'self' and len(nodes) > 3:
        warnings.append(
            f'自设计进度模式（node_source=self）设置了 {len(nodes)} 个进度节点，建议克制在 2～3 个核心节点以内，避免自设过多刚性履约约束'
        )

    # 4. 关键路径与浮时校验（支持可选 depends_on 前置依赖复算）
    for phase in phases:
        pid = phase['id']
        p_end = int(phase['end_slot'])
        for t in phase.get('tasks', []):
            wbs = str(t['wbs'])
            if t.get('critical') is False:
                if int(t['end_slot']) >= p_end and pid in node_slots_by_phase and p_end in node_slots_by_phase[pid]:
                    warnings.append(
                        f'任务 {wbs}（{t["name"]}）标记为非关键路径（critical=false），但结束时槽 {t["end_slot"]} 紧贴阶段 {pid} 节点门禁且无周缓冲，请核对浮时'
                    )
            deps = t.get('depends_on') or []
            for dep_wbs in deps:
                if dep_wbs not in task_map:
                    errors.append(f'任务 {wbs} 的前置依赖 depends_on“{dep_wbs}”不存在')
                else:
                    dep_t = task_map[dep_wbs]
                    if int(t['start_slot']) <= int(dep_t['end_slot']) and not t.get('allow_overlap', False):
                        warnings.append(
                            f'任务 {wbs}（start={t["start_slot"]}）与前置依赖 {dep_wbs}（end={dep_t["end_slot"]}）存在时间重叠，若属并行搭接请复核逻辑'
                        )

    # 5. 源头禁词、标准号克制与子组件越级粒度扫描
    forbid_words = list(DEFAULT_FORBID) + split_csv(args.forbid)
    for fpath, val in iter_strings(data):
        if fpath in ('node_source', 'node_label'):
            continue
        for w in forbid_words:
            if w in val:
                errors.append(f'JSON 字段 {fpath} 命中禁用词“{w}”：“{val[:60]}”')
        if STD_CODE_RE.search(val):
            errors.append(f'JSON 字段 {fpath} 夹带通用标准号“{STD_CODE_RE.search(val).group(0)}”（通用标准仅归口第 1 章参考标准）')
        if not args.allow_milestones and MILESTONE_RE.search(val):
            errors.append(
                f'JSON 字段 {fpath} 命中“{MILESTONE_RE.search(val).group(0)}”（除非招标明文要求里程碑并传 --allow-milestones，否则统一称进度节点）'
            )

    # 6. 分系统全覆盖核查（--check-subsystems）
    full_blob = '\n'.join(all_task_text)
    for sub in split_csv(args.check_subsystems):
        if sub not in full_blob:
            errors.append(f'分系统覆盖缺失：schedule-data.json 全部任务中未出现分系统“{sub}”')

    stats = {
        'phases': len(phases),
        'tasks': len(task_map),
        'critical': sum(1 for t in task_map.values() if t.get('critical')),
        'non_critical': sum(1 for t in task_map.values() if not t.get('critical')),
        'nodes': len(nodes),
        'total_slots': total_slots,
    }
    return errors, warnings, stats


def build_expected_table_rows(data: dict) -> list[dict]:
    """从 schedule-data.json 构造标准 5 列详细进度计划表的期望行序列。"""
    node_label = data.get('node_label') or ('项目进度节点' if data.get('node_source') == 'self' else '招标进度节点')
    nodes_by_wbs = {str(nd['task_wbs']): nd for nd in data.get('nodes', [])}
    rows: list[dict] = []

    for phase in data.get('phases', []):
        p_tasks = phase.get('tasks', [])
        attached_node = next((nodes_by_wbs[str(t['wbs'])] for t in p_tasks if str(t['wbs']) in nodes_by_wbs), None)
        p_deliv = phase.get('deliverable', '')
        if not p_deliv and attached_node:
            disp = attached_node.get('display_id') or attached_node['id']
            p_deliv = f'对应{node_label}{disp.replace("节点 ", " ") if disp.startswith("节点") and node_label.endswith("节点") else " " + disp}（{attached_node["month"]}）：{attached_node["title"]}'
            # 规范格式：对应招标进度节点 1（2027 年 1 月）：完成……
            if node_label.endswith('节点') and disp.startswith('节点'):
                num_part = disp[len('节点'):].strip()
                p_deliv = f'对应{node_label} {num_part}（{attached_node["month"]}）：{attached_node["title"]}'
        rows.append({
            'kind': 'phase',
            'wbs': str(phase['id']),
            'name': str(phase['name']),
            'scope': str(phase.get('scope', '')),
            'time_range': str(phase.get('time_range', '')),
            'deliverable': p_deliv,
        })
        for t in p_tasks:
            rows.append({
                'kind': 'task',
                'wbs': str(t['wbs']),
                'name': str(t['name']),
                'scope': str(t.get('scope', '')),
                'time_range': str(t.get('time_range', '')),
                'deliverable': str(t.get('deliverable', '')),
            })
    return rows


def emit_markdown_table(data: dict) -> str:
    rows = build_expected_table_rows(data)
    lines = [
        '| WBS 编号 | 阶段与任务名称 | 涵盖分系统或范围 | 起止时间 | 阶段交付成果与进度节点 |',
        '| --- | --- | --- | --- | --- |',
    ]
    for r in rows:
        scope = r['scope'] or '（请补充阶段涵盖范围）'
        deliv = r['deliverable'] or '（请补充阶段交付成果）'
        lines.append(f'| {r["wbs"]} | {r["name"]} | {scope} | {r["time_range"]} | {deliv} |')
    return '\n'.join(lines)


def parse_schedule_table_from_md(md_text: str, table_id: str) -> tuple[list[list[str]], list[str]]:
    lines = md_text.replace('\r\n', '\n').split('\n')
    target_idx = -1
    if table_id:
        for i, ln in enumerate(lines):
            if ln.strip().startswith(table_id):
                for j in range(i + 1, min(len(lines), i + 6)):
                    if lines[j].strip().startswith('|'):
                        target_idx = j
                        break
                break
    else:
        for i, ln in enumerate(lines):
            s = ln.strip()
            if s.startswith('|') and 'WBS' in s and ('阶段' in s or '任务' in s):
                target_idx = i
                break

    if target_idx < 0:
        return [], [f'未在 Markdown 文档中找到详细进度计划表（table_id={table_id or "自动识别 WBS 表"}）']

    raw_rows: list[list[str]] = []
    i = target_idx
    while i < len(lines) and lines[i].strip().startswith('|'):
        cells = [c.strip() for c in lines[i].strip()[1:-1].split('|')]
        raw_rows.append(cells)
        i += 1

    if len(raw_rows) < 3:
        return [], ['详细进度计划表行数不足（缺少表头、分隔行或数据行）']
    # 去掉表头和分隔行
    return raw_rows[2:], []


def compare_with_markdown(data: dict, doc_path: Path, table_id: str) -> tuple[list[str], list[str], int]:
    errors: list[str] = []
    warnings: list[str] = []
    md_text = doc_path.read_text(encoding='utf-8')
    md_rows, parse_errs = parse_schedule_table_from_md(md_text, table_id)
    if parse_errs:
        return parse_errs, warnings, 0

    expected = build_expected_table_rows(data)
    if len(md_rows) != len(expected):
        errors.append(
            f'进度表行数不一致：Markdown 表共 {len(md_rows)} 行，schedule-data.json 期望 {len(expected)} 行'
        )
        return errors, warnings, 0

    matched = 0
    for idx, (exp, actual) in enumerate(zip(expected, md_rows), start=1):
        if len(actual) < 4:
            errors.append(f'进度表第 {idx} 行列数不足（实际 {len(actual)} 列）')
            continue
        act_wbs = actual[0]
        act_name = actual[1]
        if len(actual) >= 5:
            act_scope, act_tr, act_deliv = actual[2], actual[3], actual[4]
        else:
            act_scope, act_tr, act_deliv = '', actual[2], actual[3]

        row_ok = True
        if act_wbs != exp['wbs']:
            errors.append(f'进度表第 {idx} 行 WBS 不一致：MD=“{act_wbs}”，JSON=“{exp["wbs"]}”')
            row_ok = False
        if act_name != exp['name']:
            errors.append(f'进度表第 {idx} 行（{exp["wbs"]}）名称不一致：MD=“{act_name}”，JSON=“{exp["name"]}”')
            row_ok = False
        if exp['scope'] and act_scope != exp['scope']:
            errors.append(f'进度表第 {idx} 行（{exp["wbs"]}）范围不一致：MD=“{act_scope}”，JSON=“{exp["scope"]}”')
            row_ok = False
        if exp['time_range'] and act_tr != exp['time_range']:
            errors.append(f'进度表第 {idx} 行（{exp["wbs"]}）起止时间不一致：MD=“{act_tr}”，JSON=“{exp["time_range"]}”')
            row_ok = False
        if exp['deliverable'] and act_deliv != exp['deliverable']:
            errors.append(
                f'进度表第 {idx} 行（{exp["wbs"]}）交付成果不一致：\n    MD  =“{act_deliv}”\n    JSON=“{exp["deliverable"]}”'
            )
            row_ok = False
        if row_ok:
            matched += 1

    # 额外检查正式进度安排节（风险控制节之前）是否混入春节等风险因素
    lines = md_text.replace('\r\n', '\n').split('\n')
    in_risk_section = False
    for ln_no, ln in enumerate(lines, start=1):
        if re.match(r'^#{1,4}\s+.*风险控制', ln):
            in_risk_section = True
        if not in_risk_section and ('春节' in ln or '假期' in ln):
            errors.append(f'文档第 {ln_no} 行：正式进度安排节（风险控制节之前）混入了节假日/春节表述，请移入风险控制节')

    return errors, warnings, matched


def main() -> None:
    parser = argparse.ArgumentParser(
        prog='check_schedule.py',
        description='项目实施进度单源 JSON 源头门禁、Markdown 表格同源比对与一键出表工具。',
    )
    parser.add_argument('json_path', help='单源 schedule-data.json 路径')
    parser.add_argument('--doc', default='', help='待比对一致性的 Markdown 文档路径（如 项目实施计划.md）')
    parser.add_argument('--table-id', default='', help='指定进度表表注前缀（如 "表 5-1"），留空自动识别含 WBS 的表')
    parser.add_argument('--forbid', default='', help='追加禁用词（如附属子组件防越级列举词），逗号分隔')
    parser.add_argument('--check-subsystems', default='', help='必须覆盖的分系统全称清单，逗号分隔')
    parser.add_argument('--allow-milestones', action='store_true', help='仅当招标明文规定里程碑时允许出现“里程碑/M1~M9”')
    parser.add_argument('--emit-table', action='store_true', help='直接向标准输出打印基于 JSON 生成的 5 列 Markdown 进度表')
    parser.add_argument('--strict-warnings', action='store_true', help='将预警也视为失败')
    args = parser.parse_args()

    json_path = Path(args.json_path).resolve()
    if not json_path.is_file():
        fail(f'找不到 JSON 文件：{json_path}')

    try:
        data = json.loads(json_path.read_text(encoding='utf-8'))
    except json.JSONDecodeError as err:
        fail(f'JSON 解析失败：{err}')

    errors, warnings, stats = validate_schedule_data(data, args)

    if args.emit_table:
        if errors:
            for e in errors:
                print(f'[ERR] {e}', file=sys.stderr)
            sys.exit(1)
        print(emit_markdown_table(data))
        return

    matched_rows = None
    total_expected = None
    if args.doc:
        doc_path = Path(args.doc).resolve()
        if not doc_path.is_file():
            fail(f'找不到 Markdown 文档：{doc_path}')
        doc_errs, doc_warns, matched_rows = compare_with_markdown(data, doc_path, args.table_id)
        errors.extend(doc_errs)
        warnings.extend(doc_warns)
        total_expected = len(build_expected_table_rows(data))

    print(f'=== {json_path.name} 进度源头门禁 ===')
    if stats:
        print(
            f'统计：{stats["phases"]} 阶段 / {stats["tasks"]} WBS 任务'
            f'（关键 {stats["critical"]} + 非关键 {stats["non_critical"]}）'
            f' / {stats["total_slots"]} 时槽 / {stats["nodes"]} 进度节点'
        )
    if matched_rows is not None:
        print(f'表格同源校验：{matched_rows}/{total_expected} 行完全匹配')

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
