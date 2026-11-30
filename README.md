# dsh-anime-denoise

ESRGAN/CUGAN 缩 60% + L0 平滑，去 GPT 二次元图的鱼鳞纹。

本插件把 [gpt-anime-denoise](https://github.com/CXP-2024/gpt-anime-denoise) 这个外部技能包接成 DeepSeek Harness 插件：技能随插件注册、去噪策略自动注入，另外提供一个 `anime_denoise` 工具，模型可以直接调，不用再自己拼 `python ...\denoise.py` 命令。

## 它解决什么

GPT 的图片模型（gpt-image 系列、ChatGPT、Codex 的 image_gen）在二次元 / 番剧 / 插画风格里会留一层细密的鱼鳞纹。原尺寸人眼勉强看得出，放大或做频谱分析反而测不出来，所以「看着没事」不能作为跳过处理理由。这个插件封装的方案是：ESRGAN（或 CUGAN / APISR）先缩到 60% 再上采样回原尺寸，然后做 L0 平滑；默认参数 `esrgan60_l0` + `l0=0.001`。输出与原图同尺寸，不做扩散重绘。

## 目录结构

```
dsh-anime-denoise/
├── lib/index.js               插件本体：技能注册 / 策略注入 / 工具 / 状态接口
├── skills/gpt-anime-denoise/  原技能包（SKILL.md、denoise.py、denoise_app.py、setup_env.py、README、LICENSE、app/）
├── cordis.patch.yml           bundle 补丁层：一行 insert
├── package.json
├── test.mjs                   自检（假 ctx，不启动宿主、不 spawn python）
├── README.md
├── LICENSE                    插件本体的 MIT 许可（技能目录另有上游 LICENSE）
└── .gitignore
```

技能包里的 `denoise.py`、`README.md`、`LICENSE` 等与上游逐字节一致（只改了 `SKILL.md` 的用法段与描述，补上 DSH 工具优先的说明和本机现状）。

## 安装

安装就是把插件挂进某个 profile，靠 `link:` 指向本目录，再在 profile 的 bundle 列表里启用一次。桌面端的 `desktop` profile 由 Electron 管理，不能用 `dsh plugin add` 改；`web` / `dsh-tui` 这类 profile 可以用 `dsh plugin --profile <profile> add link:<插件目录>`，等价于下面两处手工写入。

装进某个 profile 需要两处同时写，缺一处就会「装了但不生效」：

1. `~/.dsh/profiles/<profile>/package.json` 的 `dependencies` 加 `"dsh-anime-denoise": "link:<插件目录绝对路径>"`；
2. 同一文件的 `dsh.profile.bundles` 数组加 `"dsh-anime-denoise"`。

然后 `node_modules/dsh-anime-denoise` 要么是真的目录，要么是 Junction（`New-Item -ItemType Junction`）。改完重启 DeepSeek Harness；如果只是重新启停插件，宿主侧加载器会走 `plugin_manager` 的热重载。

> Windows 上不要用 PowerShell 的 `ConvertTo-Json | Set-Content` 改 profile 的 `package.json`：它会写 UTF-8 BOM，桌面端 `JSON.parse` 直接崩。

## 配置项（都在 `cordis.patch.yml` 的 `config` 块里，全部可省略）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `skills` | `true` | 是否把 `skills/gpt-anime-denoise` 注册进宿主技能目录 |
| `tool` | `true` | 是否注册 `anime_denoise` 工具 |
| `bootstrap` | `true` | 是否注入 `systemPrompt` 策略段（`anime-denoise:policy`） |
| `bootstrapOrder` | `12` | 策略段的排序位，越小越靠前 |
| `pythonPath` | 空 | 指定解释器绝对路径；空则按 `DENOISE_PYTHON` → `python` → `py -3` 找，并逐个验证 `import torch, spandrel` |
| `modelsDir` | `~/.cache/gpt-anime-denoise` | 权重缓存目录 |
| `outDir` | `Pictures\AI绘图\denoise` | 成品落点。Windows 上优先用 D 盘当前用户的 `Pictures\AI绘图\denoise`，该目录不在时退回 `%USERPROFILE%\Pictures\AI绘图\denoise`；显式写 `""` 退回旧行为（在每张图旁边建 `<原名>_denoise` 文件夹） |
| `device` | 空（脚本自选） | `cuda` / `cpu` / `mps` |
| `timeoutMs` | `600000` | 单次去噪超时，范围 30s–1h |

## 工具 `anime_denoise`

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `images` | `string[]`（必填） | 图片或文件夹路径，可多个；绝对路径最稳 |
| `method` | `string` | `esrgan60_l0`（默认）/ `esrgan60` / `cugan60_l0` / `cugan60` / `apisr` / `l0_0.001` / `l0_0.0005` |
| `l0` | `number` | L0 强度，默认 `0.001`，`0` 跳过 L0；纹理残留 `0.0015–0.002`，细节被抹平 `0.0005–0.0007` |
| `all` | `boolean` | 额外产出 7 种候选 + `<文件名>_sheet.png` 原尺寸并排图 |
| `outDir` | `string` | 输出目录；不给就是插件默认的 `Pictures\AI绘图\denoise`；传 `""` 退回旧行为 |
| `device` | `string` | `auto`（默认）/ `cuda` / `cpu` / `mps` |
| `modelsDir` | `string` | 覆盖权重缓存目录 |

返回 `{ ok, method, l0, device, python, elapsedMs, outputs: [{ input, outDir, files[] }], stdoutTail }`。工具并发安全标记为 `false`，同一时刻只跑一个（GPU 显存和 CPU 都不适合并行）。

成品默认落在 `Pictures\AI绘图\denoise`（Windows 上优先 `D:\<当前用户名>\Pictures\AI绘图\denoise`，该目录不在时用 `%USERPROFILE%\Pictures\AI绘图\denoise`），文件名是 `原名_方法.png`（例 `…-04-丰富版_esrgan60_l0.png`），`all:true` 时另出 `原名_sheet.png`；这些文件名都由 `denoise.py` 生成，插件不改名、不搬原图，原图与成品靠方法后缀配对。同一轮里若有两张不同目录的同名图（都叫 `photo.png`），成品会撞同一个文件名，工具会直接报错，要求改名或分两轮跑。

## 状态接口

```
GET /api/anime-denoise/state
```

回 `{ ok, plugin, version, skills, skillDir, tool, bootstrap, python, pythonOk, pythonError, device, outDir, modelsDir, models }`。用它确认插件到底加载没、python 找没找到、权重缓存里有什么。

## 依赖与模型

- Python 侧：`torch>=2.1`、`spandrel>=0.4`、`numpy`、`pillow`、`psutil`（见技能目录 `requirements.txt`）。缺依赖时跑技能目录的 `setup_env.py`。
- 默认方案需要 `RealESRGAN_x4plus_anime_6B.pth`（约 18MB），首次运行会下载到 `modelsDir`，有 SHA-256 校验。
- `cugan60*`、`apisr` 首次需要联网下权重；断网时用默认方案。
- 图形界面（`denoise_app.py`）仍可用，命令行没有「预缩比例」开关（60% 写死）。

## 卸载

1. 从 profile 的 `package.json` 里删掉 `dependencies` 与 `dsh.profile.bundles` 两处的 `dsh-anime-denoise`；
2. 删 `node_modules/dsh-anime-denoise`（若是 Junction 只删重解析点，别删源目录）；
3. 重启宿主。插件缓存目录（`~/.cache/gpt-anime-denoise`）与已产出的成品（`AI绘图\denoise`，或旧行为下的 `*_denoise` 目录）都不会自动删。

## 自检

```bash
node test.mjs
```

覆盖 frontmatter 解析、参数拼装、输出目录推导、配置归一化，以及用假 `ctx` 走一遍 `apply()` 验证三块注册的数量与字段；不 spawn python，也不改宿主状态。

## 许可证

MIT。插件本体的许可见仓库根目录的 [LICENSE](LICENSE)；`skills/gpt-anime-denoise/` 是上游 [gpt-anime-denoise](https://github.com/CXP-2024/gpt-anime-denoise) 的副本（MIT，Copyright (c) 2026 CXP-2024），其 [LICENSE](skills/gpt-anime-denoise/LICENSE) 随目录保留。
