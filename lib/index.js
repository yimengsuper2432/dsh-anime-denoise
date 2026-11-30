/**
 * dsh-anime-denoise —— 把 gpt-anime-denoise 这个外部技能包接成 DeepSeek Harness 插件。
 *
 * 随插件带四块能力：
 *   1. skills.register          把 skills/gpt-anime-denoise 注册成宿主技能（技能目录随插件走）
 *   2. systemPrompt.section     注入一小段策略，告诉模型什么时候该去噪、不许用什么替代方案
 *   3. tools.register           工具 anime_denoise，直接调本包里的 denoise.py
 *   4. GET /api/anime-denoise/state  本机排障：python 是否可用、模型缓存、技能是否就位
 *
 * 配置（都可省略）：skills / tool / bootstrap / bootstrapOrder / pythonPath / modelsDir / device / timeoutMs
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const name = 'anime-denoise'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = path.dirname(HERE)
const SKILLS_DIR = path.join(PACKAGE_ROOT, 'skills')
const SKILL_NAME = 'gpt-anime-denoise'
/** 宿主 dsh-skill 的校验规则：/^[a-z0-9]+(?:-[a-z0-9]+)*$/ */
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SCRIPT_NAME = 'denoise.py'
const API_PREFIX = '/api/anime-denoise'
const DEFAULT_MODELS_DIR = path.join(process.env.USERPROFILE || process.env.HOME || '.', '.cache', 'gpt-anime-denoise')
/** 成品统一落点：和 AI 绘图放同一个根目录下的 denoise\，不在图片旁边新建文件夹。 */
export const DEFAULT_OUT_DIR = resolveDefaultOutDir()
const METHODS = ['esrgan60_l0', 'esrgan60', 'cugan60_l0', 'cugan60', 'apisr', 'l0_0.001', 'l0_0.0005']
const DEFAULT_METHOD = 'esrgan60_l0'
const DEFAULT_L0 = 0.001
const DEVICES = ['auto', 'cuda', 'cpu', 'mps']

/** 默认成品目录：Windows 上优先 D 盘当前用户的 Pictures\AI绘图\denoise，该目录不在时退回本机 Pictures。 */
function resolveDefaultOutDir() {
  const user = path.basename(os.homedir())
  const onDDrive = path.join('D:\\', user, 'Pictures', 'AI绘图', 'denoise')
  try {
    if (fs.existsSync(path.dirname(onDDrive))) return onDDrive
  } catch {
    /* 盘符读不到就退回本机 Pictures */
  }
  return path.join(os.homedir(), 'Pictures', 'AI绘图', 'denoise')
}

const POLICY_TEXT = [
  '【GPT 二次元图去鱼鳞纹】本机装了 gpt-anime-denoise 技能，并注册了工具 anime_denoise。',
  '1) GPT 生成的二次元 / 番剧 / 插画图，只要是要交付的成品，就先去噪再给用户；不要自己判断「这张图没有噪点」——鱼鳞纹在原尺寸下都未必看得出，放大和滤波也测不出来。',
  '2) 优先调 anime_denoise（images 传绝对路径或文件夹）。用户想自己挑就 all:true 出全部 7 种候选，再把 <文件名>_sheet.png（原尺寸并排）给他看；不要发放大的局部。',
  '3) 默认 method esrgan60_l0、l0 0.001。纹理残留把 l0 调到 0.0015–0.002；淡阴影 / 腮红被抹平就调到 0.0005–0.0007。',
  '4) 不许改用扩散重绘、ControlNet、导向滤波或双边滤波；写实照片也用默认方案。',
  '5) 细节密集的图跑两轮：拿第一轮结果再跑一次，第二轮 l0 提到 0.002。命令行不能改 60% 预缩（那是 GUI 的选项）。输出与原图同尺寸，默认落在插件配置的成品目录（Pictures\\AI绘图\\denoise），文件名是原名加方法后缀。',
].join('\n')

const TOOL_DESCRIPTION = [
  '去掉 GPT 生图在二次元 / 插画 / 番剧画风里留下的鱼鳞纹（fish-scale）噪点：ESRGAN 或 CUGAN 缩 60% 再上采样回原尺寸，然后做 L0 平滑，输出与原图等尺寸的 PNG。',
  '用于：gpt-image / ChatGPT / Codex 生成的二次元图交付前清理；用户提到鱼鳞纹、鳞片噪点、GPT 图噪点。默认 esrgan60_l0（l0 0.001）。',
  '用户想挑效果时传 all:true，会额外产出 7 种候选和 <文件名>_sheet.png 原尺寸并排对比图（给这个，不要放大局部）。',
  '输入可以是图片文件或文件夹（绝对路径最稳，也可给相对 exec 会话 cwd 的路径），可一次多个；成品默认写到插件配置的 outDir（Pictures\\AI绘图\\denoise，不在原图旁边建文件夹），文件名 <原名>_<方法>.png，靠后缀和原图配对。',
  'CPU 也能跑但慢；cugan* / apisr 首次要联网下模型，默认 esrgan60_l0 有本地缓存可离线。',
].join('')

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    images: {
      type: 'array',
      minItems: 1,
      items: { type: 'string', description: '图片或文件夹的路径' },
      description: '要处理的图片或文件夹，可一次传多个；绝对路径最稳，相对路径按宿主给出的话题工作目录解析。',
    },
    method: {
      type: 'string',
      enum: METHODS,
      default: DEFAULT_METHOD,
      description:
        '去噪方案。esrgan60_l0（默认，最稳）、esrgan60、cugan60_l0、cugan60、apisr、l0_0.001（只做 L0）、l0_0.0005。',
    },
    l0: {
      type: 'number',
      minimum: 0,
      maximum: 0.01,
      default: DEFAULT_L0,
      description:
        'L0 平滑强度，0 表示跳过 L0。默认 0.001；纹理残留调大到 0.0015–0.002，细节被抹平调小到 0.0005–0.0007。',
    },
    all: {
      type: 'boolean',
      default: false,
      description: '额外产出全部 7 种候选，并写一张 <文件名>_sheet.png 原尺寸并排对比图。',
    },
    outDir: {
      type: 'string',
      description: '输出目录；不给就用插件默认的 Pictures\\AI绘图\\denoise，传空字符串则退回旧行为（在每张图旁边建 <原名>_denoise 文件夹）。',
    },
    device: {
      type: 'string',
      enum: DEVICES,
      default: 'auto',
      description: '计算设备；auto 交给脚本自己选（NVIDIA 用 cuda、Apple 芯片用 mps、其余 cpu）。',
    },
    modelsDir: {
      type: 'string',
      description: '模型缓存目录；默认 ~/.cache/gpt-anime-denoise。',
    },
  },
  required: ['images'],
}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    method: { type: 'string' },
    l0: { type: 'number' },
    device: { type: 'string' },
    python: { type: 'string' },
    elapsedMs: { type: 'number' },
    outputs: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          input: { type: 'string' },
          outDir: { type: 'string' },
          files: { type: 'array', items: { type: 'string' } },
        },
        required: ['input', 'outDir', 'files'],
      },
    },
    stdoutTail: { type: 'string' },
  },
  required: ['ok', 'method', 'l0', 'device', 'python', 'elapsedMs', 'outputs', 'stdoutTail'],
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function messageOf(error) {
  return String(error?.message ?? error)
}

/**
 * 宿主 logger 的形状不固定（函数 / 带 info() 的对象 / 带 log(level, text)），
 * 这里统一成「可调用 + 带方法名」的一个函数：log('warn', x) 和 log.warn(x) 都行。
 */
function makeLogger(ctx, name2) {
  const logger = ctx?.logger
  const prefix = `[${name2}]`
  const emit = (level, text) => {
    try {
      if (typeof logger === 'function') return logger(level, `${prefix} ${text}`)
      const fn = logger && typeof logger[level] === 'function' ? logger[level].bind(logger) : console[level]?.bind(console)
      if (fn) return fn(`${prefix} ${text}`)
    } catch {
      /* 日志坏掉不影响功能 */
    }
    return undefined
  }
  const log = (level, text) => emit(level, text)
  log.info = (text) => emit('info', text)
  log.warn = (text) => emit('warn', text)
  log.error = (text) => emit('error', text)
  log.debug = (text) => emit('debug', text)
  return log
}

/**
 * 取宿主服务：inject 回调给的 scope 上通常直接挂着服务（scope.skills），
 * 兜底再试 scope.get(name) / ctx.get(name)，都不行就只记一条警告。
 */
function withService(ctx, serviceName, callback, log) {
  const resolve = (scope) => {
    if (!scope) return undefined
    const direct = scope[serviceName]
    if (direct) return direct
    if (typeof scope.get === 'function') {
      const viaGet = scope.get(serviceName)
      if (viaGet) return viaGet
    }
    return undefined
  }
  if (typeof ctx?.inject === 'function') {
    try {
      ctx.inject([serviceName], (scope) => {
        const resolvedScope = scope ?? ctx
        const service = resolve(resolvedScope) ?? resolve(ctx)
        if (!service) {
          log('warn', `注入 ${serviceName} 后拿不到服务实例，相关功能不会启用`)
          return
        }
        callback(service, resolvedScope)
      })
      return
    } catch (error) {
      log('warn', `注入 ${serviceName} 失败：${messageOf(error)}`)
    }
  }
  const service = resolve(ctx)
  if (service) {
    callback(service, ctx)
    return
  }
  log('warn', `宿主没给 ${serviceName} 服务，相关功能不会启用`)
}

function jsonResponse(res, payload, statusCode = 200) {
  const body = JSON.stringify(payload ?? null)
  res.statusCode = statusCode
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(body)
}

function packageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))
    return typeof pkg.version === 'string' ? pkg.version : ''
  } catch {
    return ''
  }
}

/* ------------------------------------------------------------------ */
/* 技能：随插件走的 SKILL.md                                            */
/* ------------------------------------------------------------------ */

/**
 * 解析 SKILL.md 的 frontmatter。只认 key: value 的单行形式；description 里带
 * 冒号、逗号、中文都没问题。返回 { name, description, content } 或 null。
 */
export function parseSkill(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source)
  if (!match) return null
  const fields = {}
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trim())
    if (pair) fields[pair[1]] = pair[2].trim()
  }
  const skillName = typeof fields.name === 'string' ? fields.name.trim() : ''
  const description = typeof fields.description === 'string' ? fields.description.trim() : ''
  if (!skillName || !description) return null
  if (!SKILL_NAME_RE.test(skillName)) return null
  return { name: skillName, description, content: match[2].trim() }
}

/** 扫描 skills/ 下每个带 SKILL.md 的目录，返回可注册的技能定义。 */
export function loadSkills(root = SKILLS_DIR) {
  let entries = []
  try {
    entries = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  } catch {
    return []
  }
  const skills = []
  for (const entry of entries) {
    const dir = path.join(root, entry.name)
    const file = path.join(dir, 'SKILL.md')
    if (!fs.existsSync(file)) continue
    let parsed = null
    try {
      parsed = parseSkill(fs.readFileSync(file, 'utf8'))
    } catch {
      parsed = null
    }
    if (!parsed) continue
    skills.push({
      ...parsed,
      source: name,
      path: file,
      resourceBase: { kind: 'directory', path: dir },
    })
  }
  return skills
}

function registerSkills(ctx, log) {
  const skills = loadSkills()
  if (skills.length === 0) {
    log('warn', `没找到可注册的技能：${SKILLS_DIR} 下没有带 SKILL.md 的目录`)
    return
  }
  let registered = false
  withService(
    ctx,
    'skills',
    (registry) => {
      if (registered) return
      if (!registry || typeof registry.register !== 'function') {
        log('warn', '宿主给的 skills 服务没有 register()，技能不会出现在目录里')
        return
      }
      for (const skill of skills) {
        try {
          registry.register(skill)
        } catch (error) {
          log('warn', `注册技能 ${skill.name} 失败：${messageOf(error)}`)
        }
      }
      registered = true
      log('info', `已注册技能：${skills.map((item) => item.name).join(', ')}`)
    },
    log,
  )
}

function registerBootstrap(ctx, cfg, log) {
  let registered = false
  withService(
    ctx,
    'systemPrompt',
    (service) => {
      if (registered) return
      if (!service || typeof service.section !== 'function') {
        log('warn', '宿主没给 systemPrompt 服务，去噪策略不会注入')
        return
      }
      try {
        service.section({ name: 'anime-denoise:policy', order: cfg.bootstrapOrder, text: POLICY_TEXT })
        registered = true
        log('info', '已注册 systemPrompt 段落：anime-denoise 去噪策略')
      } catch (error) {
        log('warn', `注册 systemPrompt 段落失败：${messageOf(error)}`)
      }
    },
    log,
  )
}

/* ------------------------------------------------------------------ */
/* Python：找解释器、跑子进程                                            */
/* ------------------------------------------------------------------ */

const probeCache = new Map()

/** 候选解释器，按优先级：config.pythonPath → DENOISE_PYTHON → python → py -3 */
export function pythonCandidates(cfg = {}) {
  const list = []
  const add = (cmd, prefix = []) => {
    const value = typeof cmd === 'string' ? cmd.trim() : ''
    if (!value) return
    const key = [value, ...prefix].join(' ')
    if (list.some((item) => item.key === key)) return
    list.push({ key, cmd: value, prefix })
  }
  add(cfg.pythonPath)
  add(process.env.DENOISE_PYTHON)
  add('python')
  add('py', ['-3'])
  return list
}

export function runProcess(cmd, args, options = {}) {
  const { timeoutMs = 0, signal, cwd } = options || {}
  return new Promise((resolve) => {
    let settled = false
    let timedOut = false
    let child
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    try {
      child = spawn(cmd, args, {
        cwd,
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      })
    } catch (error) {
      finish({ code: -1, stdout: '', stderr: messageOf(error), timedOut: false, spawnError: true })
      return
    }
    let stdout = ''
    let stderr = ''
    const append = (current, chunk) => (current + chunk).slice(-16000)
    child.stdout?.on('data', (chunk) => {
      stdout = append(stdout, chunk.toString('utf8'))
    })
    child.stderr?.on('data', (chunk) => {
      stderr = append(stderr, chunk.toString('utf8'))
    })
    const kill = () => {
      try {
        child.kill()
      } catch {
        /* 已经退出 */
      }
    }
    let timer = null
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        kill()
      }, timeoutMs)
      if (typeof timer?.unref === 'function') timer.unref()
    }
    const onAbort = () => kill()
    signal?.addEventListener?.('abort', onAbort)
    child.on('error', (error) => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      finish({ code: -1, stdout, stderr: stderr + messageOf(error), timedOut, spawnError: true })
    })
    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      finish({ code: typeof code === 'number' ? code : 0, stdout, stderr, timedOut })
    })
  })
}

async function probePython(candidate) {
  const cached = probeCache.get(candidate.key)
  if (cached) return cached
  const probe = ['-c', 'import sys, torch, spandrel; print(sys.version.split()[0], torch.__version__, spandrel.__version__)']
  const result = await runProcess(candidate.cmd, [...candidate.prefix, ...probe], { timeoutMs: 180000 })
  const value = result.code === 0
    ? {
        ok: true,
        cmd: candidate.cmd,
        prefix: candidate.prefix,
        version: (result.stdout.trim().split(/\r?\n/).pop() || '').trim(),
        error: '',
      }
    : {
        ok: false,
        cmd: candidate.cmd,
        prefix: candidate.prefix,
        version: '',
        error: `${result.stderr || result.stdout || `exit ${result.code}`}`.trim().slice(-600),
      }
  probeCache.set(candidate.key, value)
  return value
}

/** 找到第一个真的 import 得动 torch + spandrel 的解释器。 */
export async function resolvePython(cfg = {}) {
  const tried = []
  for (const candidate of pythonCandidates(cfg)) {
    const result = await probePython(candidate)
    if (result.ok) return result
    tried.push(`- ${candidate.key}：${result.error.split(/\r?\n/).filter(Boolean).pop() || '不可用'}`)
  }
  throw new Error(
    [
      '找不到能跑去噪脚本的 Python（需要 torch 和 spandrel）。试过：',
      ...tried,
      '把解释器的绝对路径写进插件配置 pythonPath，或设环境变量 DENOISE_PYTHON 再重试。',
    ].join('\n'),
  )
}

/* ------------------------------------------------------------------ */
/* 命令行参数拼装 + 输出解析                                             */
/* ------------------------------------------------------------------ */

/** 纯函数：给输入和选项，拼出 denoise.py 的参数数组（不含解释器与脚本路径）。 */
export function buildArgs(inputs, options = {}) {
  const method = METHODS.includes(options.method) ? options.method : DEFAULT_METHOD
  const l0 = Number.isFinite(options.l0) && options.l0 >= 0 ? options.l0 : DEFAULT_L0
  const args = [...inputs, '--method', method, '--l0', String(l0)]
  const device = typeof options.device === 'string' ? options.device.trim() : ''
  if (device && device !== 'auto') args.push('--device', device)
  if (options.all === true) args.push('--all')
  if (typeof options.outDir === 'string' && options.outDir) args.push('--out', options.outDir)
  if (typeof options.modelsDir === 'string' && options.modelsDir) args.push('--models', options.modelsDir)
  return args
}

/** 旧行为（outDir 为空时）：<图片目录>/<文件名>_denoise；插件默认已改成 AI绘图\denoise\。 */
export function defaultOutDir(input) {
  const resolved = path.resolve(input)
  return path.join(path.dirname(resolved), `${path.basename(resolved, path.extname(resolved))}_denoise`)
}

/** 列目录里的 png（不存在就返回空数组）。 */
export function listPngs(dir) {
  try {
    return fs
      .readdirSync(dir)
      .filter((file) => file.toLowerCase().endsWith('.png'))
      .sort()
  } catch {
    return []
  }
}

function mtimeOf(file) {
  try {
    return fs.statSync(file).mtimeMs
  } catch {
    return -1
  }
}

/** 跑之前给输出目录拍一张「文件 -> mtime」快照，跑完只报新增或被改写的 png。 */
export function snapshotPngs(dir) {
  const snapshot = new Map()
  if (!dir) return snapshot
  for (const file of listPngs(dir)) {
    const absolute = path.join(dir, file)
    snapshot.set(absolute, mtimeOf(absolute))
  }
  return snapshot
}

/**
 * 从 stdout 的「<输入> -> <输出目录>」行里取输出目录，再列出目录里的 png。
 * 文件输入只收以 <文件名>_ 开头的 png；共享输出目录里再用运行前快照过滤，
 * 避免把上一轮留下的同前缀文件也算成本次产物。
 */
export function parseOutputs(stdout, inputs, log = () => {}, options = {}) {
  const mapping = new Map()
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const matched = /^(.*?) -> (.*)$/.exec(line.trim())
    if (matched) mapping.set(matched[1].trim(), matched[2].trim())
  }
  const sharedOutDir = typeof options.outDir === 'string' && options.outDir ? path.resolve(options.outDir) : ''
  const before = options.before instanceof Map ? options.before : null
  return inputs.map((input) => {
    const absolute = path.resolve(input)
    let isDir = false
    try {
      isDir = fs.statSync(absolute).isDirectory()
    } catch {
      isDir = false
    }
    const outDir = mapping.get(input) ?? mapping.get(absolute) ?? (isDir ? absolute : defaultOutDir(absolute))
    const stem = path.basename(absolute, path.extname(absolute))
    let files = []
    if (!fs.existsSync(outDir)) {
      log('warn', `读不到输出目录：${outDir}`)
    } else {
      files = listPngs(outDir)
        .filter((file) => (isDir ? true : file.startsWith(`${stem}_`)))
        .map((file) => path.join(outDir, file))
        .filter((file) => {
          if (!before || path.resolve(outDir) !== sharedOutDir) return true
          const seen = before.get(file)
          return seen === undefined || seen !== mtimeOf(file)
        })
    }
    return { input: absolute, outDir, files }
  })
}

/** 需要预建的输出目录：显式 outDir 就一个；否则每个文件输入的默认 <stem>_denoise。 */
export function outputTargets(inputs, outDir = '') {
  if (outDir) return [outDir]
  const targets = []
  for (const input of inputs) {
    try {
      if (fs.statSync(input).isFile()) targets.push(defaultOutDir(input))
    } catch {
      /* 不存在就让脚本去报错 */
    }
  }
  return [...new Set(targets)]
}

export function formatResult(value) {
  const lines = [
    `去噪完成：${value.method}（l0=${value.l0}，device=${value.device}，${value.python}，${(value.elapsedMs / 1000).toFixed(1)}s）`,
  ]
  for (const item of value.outputs) {
    lines.push(`- 输入 ${item.input}`)
    if (item.files.length === 0) {
      lines.push(`  输出目录 ${item.outDir}（没发现 png，检查脚本输出）`)
      continue
    }
    lines.push(`  输出 ${item.outDir}`)
    for (const file of item.files) lines.push(`  · ${file}`)
  }
  return lines.join('\n')
}

/* ------------------------------------------------------------------ */
/* 工具：anime_denoise                                                  */
/* ------------------------------------------------------------------ */

function firstSkill() {
  const skills = loadSkills()
  return skills.find((skill) => skill.name === SKILL_NAME) ?? skills[0] ?? null
}

export async function executeDenoise(args, cfg, exec, log = () => {}) {
  const startedAt = Date.now()
  const rawImages = Array.isArray(args?.images) ? args.images : typeof args?.images === 'string' ? [args.images] : []
  const images = rawImages
    .filter((value) => typeof value === 'string' && value.trim() !== '')
    .map((value) => value.trim())
  if (images.length === 0) throw new Error('images 至少要给一个图片或文件夹路径')
  const cwd = exec?.agent?.session?.cwd ?? process.cwd()
  const inputs = images.map((value) => (path.isAbsolute(value) ? value : path.resolve(cwd, value)))
  for (const input of inputs) {
    if (!fs.existsSync(input)) throw new Error(`路径不存在：${input}`)
  }

  const skill = firstSkill()
  if (!skill) throw new Error(`插件里的技能目录坏了：${SKILLS_DIR} 下找不到带 SKILL.md 的技能`)
  const script = path.join(path.dirname(skill.path), SCRIPT_NAME)
  if (!fs.existsSync(script)) throw new Error(`插件缺脚本：${script}`)

  const method = METHODS.includes(args?.method) ? args.method : DEFAULT_METHOD
  const l0 = typeof args?.l0 === 'number' && Number.isFinite(args.l0) && args.l0 >= 0 ? args.l0 : DEFAULT_L0
  const requestedDevice = typeof args?.device === 'string' ? args.device.trim() : ''
  const device = DEVICES.includes(requestedDevice) && requestedDevice !== 'auto' ? requestedDevice : cfg.device
  // outDir 优先级：工具参数（显式传空串 = 退回旧行为）> 插件配置 > 空（脚本自己建 <原名>_denoise）
  const rawOutDir = typeof args?.outDir === 'string' ? args.outDir.trim() : null
  const outDir =
    rawOutDir !== null
      ? rawOutDir
        ? path.resolve(cwd, rawOutDir)
        : ''
      : cfg.outDir
        ? path.resolve(cwd, cfg.outDir)
        : ''
  // 共享的扁平输出目录里，不同子目录下的同名图会写成同一个文件；先拦下，别让成品互相覆盖。
  if (outDir) {
    const claimed = new Map()
    for (const input of inputs) {
      let isFile = false
      try {
        isFile = fs.statSync(input).isFile()
      } catch {
        isFile = false
      }
      if (!isFile) continue
      const stem = path.basename(input, path.extname(input))
      const target = path.resolve(path.join(outDir, `${stem}_${method}.png`))
      if (claimed.has(target)) {
        throw new Error(
          `两张图会写成同一个成品：${claimed.get(target)} 和 ${input}。改名其中一张，或分两轮跑（各自指定 outDir）。`,
        )
      }
      claimed.set(target, input)
    }
  }
  const modelsDir = typeof args?.modelsDir === 'string' && args.modelsDir.trim()
    ? path.resolve(cwd, args.modelsDir.trim())
    : cfg.modelsDir
  const all = args?.all === true

  const python = await resolvePython(cfg)
  const cliArgs = buildArgs(inputs, { method, l0, all, outDir, modelsDir, device })
  // 先把输出目录建好。脚本自己也会 mkdir，但子进程的 mkdir 偶发会被沙箱/杀软吃掉，
  // 目录已存在时它的 save 就能过；建不出来就照常让脚本跑，报错里能看到真实原因。
  for (const dir of outputTargets(inputs, outDir)) {
    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch (error) {
      log('warn', `建输出目录失败：${dir}：${messageOf(error)}`)
    }
  }
  log('info', `开始去噪：${inputs.length} 个输入，method=${method} l0=${l0} device=${device || '(脚本自选)'} out=${outDir || '(脚本默认)'}`)
  // 共享输出目录里会有历次成品，先拍快照，跑完只认新增/被改写的文件。
  const before = outDir ? snapshotPngs(outDir) : null
  const result = await runProcess(python.cmd, [...python.prefix, script, ...cliArgs], {
    timeoutMs: cfg.timeoutMs,
    signal: exec?.signal,
    cwd: path.dirname(script),
  })
  const elapsedMs = Date.now() - startedAt
  const outputs = parseOutputs(result.stdout, inputs, log, { outDir, before })
  const wrote = outputs.reduce((sum, item) => sum + item.files.length, 0)
  if (result.timedOut) {
    throw new Error(`去噪超时（超过 ${cfg.timeoutMs}ms），已杀掉进程。可以调大插件配置 timeoutMs，或先用 all:false + 单张图。`)
  }
  if (result.code !== 0 || wrote === 0) {
    const tail = [result.stderr, result.stdout].filter(Boolean).join('\n').trim().slice(-1500)
    throw new Error(`去噪失败（exit ${result.code}）。\n${tail || '脚本没有任何输出'}`)
  }
  return {
    ok: true,
    method,
    l0,
    device: device || 'auto',
    python: [python.cmd, ...python.prefix].join(' ').trim(),
    elapsedMs,
    outputs,
    stdoutTail: result.stdout.trim().slice(-1200),
  }
}

function registerTool(ctx, cfg, log) {
  let registered = false
  withService(
    ctx,
    'tools',
    (service) => {
      if (registered) return
      if (!service || typeof service.register !== 'function') {
        log('warn', '宿主没给 tools 服务，anime_denoise 不会出现')
        return
      }
      service.register({
        name: 'anime_denoise',
        description: TOOL_DESCRIPTION,
        parameters: PARAMETERS,
        timeoutMs: cfg.timeoutMs + 120000,
        output: {
          schema: OUTPUT_SCHEMA,
          render: (_args, value) => {
            try {
              return [{ type: 'text', text: formatResult(value) }]
            } catch (error) {
              return [{ type: 'text', text: `去噪完成，但结果格式化失败：${messageOf(error)}` }]
            }
          },
        },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
          try {
            const value = await executeDenoise(args, cfg, exec, log)
            // 工具结果必须是严格 JSON：undefined / NaN 会被宿主判成 lossless JSON 失败。
            return JSON.parse(JSON.stringify(value))
          } catch (error) {
            const text = messageOf(error)
            log('warn', `去噪失败：${text}`)
            throw new Error(text)
          }
        },
      })
      registered = true
      log('info', '已注册工具 anime_denoise')
    },
    log,
  )
}

/* ------------------------------------------------------------------ */
/* 状态接口                                                            */
/* ------------------------------------------------------------------ */

export async function buildState(cfg) {
  const skills = loadSkills()
  const modelsDir = cfg.modelsDir || DEFAULT_MODELS_DIR
  let models = []
  try {
    models = fs
      .readdirSync(modelsDir)
      .filter((file) => /\.(pth|pt|safetensors)$/i.test(file))
      .sort()
  } catch {
    models = []
  }
  let python = null
  let pythonOk = false
  let pythonError = ''
  try {
    const resolved = await resolvePython(cfg)
    python = [resolved.cmd, ...resolved.prefix].join(' ').trim()
    pythonOk = true
  } catch (error) {
    pythonError = messageOf(error)
  }
  return {
    ok: true,
    plugin: 'dsh-anime-denoise',
    version: packageVersion(),
    skills: skills.map((skill) => skill.name),
    skillDir: skills.length > 0 ? path.dirname(skills[0].path) : SKILLS_DIR,
    tool: cfg.tool,
    bootstrap: cfg.bootstrap,
    python,
    pythonOk,
    pythonError,
    device: cfg.device,
    outDir: cfg.outDir ? path.resolve(cfg.outDir) : '',
    modelsDir,
    models,
  }
}

function registerApi(ctx, cfg, log) {
  const mount = (server) => {
    const dispose = server.register({
      kind: 'exact',
      path: `${API_PREFIX}/state`,
      handler: async (req, res) => {
        try {
          jsonResponse(res, await buildState(cfg))
        } catch (error) {
          jsonResponse(res, { ok: false, message: messageOf(error) }, 500)
        }
      },
    })
    log('info', `已注册本机接口 GET ${API_PREFIX}/state`)
    return dispose
  }
  withService(
    ctx,
    'webServer',
    (server, scope) => {
      try {
        if (typeof scope?.effect === 'function') {
          scope.effect(() => mount(server), 'anime-denoise: local api')
          return
        }
        mount(server)
      } catch (error) {
        log('warn', `注册 ${API_PREFIX}/state 失败：${messageOf(error)}`)
      }
    },
    log,
  )
}

/* ------------------------------------------------------------------ */
/* 配置                                                                */
/* ------------------------------------------------------------------ */

export function normalizeConfig(raw) {
  const config = raw && typeof raw === 'object' ? raw : {}
  const text = (value, fallback) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback)
  const flag = (value) => (typeof value === 'boolean' ? value : true)
  const timeout = Number(config.timeoutMs)
  // 缺省 = 默认的 AI绘图\denoise；显式 "" = 退回「图片旁边建 <原名>_denoise」的旧行为。
  const rawOutDir = typeof config.outDir === 'string' ? config.outDir.trim() : null
  return {
    skills: flag(config.skills),
    tool: flag(config.tool),
    bootstrap: flag(config.bootstrap),
    bootstrapOrder: Number.isFinite(Number(config.bootstrapOrder)) ? Number(config.bootstrapOrder) : 12,
    pythonPath: text(config.pythonPath, ''),
    modelsDir: text(config.modelsDir, ''),
    outDir: rawOutDir === null ? DEFAULT_OUT_DIR : rawOutDir,
    device: DEVICES.includes(config.device) && config.device !== 'auto' ? config.device : '',
    timeoutMs: Number.isFinite(timeout) && timeout >= 30000 ? Math.min(timeout, 3600000) : 600000,
  }
}

/* ------------------------------------------------------------------ */
/* 插件入口                                                            */
/* ------------------------------------------------------------------ */

export function apply(ctx, rawConfig) {
  const cfg = normalizeConfig(rawConfig)
  const log = makeLogger(ctx, name)

  if (cfg.skills) registerSkills(ctx, log)
  if (cfg.bootstrap) registerBootstrap(ctx, cfg, log)
  if (cfg.tool) registerTool(ctx, cfg, log)
  registerApi(ctx, cfg, log)

  log('info', `插件已加载（v${packageVersion() || '?'}）：skills=${cfg.skills} tool=${cfg.tool} bootstrap=${cfg.bootstrap}`)
}