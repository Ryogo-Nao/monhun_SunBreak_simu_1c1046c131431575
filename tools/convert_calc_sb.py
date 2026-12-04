#!/usr/bin/env python3
"""サンブレイクのモンスター部位肉質を data/calc_sb.json に変換する（火力計算用）。

使い方:
  python3 tools/convert_calc_sb.py <mhrise-damage-calculator の mhrise-data フォルダ> <MHRTextDump フォルダ>

入力:
  - LinuxExCalibur/mhrise-damage-calculator（MIT License）の mhrise-data/*.json
    （Kiranico から取得した 78 体分の部位肉質。名前は中国語）
  - dtlnor/MHRTextDump の Tag_EM_Name*（ゲーム内のモンスター名。中国語と日本語が同じ行順）
モンスター名はゲームのテキストで日本語に対応付ける（全件一致しなければ中断）。
部位名は Kiranico の表記を下の辞書で日本語にする（ゲーム内の正式名ではなく翻訳）。
"""
import glob
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "calc_sb.json")

PART_JA = {
    "上半身": "上半身", "下颈部": "首下", "伞": "傘", "全身（旋转中）": "全身（回転中）", "冰块": "氷塊", "刃翼": "刃翼",
    "前肢": "前脚", "前肢・鬼火": "前脚・鬼火", "发鳍": "髪ヒレ", "右爪": "右爪", "右翼脚": "右翼脚", "右腿": "右脚",
    "右臂": "右腕", "后肢": "後脚", "四肢": "四肢", "大泥球": "大泥玉", "头部": "頭部", "头部・鬼火": "頭部・鬼火",
    "尾刃": "尾刃", "尾巴": "尻尾", "尾巴下方": "尻尾下", "尾巴尖": "尻尾先端", "尾巴尖（带电）": "尻尾先端（帯電）",
    "尾巴根": "尻尾付け根", "尾巴（根部）": "尻尾（付け根）", "岩石": "岩", "左爪": "左爪", "左翼脚": "左翼脚",
    "左腿": "左脚", "左臂": "左腕", "本体": "本体", "棘": "棘", "爪": "爪", "瓦斯聚集处": "ガス溜まり", "翼": "翼",
    "翼爪": "翼爪", "翼臂": "翼腕", "翼臂（带电）": "翼腕（帯電）", "翼臂（风袋）": "翼腕（風袋）", "背壳": "背甲",
    "背部": "背中", "背部（带电）": "背中（帯電）", "背鳍": "背ビレ", "胸部": "胸部", "胸部（带电）": "胸部（帯電）",
    "胸部（风袋）": "胸部（風袋）", "腹部": "腹部", "腹部・后肢": "腹部・後脚", "腹部（发电器官）": "腹部（発電器官）",
    "腹部（茧化状态）": "腹部（繭化状態）", "腿": "脚", "腿跟": "かかと", "腿（丝）": "脚（糸）", "臀部": "尻",
    "臂刃": "腕刃", "舌头": "舌", "角": "角", "触角": "触角", "足鳍": "足ヒレ", "身体": "体", "躯干": "胴体",
    "颈部": "首", "颈部・背部": "首・背中", "鬃毛": "たてがみ", "鳍": "ヒレ", "鼻子": "鼻",
}


def read_msg(path):
    out = []
    with open(path, encoding="utf-8-sig") as f:
        for line in f:
            line = line.rstrip("\n").lstrip("﻿")
            out.append(line[len("<string>"):] if line.startswith("<string>") else line)
    return out


def main():
    data_dir, dump = sys.argv[1], sys.argv[2]
    zh2ja, order = {}, {}
    for name in ["Tag_EM_Name", "Tag_EM_Name_MR", "Tag_EM_Name_Alias", "Tag_EM_Name_Alias_MR"]:
        z = read_msg(os.path.join(dump, "SimplifiedChinese", name + ".msg.539100710.txt"))
        j = read_msg(os.path.join(dump, "Japanese", name + ".msg.539100710.txt"))
        assert len(z) == len(j), name
        for i, (a, b) in enumerate(zip(z, j)):
            if a and b and "Rejected" not in a and a not in zh2ja:
                zh2ja[a] = b
                order[a] = len(order)
    monsters = []
    for f in glob.glob(os.path.join(data_dir, "*.json")):
        with open(f, encoding="utf-8") as fp:
            d = json.load(fp)
        if d["name"] not in zh2ja:
            raise SystemExit("monster name not found in game text: " + d["name"])
        parts = []
        for p in d["parts"]:
            m = re.match(r"^(.*?)([①-⑩]?)$", p["part"])
            base, num = m.group(1), m.group(2)
            if base not in PART_JA:
                raise SystemExit("part name not in dictionary: " + p["part"])
            parts.append({
                "name": PART_JA[base] + num,
                "cut": p["cut"], "blunt": p["blunt"], "shot": p["ranged"],
                "fire": p["fire"], "water": p["water"], "thunder": p["thunder"], "ice": p["ice"], "dragon": p["dragon"],
            })
        monsters.append({"id": d["slug"], "name": zh2ja[d["name"]], "parts": parts, "_o": order[d["name"]]})
    monsters.sort(key=lambda m: m["_o"])
    for m in monsters:
        del m["_o"]
    out = {
        "game": "sb",
        "source": "LinuxExCalibur/mhrise-damage-calculator (MIT) / Kiranico。モンスター名はゲーム内テキスト、部位名は翻訳",
        "monsters": monsters,
    }
    with open(OUT, "w", encoding="utf-8") as fp:
        json.dump(out, fp, ensure_ascii=False, separators=(",", ":"))
    print("monsters", len(monsters), "parts", sum(len(m["parts"]) for m in monsters), "->", OUT, os.path.getsize(OUT), "bytes")


if __name__ == "__main__":
    main()
