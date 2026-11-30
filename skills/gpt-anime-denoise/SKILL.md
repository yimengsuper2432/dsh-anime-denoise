---
name: gpt-anime-denoise
description: Remove the fish-scale (鱼鳞纹) noise that GPT image models (gpt-image-2/2.5/2.6, ChatGPT, Codex image_gen) leave in anime, illustration and TV-anime style images. Use after generating or receiving any GPT-made anime image that will be delivered, or when the user mentions 鱼鳞纹, 鳞片噪点, GPT 图噪点, fish-scale artifacts, or cleaning GPT anime images. In DeepSeek Harness prefer the anime_denoise tool; the shell commands further down are the fallback when that tool is unavailable.
---

# GPT 二次元图去鱼鳞纹

GPT 生图在二次元 / 番剧画风里会留下细密的鱼鳞状纹理。人眼在原尺寸下能看出来，但放大、高通滤波和频谱分析都不容易检测到——**不要自己判断"这张图没有噪点"**，每张要交付的 GPT 二次元图都跑一遍。

## 在 DeepSeek Harness 里怎么用

优先调工具 `anime_denoise`（它跑的就是本目录的 `denoise.py`）：

```text
anime_denoise { images: ["D:\\pics\\a.png"] }                    # 默认：ESRGAN 缩 60% + L0 0.001
anime_denoise { images: ["D:\\pics"], all: true }                 # 整目录，7 种候选 + 每张 <名>_sheet.png
anime_denoise { images: ["D:\\pics\\a.png"], l0: 0.002 }          # 纹理残留：加强 L0
anime_denoise { images: ["D:\\pics\\a.png"], method: "cugan60_l0", outDir: "D:\\out" }
```

- `images` 给绝对路径最稳；也可以传文件夹（处理里面所有图片）。相对路径按宿主给出的话题工作目录解析。
- 默认输出到插件配置的 `outDir`（Windows 上优先 D 盘当前用户的 `Pictures\AI绘图\denoise`，该目录不在时用 `%USERPROFILE%\Pictures\AI绘图\denoise`；和 AI 绘图放一起、不再在图片旁边建文件夹），文件名 `<原名>_<方法>.png`，尺寸与输入一致；原图不动，成品靠方法后缀和原图配对。
- 工具报「找不到能跑去噪脚本的 Python」时，把解释器绝对路径写进插件配置 `pythonPath`，或设环境变量 `DENOISE_PYTHON`。

### 兜底：工具不可用时直接跑脚本

下面是本技能所在的 Base directory；Windows 路径带中文/空格要整段加引号：

```powershell
$py = "C:\path\to\python.exe"
$script = "<Base directory>\denoise.py"
& $py $script "D:\pics\a.png" --method esrgan60_l0 --l0 0.001
& $py $script "D:\pics\a.png" --all
& $py $script "D:\pics" --out "D:\out" --device cuda
```

命令行参数：`--out`、`--all`、`--method`、`--l0`（0 跳过 L0）、`--models`、`--device cuda|mps|cpu`。命令行不加 `--out` 时脚本会在图片旁边建 `<原名>_denoise` 子目录；要和工具一样落到成品目录，自己加 `--out "D:\out\denoise"`。

## 本机现状（Windows 桌面）

- 解释器在 `%LOCALAPPDATA%\Programs\Python\Python312\python.exe`（3.12），torch / spandrel / numpy / pillow / psutil 已就绪，CUDA 可用；只有 `import torch, spandrel` 失败时才需要 `python setup_env.py`。
- 模型缓存在 `%USERPROFILE%\.cache\gpt-anime-denoise`：`RealESRGAN_x4plus_anime_6B.pth` 已有，默认方案可离线跑。
- `cugan60*`、`apisr` 首次要联网下载权重；网络不稳就直接用默认 `esrgan60_l0`。
- 图形界面（可选）：`python denoise_app.py` 在本机起网页版。命令行**没有**「预缩比例」开关（60% 写死），要改预缩只能用 GUI。
- 排障：`GET http://127.0.0.1:<当前 DSH Web 端口>/api/anime-denoise/state` 会回 python 是否可用、成品落点 `outDir`、模型缓存列表、技能是否就位。

## 交付规则

1. 默认交付 `esrgan60_l0`。
2. 用户想自己挑时传 `all: true`（或 `--all`），把 `<文件名>_sheet.png`（原尺寸并排）发给用户；**给原尺寸并排图，不要发放大的局部**，放大后反而看不出差别。
3. 不要改用扩散重绘、ControlNet、导向/双边滤波来去噪：会重画眼睛或把画面抹糊（见 README「试过但效果不好的方法」）。
4. 写实照片风格的图也交付默认的 `esrgan60_l0`。RealESRGAN_x4plus、realesr-general-x4v3、SCUNet、DRUNet 都测过，效果都不如默认（见 README「写实风格的图」），不要再换成这些模型。
5. 细节密集（发丝、蕾丝、金属反光多）的图跑两轮：拿第一轮结果再跑一次，第二轮把 `l0` 提到 `0.002`。命令行改不了 60% 预缩，别照搬 GUI 的「预缩 50%」说法。