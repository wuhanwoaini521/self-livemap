"""Summarize consented paired trials without printing identifiers or feedback."""
import csv
import statistics
import sys
from pathlib import Path


def summarize(rows):
    users = set()
    finished = [0, 0]
    savings = []
    yes = {"是", "1", "true"}
    no = {"否", "0", "false"}
    for row in rows:
        if row["同意参与"].strip().lower() not in yes:
            continue
        code = row["匿名编号"].strip()
        if not code or code in users:
            raise ValueError("同意参与的记录应有唯一匿名编号")
        times = []
        for i, tool in enumerate(["地图", "本工具"]):
            flag = row[tool + "完成"].strip().lower()
            if flag not in yes | no:
                raise ValueError("请填写完成状态（是或否）")
            if flag in yes:
                seconds = float(row[tool + "秒数"])
                if not 0 < seconds <= 600:
                    raise ValueError("完成耗时应大于零且不超过 600 秒")
                times.append(seconds)
                finished[i] += 1
        if len(times) == 2:
            savings.append(times[0] - times[1])
        users.add(code)
    return len(users), finished, len(savings), statistics.median(savings) if savings else None


if __name__ == "__main__":
    with Path(sys.argv[1]).open(encoding="utf-8-sig", newline="") as stream:
        count, totals, pairs, median = summarize(csv.DictReader(stream))
    if count:
        print(f"有效试用 {count}，地图完成率 {totals[0]/count:.1%}，本工具完成率 {totals[1]/count:.1%}")
        print(f"双方均完成 {pairs}，节省时间中位数 {median} 秒" if pairs else "没有可配对样本")
    else:
        print("暂无有效试用，未计算收益。")
