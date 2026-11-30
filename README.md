<div align="center">

# dsh-anime-denoise

**把 GPT 二次元图上的鱼鳞纹洗干净 —— DeepSeek Harness 插件**

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.2.0-2ea44f.svg)](package.json)
[![Stars](https://img.shields.io/github/stars/yimengsuper2432/dsh-anime-denoise?style=social)](https://github.com/yimengsuper2432/dsh-anime-denoise/stargazers)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)](#安装)

GPT 图片模型（gpt-image 系列 / ChatGPT / Codex 的 image_gen）在二次元、番剧、插画风格里会留一层细密的鱼鳞纹。
这个插件把它接到 DeepSeek Harness 里：技能随插件注册、策略自动注入，模型可以直接调 `anime_denoise`，
不用再手拼 `python denoise.py --images ...` 的命令行。

输入一张图 → 缩到 60% → ESRGAN 上采样回原尺寸 → L0 平滑 → 输出**同尺寸**的 PNG。扩散重绘、ControlNet、导向/双边滤波一概不用。

</div>

---

## 目录

- [为什么需要它](#为什么需要它)
- [快速开始](#快速开始)
- [七种方案](#七种方案)
- [调参](#调参)
- [安装](#安装)
- [配置](#配置)
- [工具参数](#工具参数-anime_denoise)
- [状态接口](#状态接口)
- [常见问题](#常见问题)
- [仓库结构](#仓库结构)
- [开发与自检](#开发与自检)
- [卸载](#卸载)
- [许可证与致谢](#许可证与致谢)

---

## 为什么需要它

鱼鳞纹的特点很讨厌：

| 现象 | 后果 |
| --- | --- |
| 原尺寸下人眼勉强看得出，像一层薄薄的鳞片 | 「看着没事」不能作为跳过处理的理由 |
| 放大一倍才明显，但滤波 / 频谱检测反而测不出来 | 自动化质检抓不到它 |
| 印出来、投到 4K 屏、或做封面大图时非常显眼 | 交付事故 |

所以规矩很简单：**要交付的 GPT 二次元成品图，先过一遍这里**，不要自己判断「这张没有噪点」。

插件只做一件事 —— 在**不改画风、不改构图、不重绘**的前提下把这一层高频纹理压掉，输出与原图同宽同高。

---

## 快速开始

装好之后，模型侧直接调用工具：

~~~json
{
  "images": ["D:\\Pictures\\AI绘图\\小狼-04.png"],
  "method": "esrgan60_l0",
  "l0": 0.001
}
~~~

参数全部可省：只给 `images` 就是默认方案 `esrgan60_l0` + `l0=0.001`。也可以传文件夹，一次处理整批：

~~~json
{ "images": ["D:\\Pictures\\AI绘图\\2026-11"], "method": "esrgan60_l0" }
~~~

想让模型或人挑效果时开 `all: true`，会额外产出 7 种候选，外加一张原尺寸并排对比图 `<文件名>_sheet.png`：

~~~json
{ "images": ["C:\\Users\\me\\Pictures\\a.png"], "all": true }
~~~

成品默认落在 `Pictures\AI绘图\denoise`，文件名是 `原名_方法.png`，靠方法后缀和原图配对，**不动原图**。

---

## 七种方案

| method | 做法 | 何时用 | 首次是否需要联网 |
| --- | --- | --- | --- |
| `esrgan60_l0` **(默认)** | 缩 60% → RealESRGAN x4plus anime 6B → 回原尺寸 → L0 0.001 | 绝大多数交付图，最稳 | 否（可离线缓存） |
| `esrgan60` | 同上但不做 L0 | 想多留一点纹理，接受微量残留 | 否 |
| `cugan60_l0` | 缩 60% → CUGAN → 回原尺寸 → L0 0.001 | 线条更硬的番剧图，可对比 | 是 |
| `cugan60` | 上式不做 L0 | 同上，保留细节 | 是 |
| `apisr` | APISR 在原尺寸上采样再缩回 | 想要另一种风格化结果 | 是 |
| `l0_0.001` | 只做 L0 平滑 | 噪点很轻，或不想让尺度变化 | 否（毫秒级） |
| `l0_0.0005` | 更轻的 L0 | 怕把淡阴影、腮红抹平 | 否（毫秒级） |

`all: true` 时同时产出以上 7 种加原图的 8 宫格对比图（原尺寸并排，不放大局部）。

---

## 调参

只调一个参数就够：**L0 强度**。

| 症状 | 调整 |
| --- | --- |
| 还有鱼鳞纹残留、纹理没洗干净 | `l0` 提到 `0.0015 – 0.002` |
| 淡阴影、腮红、细发丝被抹平 / 发糊 | `l0` 降到 `0.0005 – 0.0007` |
| 细节特别密集（发丝、蕾丝、网点） | 拿第一轮结果再跑一遍，第二轮 `l0=0.002` |
| 只想试强度、不想动分辨率 | 用 `l0_0.001` / `l0_0.0005` 两种纯 L0 方案 |

注意：预缩比例固定 60%，命令行没有这个开关（那是图形界面里的选项）。

---

## 安装

### 系统要求

- DeepSeek Harness（桌面端或 Web 端都行）
- Python 3.9+，且能 `import torch, spandrel`；没有就装 `torch>=2.1`、`spandrel>=0.4`、`numpy`、`pillow`、`psutil`（见 `skills/gpt-anime-denoise/requirements.txt`，也可直接跑该目录的 `setup_env.py`）
- GPU 不是必须：CUDA 快，CPU 也能跑，只是慢

### 装进 profile

安装 = 挂进某个 profile，靠 `link:` 指向本目录，再在 bundle 列表里启用一次。两处都要写，缺一处就「装了但不生效」：

1. `~/.dsh/profiles/<profile>/package.json` 的 `dependencies` 加 `"dsh-anime-denoise": "link:<插件目录绝对路径>"`；
2. 同一文件的 `dsh.profile.bundles` 数组加 `"dsh-anime-denoise"`。

然后确保 `node_modules/dsh-anime-denoise` 存在（真目录或 Junction 均可）。`web` / `dsh-tui` 这类 profile 可以直接：

~~~bash
dsh plugin --profile web add link:/path/to/dsh-anime-denoise
~~~

桌面端的 `desktop` profile 由 Electron 管理，不能用 `dsh plugin add`，按上面两处手工写。改完重启 DeepSeek Harness。

> Windows 提示：不要用 PowerShell 的 `ConvertTo-Json | Set-Content` 改 profile 的 `package.json`，它会写 UTF-8 BOM，桌面端 `JSON.parse` 会直接崩。

### 验证加载

~~~text
GET /api/anime-denoise/state
~~~

回 `{ ok, plugin, version, skills, skillDir, tool, bootstrap, python, pythonOk, pythonError, device, outDir, modelsDir, models }`。不看接口也行：让模型列一下可用工具，能看到 `anime_denoise` 就说明宿主侧注册成功。

---

## 配置

都在 `cordis.patch.yml` 的 `config` 块里，**全部可省略**：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `skills` | `true` | 是否把 `skills/gpt-anime-denoise` 注册进宿主技能目录 |
| `tool` | `true` | 是否注册 `anime_denoise` 工具 |
| `bootstrap` | `true` | 是否注入 systemPrompt 策略段（`anime-denoise:policy`） |
| `bootstrapOrder` | `12` | 策略段排序位，越小越靠前 |
| `pythonPath` | 空 | 解释器绝对路径；空则按 `DENOISE_PYTHON` → `python` → `py -3` 找，并逐个验证 `import torch, spandrel` |
| `modelsDir` | `~/.cache/gpt-anime-denoise` | 权重缓存目录 |
| `outDir` | `Pictures\AI绘图\denoise` | 成品落点；Windows 优先 `D:\<当前用户名>\Pictures\AI绘图\denoise`，不存在则退回 `%USERPROFILE%\Pictures\AI绘图\denoise`；显式写 `""` 退回旧行为（原图旁建 `<原名>_denoise` 文件夹） |
| `device` | 空（脚本自选） | `cuda` / `cpu` / `mps` |
| `timeoutMs` | `600000` | 单次超时，范围 30s – 1h |

---

## 工具参数 `anime_denoise`

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `images` | `string[]`（必填） | 图片或文件夹路径，可多个；绝对路径最稳 |
| `method` | `string` | 见[七种方案](#七种方案)，默认 `esrgan60_l0` |
| `l0` | `number` | L0 强度，默认 `0.001`，`0` 表示跳过 L0 |
| `all` | `boolean` | 额外产出 7 种候选 + `<文件名>_sheet.png` |
| `outDir` | `string` | 覆盖输出目录；`""` 退回旧行为 |
| `device` | `string` | `auto`（默认）/ `cuda` / `cpu` / `mps` |
| `modelsDir` | `string` | 覆盖权重缓存目录 |

返回：

~~~ts
{ ok, method, l0, device, python, elapsedMs, outputs: [{ input, outDir, files[] }], stdoutTail }
~~~

工具并发安全标记为 `false` —— 同一时刻只跑一个，GPU 显存和 CPU 都不适合并行。

---

## 状态接口

~~~text
GET /api/anime-denoise/state
~~~

用它确认插件到底加没加载、python 找没找到、权重缓存里有什么。`pythonOk: false` 时看 `pythonError`，通常是缺 torch / spandrel。

---

## 常见问题

<details>
<summary><b>会不会把图洗糊、把画风洗掉？</b></summary>

方案是「缩 60% → 上采样回原尺寸 → L0」，不做扩散重绘，画风、构图、颜色都不会变样；唯一风险是 L0 过强时抹平淡阴影与腮红，按[调参](#调参)降一档即可。
</details>

<details>
<summary><b>为什么不能跳过「看着没噪点」的图？</b></summary>

鱼鳞纹在原尺寸下都未必看得出，放大和滤波也测不出来。判断标准不是眼睛，而是「这张要交付」——要交付就跑一遍。
</details>

<details>
<summary><b>60% 能改吗？</b></summary>

工具侧不能，`DOWN = 0.6` 写在 `denoise.py` 里。要换比例只能改源码，或走图形界面 `denoise_app.py` 的选项。
</details>

<details>
<summary><b>写实照片能用吗？</b></summary>

可以，用默认方案即可，不需要换参数。
</details>

<details>
<summary><b>CPU 能跑吗？要多久？</b></summary>

能跑，只是明显慢于 CUDA。批量出图建议 `device: "cuda"`；两种纯 L0 方案在 CPU 上是毫秒级。
</details>

<details>
<summary><b>成品在哪？会覆盖原图吗？</b></summary>

默认 `Pictures\AI绘图\denoise`，文件名为 `原名_方法.png`；原图不动，也不会被改名。
</details>

<details>
<summary><b>两张不同目录的同名图会怎样？</b></summary>

同一轮里会撞同一个输出文件名，工具直接报错 —— 改名或分两轮跑。
</details>

<details>
<summary><b>断网能用吗？</b></summary>

默认方案 `esrgan60_l0` 的权重（`RealESRGAN_x4plus_anime_6B.pth`，约 18MB，带 SHA-256 校验）有本地缓存时可离线；`cugan60*` 与 `apisr` 首次必须联网下权重。
</details>

---

## 仓库结构

~~~text
dsh-anime-denoise/
├── lib/index.js               插件本体：技能注册 / 策略注入 / 工具 / 状态接口
├── skills/gpt-anime-denoise/  上游技能包（SKILL.md、denoise.py、denoise_app.py、setup_env.py、app/）
├── cordis.patch.yml           bundle 补丁层：一行 insert
├── package.json
├── test.mjs                   自检（假 ctx，不启动宿主、不 spawn python）
├── README.md
├── LICENSE                    插件本体 MIT（技能目录另有上游 LICENSE）
└── .gitignore
~~~

技能包里的 `denoise.py`、`README.md`、`LICENSE` 与上游逐字节一致，只改了 `SKILL.md` 的用法段与描述。

---

## 开发与自检

~~~bash
node test.mjs
~~~

覆盖 frontmatter 解析、参数拼装、输出目录推导、配置归一化，以及用假 `ctx` 走一遍 `apply()` 验证三块注册的数量与字段。不 spawn python，也不改宿主状态。

## 卸载

1. 从 profile 的 `package.json` 删掉 `dependencies` 与 `dsh.profile.bundles` 两处的 `dsh-anime-denoise`；
2. 删 `node_modules/dsh-anime-denoise`（若是 Junction 只删重解析点，别删源目录）；
3. 重启宿主。

权重缓存（`~/.cache/gpt-anime-denoise`）与已产出成品不会自动删。

---

## 许可证与致谢

MIT。插件本体见仓库根目录的 [LICENSE](LICENSE)。

`skills/gpt-anime-denoise/` 是上游 [gpt-anime-denoise](https://github.com/CXP-2024/gpt-anime-denoise) 的副本（MIT, Copyright (c) 2026 CXP-2024），
其 [LICENSE](skills/gpt-anime-denoise/LICENSE) 随目录保留。去噪算法、权重管理与图形界面均来自上游，本仓库只负责把它接成 DeepSeek Harness 插件。
