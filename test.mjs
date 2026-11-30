// dsh-anime-denoise 自检：不 spawn python、不碰宿主，只验证注册流程与纯函数。
// 跑法：node test.mjs（或 npm test）

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  DEFAULT_OUT_DIR,
  apply,
  buildArgs,
  buildState,
  defaultOutDir,
  executeDenoise,
  formatResult,
  loadSkills,
  normalizeConfig,
  outputTargets,
  parseOutputs,
  parseSkill,
  pythonCandidates,
  snapshotPngs,
} from './lib/index.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const results = []
function check(name2, fn) {
  try {
    fn()
    results.push({ name: name2, ok: true })
  } catch (error) {
    results.push({ name: name2, ok: false, error: String(error?.message ?? error) })
  }
}

/* 1. frontmatter 解析 */
check('parseSkill 解析真实 SKILL.md', () => {
  const skills = loadSkills(path.join(HERE, 'skills'))
  assert.equal(skills.length, 1)
  const [skill] = skills
  assert.equal(skill.name, 'gpt-anime-denoise')
  assert.match(skill.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  assert.ok(skill.description.length > 20)
  assert.ok(/fish-scale|鱼鳞纹/.test(skill.description), 'description 要带触发词')
  assert.ok(skill.content.includes('## 交付规则') || skill.content.includes('交付规则'))
  assert.equal(path.dirname(skill.path), path.join(HERE, 'skills', 'gpt-anime-denoise'))
  assert.ok(fs.statSync(skill.resourceBase.path).isDirectory())
  assert.ok(fs.existsSync(path.join(skill.resourceBase.path, 'denoise.py')), 'denoise.py 要随技能走')
  assert.ok(fs.existsSync(path.join(skill.resourceBase.path, 'README.md')), 'README 要随技能走')
})

check('parseSkill 拒绝坏输入', () => {
  assert.equal(parseSkill('no frontmatter here'), null)
  assert.equal(parseSkill('---\nname: Bad_Name\ndescription: x\n---\nbody'), null, '名字必须是小写连字符')
  assert.equal(parseSkill('---\nname: ok-name\n---\nbody'), null, 'description 不能为空')
  assert.equal(parseSkill('---\nname: ok-name\ndescription: a: b, c\n---\nbody').description, 'a: b, c')
})

/* 2. 参数拼装 */
check('buildArgs 默认', () => {
  assert.deepEqual(buildArgs(['C:\\a.png'], { method: 'esrgan60_l0', l0: 0.001 }), [
    'C:\\a.png',
    '--method',
    'esrgan60_l0',
    '--l0',
    '0.001',
  ])
})

check('buildArgs 全选项', () => {
  assert.deepEqual(
    buildArgs(['C:\\a.png', 'C:\\b'], {
      method: 'cugan60',
      l0: 0,
      device: 'cuda',
      all: true,
      outDir: 'D:\\out',
      modelsDir: 'E:\\models',
    }),
    [
      'C:\\a.png',
      'C:\\b',
      '--method',
      'cugan60',
      '--l0',
      '0',
      '--device',
      'cuda',
      '--all',
      '--out',
      'D:\\out',
      '--models',
      'E:\\models',
    ],
  )
})

check('buildArgs 不把 auto 传给脚本', () => {
  assert.ok(!buildArgs(['x.png'], { device: 'auto' }).includes('--device'))
})

check('buildArgs 接受 l0=0（跳过 L0）', () => {
  assert.equal(buildArgs(['x.png'], { l0: 0 }).at(-1), '0')
})

/* 3. 输出目录推导 */
check('defaultOutDir', () => {
  assert.equal(defaultOutDir('C:\\pics\\a.png'), path.resolve('C:\\pics\\a_denoise'))
})

check('parseOutputs 只收本图的 png', () => {
  const dir = path.join(HERE, '.tmp-test-out')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const input = path.join(HERE, '.tmp-test-out', 'a.png').replace(/\.png$/, '.png')
  for (const file of ['a_esrgan60_l0.png', 'a_sheet.png', 'other_b.png']) {
    fs.writeFileSync(path.join(dir, file), 'x')
  }
  const outputs = parseOutputs(`${input} -> ${dir}\n`, [input])
  assert.equal(outputs.length, 1)
  assert.equal(outputs[0].outDir, dir)
  assert.deepEqual(
    outputs[0].files.map((file) => path.basename(file)).sort(),
    ['a_esrgan60_l0.png', 'a_sheet.png'],
  )
  fs.rmSync(dir, { recursive: true, force: true })
})

check('parseOutputs 文件夹输入收全部 png', () => {
  const dir = path.join(HERE, '.tmp-test-out2')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'one_x.png'), 'x')
  fs.writeFileSync(path.join(dir, 'two_y.png'), 'x')
  const folder = path.join(HERE, '.tmp-test-in')
  fs.rmSync(folder, { recursive: true, force: true })
  fs.mkdirSync(folder, { recursive: true })
  const outputs = parseOutputs(`${folder} -> ${dir}\n`, [folder])
  assert.equal(outputs[0].files.length, 2)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(folder, { recursive: true, force: true })
})

check('parseOutputs 共享目录按快照只报本次产物', () => {
  const dir = path.join(HERE, '.tmp-test-shared')
  const src = path.join(HERE, '.tmp-test-shared-src')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(src, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(src, { recursive: true })
  const input = path.join(src, 'peer.png')
  fs.writeFileSync(input, 'x')
  const stale = path.join(dir, 'peer_esrgan60.png')
  const untouched = path.join(dir, 'peer_old_other.png')
  fs.writeFileSync(stale, 'old')
  fs.writeFileSync(untouched, 'old')
  fs.utimesSync(stale, new Date(2000, 1, 1), new Date(2000, 1, 1))
  fs.utimesSync(untouched, new Date(2000, 1, 1), new Date(2000, 1, 1))
  const before = snapshotPngs(dir)
  fs.writeFileSync(path.join(dir, 'peer_esrgan60_l0.png'), 'new')
  fs.writeFileSync(stale, 'rewritten')
  const outputs = parseOutputs(`${input} -> ${dir}\n`, [input], () => {}, { outDir: dir, before })
  assert.deepEqual(
    outputs[0].files.map((file) => path.basename(file)).sort(),
    ['peer_esrgan60.png', 'peer_esrgan60_l0.png'],
    '新增与被改写的都算，没动过的不算',
  )
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(src, { recursive: true, force: true })
})

check('outputTargets 预建目录', () => {
  const dir = path.join(HERE, '.tmp-test-targets')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const input = path.join(dir, 'x.png')
  fs.writeFileSync(input, 'x')
  assert.deepEqual(outputTargets([input]), [path.join(dir, 'x_denoise')])
  assert.deepEqual(outputTargets([input], 'D:\\out'), ['D:\\out'])
  assert.deepEqual(outputTargets([path.join(dir, 'missing.png')]), [], '不存在的输入不预建')
  fs.rmSync(dir, { recursive: true, force: true })
})

/* 4. 配置归一化 */
check('normalizeConfig 默认值', () => {
  const cfg = normalizeConfig()
  assert.deepEqual(
    { skills: cfg.skills, tool: cfg.tool, bootstrap: cfg.bootstrap, order: cfg.bootstrapOrder, timeout: cfg.timeoutMs },
    { skills: true, tool: true, bootstrap: true, order: 12, timeout: 600000 },
  )
  assert.equal(cfg.pythonPath, '')
  assert.equal(cfg.device, '')
  assert.equal(path.resolve(cfg.outDir), path.resolve(DEFAULT_OUT_DIR), '默认落到 AI绘图\\denoise')
})

check('normalizeConfig 覆盖与夹紧', () => {
  const cfg = normalizeConfig({
    skills: false,
    tool: false,
    bootstrap: false,
    bootstrapOrder: 3,
    pythonPath: '  C:\\py\\python.exe  ',
    device: 'cuda',
    timeoutMs: 999999999,
  })
  assert.equal(cfg.skills, false)
  assert.equal(cfg.bootstrapOrder, 3)
  assert.equal(cfg.pythonPath, 'C:\\py\\python.exe')
  assert.equal(cfg.device, 'cuda')
  assert.equal(cfg.timeoutMs, 3600000, '超时上限一小时')
  assert.equal(normalizeConfig({ device: 'auto' }).device, '', 'auto 交给脚本')
  assert.equal(normalizeConfig({ timeoutMs: 5 }).timeoutMs, 600000, '太小就回落默认')
  assert.equal(normalizeConfig({ outDir: '' }).outDir, '', '空串 = 退回旧行为')
  assert.equal(normalizeConfig({ outDir: '  D:\\pics\\out  ' }).outDir, 'D:\\pics\\out', '自定义目录去掉空白')
})

check('pythonCandidates 顺序', () => {
  const list = pythonCandidates({ pythonPath: 'C:\\py\\python.exe' })
  assert.equal(list[0].cmd, 'C:\\py\\python.exe')
  assert.equal(list.at(-1).cmd, 'py')
  assert.deepEqual(list.at(-1).prefix, ['-3'])
})

/* 5. 假 ctx 走一遍 apply */
function fakeCtx() {
  const state = { skills: [], sections: [], tools: [], effects: 0 }
  const services = {
    skills: { register: (skill) => state.skills.push(skill) },
    systemPrompt: { section: (section) => state.sections.push(section) },
    tools: { register: (tool) => state.tools.push(tool) },
  }
  const ctx = {
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    get(name2) {
      return services[name2]
    },
    inject(names, callback) {
      for (const name2 of names) {
        if (!services[name2]) return undefined
      }
      return callback(this)
    },
  }
  return { ctx, state }
}

check('apply 默认注册 1 技能 + 1 策略段 + 1 工具', () => {
  const { ctx, state } = fakeCtx()
  apply(ctx, {})
  assert.equal(state.skills.length, 1)
  assert.equal(state.skills[0].name, 'gpt-anime-denoise')
  assert.ok(state.skills[0].resourceBase.path.endsWith(path.join('skills', 'gpt-anime-denoise')))
  assert.equal(state.sections.length, 1)
  assert.equal(state.sections[0].name, 'anime-denoise:policy')
  assert.equal(state.sections[0].order, 12)
  assert.ok(state.sections[0].text.includes('anime_denoise'))
  assert.equal(state.tools.length, 1)
  const [tool] = state.tools
  assert.equal(tool.name, 'anime_denoise')
  assert.deepEqual(tool.parameters.required, ['images'])
  assert.ok(tool.description.includes('鱼鳞纹'))
  assert.equal(tool.isConcurrencySafe(), false)
  assert.ok(tool.timeoutMs >= 600000)
  assert.ok(tool.output.schema.required.includes('outputs'))
  const rendered = tool.output.render({}, {
    ok: true,
    method: 'esrgan60_l0',
    l0: 0.001,
    device: 'cuda',
    python: 'python',
    elapsedMs: 1234,
    outputs: [{ input: 'C:\\a.png', outDir: 'C:\\a_denoise', files: ['C:\\a_denoise\\a_esrgan60_l0.png'] }],
    stdoutTail: '',
  })
  assert.ok(rendered[0].text.includes('C:\\a_denoise\\a_esrgan60_l0.png'))
})

check('apply 单个开关只管自己那块', () => {
  const a = fakeCtx()
  apply(a.ctx, { skills: false })
  assert.equal(a.state.skills.length, 0)
  assert.equal(a.state.sections.length, 1)
  assert.equal(a.state.tools.length, 1)

  const b = fakeCtx()
  apply(b.ctx, { bootstrap: false })
  assert.equal(b.state.sections.length, 0)
  assert.equal(b.state.skills.length, 1)

  const c = fakeCtx()
  apply(c.ctx, { tool: false })
  assert.equal(c.state.tools.length, 0)
  assert.equal(c.state.skills.length, 1)
})

check('formatResult 列出文件', () => {
  const text = formatResult({
    method: 'esrgan60_l0',
    l0: 0.001,
    device: 'cuda',
    python: 'python',
    elapsedMs: 2000,
    outputs: [{ input: 'C:\\a.png', outDir: 'C:\\a_denoise', files: ['C:\\a_denoise\\a_esrgan60_l0.png'] }],
  })
  assert.ok(text.includes('esrgan60_l0'))
  assert.ok(text.includes('C:\\a_denoise\\a_esrgan60_l0.png'))
})

/* 6. 输出落点与同名冲突守卫（守卫在解析 python 之前就抛，不碰 GPU） */
{
  const root = path.join(HERE, '.tmp-test-guard')
  const outDir = path.join(root, 'denoise')
  const one = path.join(root, 'a')
  const two = path.join(root, 'b')
  fs.rmSync(root, { recursive: true, force: true })
  fs.mkdirSync(one, { recursive: true })
  fs.mkdirSync(two, { recursive: true })
  fs.mkdirSync(outDir, { recursive: true })
  const first = path.join(one, 'same.png')
  const second = path.join(two, 'same.png')
  fs.writeFileSync(first, 'x')
  fs.writeFileSync(second, 'x')
  let message = ''
  try {
    await executeDenoise(
      { images: [first, second], method: 'esrgan60_l0', outDir },
      normalizeConfig({ pythonPath: 'C:\\definitely\\missing\\python.exe' }),
      { agent: { session: { cwd: HERE } } },
    )
  } catch (error) {
    message = String(error?.message ?? error)
  }
  results.push({
    name: 'executeDenoise 拦住同名成品冲突',
    ok: /会写成同一个成品/.test(message),
    error: message || '没有报错',
  })
  fs.rmSync(root, { recursive: true, force: true })
}

{
  const state = await buildState(normalizeConfig({}))
  results.push({
    name: 'buildState 暴露成品落点',
    ok: path.resolve(state.outDir) === path.resolve(DEFAULT_OUT_DIR),
    error: String(state.outDir),
  })
}

/* 汇总 */
const failed = results.filter((item) => !item.ok)
for (const item of results) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.ok ? '' : `\n      ${item.error}`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1