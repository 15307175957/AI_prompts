// scan-images.mjs — Node.js 预扫描脚本（全量版）
// 递归扫描 images/ 下所有文件夹的 PNG，提取 ComfyUI 元数据：
//   - 缩略图落盘到 thumbs/（WebP 400px，按目录结构镜像），记录里只存相对路径
//   - 提示词/模型等元数据写入根目录 data-images.js（不含 workflowRaw，控制体积）
// 支持：缩略图缓存复用 + 断点续扫（scripts/.scan-checkpoint.json）
// 运行: node scripts\scan-images.mjs        （断点续扫）
//       node scripts\scan-images.mjs --fresh （清除断点从头扫）

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TARGET_DIR = path.join(ROOT, 'images');
const THUMBS_DIR = path.join(ROOT, 'thumbs');
const WF_DIR = path.join(ROOT, 'data-wf');
const OUT = path.join(ROOT, 'data-images.js');
const CHECKPOINT = path.join(__dirname, '.scan-checkpoint.json');

const FRESH = process.argv.includes('--fresh');

// PNG 解析
const latin1 = new TextDecoder('latin1');

function parsePng(buffer) {
  const b = new Uint8Array(buffer);
  const dv = new DataView(buffer);
  if (b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4E || b[3] !== 0x47) {
    return null;
  }
  let off = 8;
  const texts = {};
  let width = 0, height = 0;
  while (off + 8 <= b.length) {
    const len = dv.getUint32(off);
    const t0 = String.fromCharCode(b[off+4], b[off+5], b[off+6], b[off+7]);
    if (t0 === 'IHDR') {
      width = dv.getUint32(off + 8);
      height = dv.getUint32(off + 12);
    } else if (t0 === 'tEXt') {
      const seg = b.subarray(off + 8, off + 8 + len);
      let nul = seg.indexOf(0);
      if (nul > 0) {
        const keyword = latin1.decode(seg.subarray(0, nul));
        try { texts[keyword] = latin1.decode(seg.subarray(nul + 1)); } catch(_){}
      }
    } else if (t0 === 'IEND') { break; }
    off += 12 + len;
  }
  return { width, height, texts };
}

function extractPromptJson(promptStr) {
  try {
    const nodes = JSON.parse(promptStr);
    const result = { positive: '', negative: '', model: '', manualPrefix: '', aiDescription: '' };
    const nodeById = (ref) => Array.isArray(ref) ? nodes[ref[0]] : null;
    function resolveRef(ref) { return Array.isArray(ref) ? String(ref[0]) : null; }

    function collectTextSources(nodes, node, nodeId, visited, depth) {
      if (!node || depth > 10) return [];
      if (visited.has(nodeId)) return [];
      visited.add(nodeId);
      const ct = (node.class_type || '').toLowerCase();
      const inputs = node.inputs || {};
      const sources = [];

      if (ct.includes('primitivestringmultiline') || ct.includes('stringmultiline')) {
        const s = inputs.string || inputs.value;
        if (typeof s === 'string' && s.trim()) sources.push({ type: 'manual', text: s.trim() });
        return sources;
      }
      if (ct.includes('promptconcat') || ct.includes('concat') || ct.includes('stringconcat')) {
        const keys = Object.keys(inputs).sort((a,b) => (parseInt(a.replace(/\D/g,''))||0)-(parseInt(b.replace(/\D/g,''))||0));
        for (const k of keys) {
          const v = inputs[k];
          if (Array.isArray(v)) {
            const refId = resolveRef(v);
            const u = refId ? nodes[refId] : null;
            if (u) sources.push(...collectTextSources(nodes,u,refId,visited,depth+1));
          } else if (typeof v === 'string' && v.trim()) sources.push({ type: 'concat-literal', text: v.trim() });
        }
        return sources;
      }
      if (ct.includes('qwenvl') || ct.includes('visionmodel') || ct.includes('ailab') || ct.includes('vlm')) {
        return sources; // custom_prompt 是系统指令，跳过
      }
      if (ct.includes('showanything') || ct.includes('show_any') || ct.includes('previewtext') || ct.includes('showtext')) {
        for (const tk of Object.keys(inputs)) {
          if (/^text_\d+$/.test(tk) && typeof inputs[tk] === 'string' && inputs[tk].trim().length > 10) {
            sources.push({ type: 'ai-output', text: inputs[tk].trim() });
            return sources;
          }
        }
        const t = inputs.text;
        if (typeof t === 'string' && t.trim().length > 10) {
          sources.push({ type: 'ai-output', text: t.trim() });
          return sources;
        }
      }
      if (ct.includes('cliptextencode')) {
        const t = inputs.text;
        if (typeof t === 'string' && t.trim()) sources.push({ type: 'clip-raw', text: t.trim() });
        else if (Array.isArray(t)) {
          const refId = resolveRef(t);
          const u = refId ? nodes[refId] : null;
          if (u) sources.push(...collectTextSources(nodes,u,refId,visited,depth+1));
        }
        return sources;
      }
      for (const k of ['text','string','prompt','input_text']) {
        const v = inputs[k];
        if (typeof v === 'string' && v.trim()) { sources.push({ type: 'generic', text: v.trim() }); return sources; }
        if (Array.isArray(v)) {
          const refId = resolveRef(v);
          const u = refId ? nodes[refId] : null;
          if (u) { sources.push(...collectTextSources(nodes,u,refId,visited,depth+1)); return sources; }
        }
      }
      return sources;
    }

    for (const [nid, node] of Object.entries(nodes)) {
      const ct = (node.class_type || '').toLowerCase();
      if (/KSampler|SamplerCustom|Sampler_/i.test(ct)) {
        const posRef = node.inputs && node.inputs.positive;
        const negRef = node.inputs && node.inputs.negative;
        if (Array.isArray(posRef)) {
          const posNodeId = String(posRef[0]);
          const posNode = nodeById(posRef);
          if (posNode) {
            const visited = new Set();
            const sources = collectTextSources(nodes, posNode, posNodeId, visited, 0);
            const manual = sources.filter(s=>s.type==='manual').map(s=>s.text);
            const ai = sources.filter(s=>s.type==='ai-vlm').map(s=>s.text);
            const raw = sources.filter(s=>s.type==='clip-raw').map(s=>s.text);
            const cat = sources.filter(s=>s.type==='concat-literal').map(s=>s.text);
            if (manual.length) result.manualPrefix = manual.join('');
            if (ai.length) result.aiDescription = ai.join('');
            if (raw.length) result.positive = raw.join('');
            if (!result.positive && (manual.length || ai.length || cat.length)) result.positive = [...manual,...ai,...cat].join('');
          }
        }
        if (Array.isArray(negRef)) {
          const negNodeId = String(negRef[0]);
          const negNode = nodeById(negRef);
          if (negNode) {
            const visited = new Set();
            const sources = collectTextSources(nodes, negNode, negNodeId, visited, 0);
            result.negative = sources.map(s=>s.text).join('');
          }
        }
      }
    }
    if (!result.positive) {
      for (const [nid, node] of Object.entries(nodes)) {
        if (/CLIPTextEncode/i.test(node.class_type || '')) {
          const visited = new Set();
          const sources = collectTextSources(nodes, node, nid, visited, 0);
          const texts = sources.map(s=>s.text).filter(Boolean);
          if (texts.length) { result.positive = texts.join(''); break; }
        }
      }
    }
    for (const node of Object.values(nodes)) {
      const ct = node.class_type || '';
      if (/Loader|Load/i.test(ct)) {
        const ins = node.inputs || {};
        const name = ins.unet_name || ins.ckpt_name || ins.model_name ||
                     ins.lora_name || ins.gguf_name || ins.clip_name2 || ins.clip_name;
        if (typeof name === 'string' && name) {
          if (!/^(vae|clip)/i.test(name) || /unet|ckpt|model/i.test(ct)) {
            if (!result.model) result.model = name;
          }
        }
      }
    }
    return result;
  } catch(_) { return { positive: '', negative: '', model: '', manualPrefix: '', aiDescription: '' }; }
}

function makeId(fileName, size, mtime) {
  const str = `${fileName}|${size}|${mtime}`;
  return createHash('md5').update(str).digest('hex').slice(0, 12);
}

/** dHash 感知哈希：缩略图 → 9×8 → BT.601灰度(与浏览器端公式一致) → 相邻比较 → 64bit → 16位hex */
async function computeDHash(thumbAbs) {
  const { data } = await sharp(thumbAbs)
    .resize(9, 8, { fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const gray = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
  let bits = 0n;
  let bit = 0n;
  let idx = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const i = (y * 9 + x) * 3;
      const j = (y * 9 + x + 1) * 3;
      if (gray(data[i], data[i+1], data[i+2]) > gray(data[j], data[j+1], data[j+2])) bits |= (1n << bit);
      bit++;
    }
  }
  return bits.toString(16).padStart(16, '0');
}

// 递归枚举（稳定顺序）
function* walkDir(dir, relPath) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const rel = relPath ? `${relPath}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      yield* walkDir(fullPath, rel);
    } else if (entry.name.toLowerCase().endsWith('.png')) {
      yield { fullPath, relPath: rel };
    }
  }
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

async function main() {
  console.log(`扫描目录: ${TARGET_DIR}`);
  if (!fs.existsSync(TARGET_DIR)) {
    console.error('目录不存在!');
    process.exit(1);
  }
  ensureDir(THUMBS_DIR);

  // 断点恢复
  let cases = [];
  let startIdx = 0;
  if (!FRESH && fs.existsSync(CHECKPOINT)) {
    try {
      const cp = JSON.parse(fs.readFileSync(CHECKPOINT, 'utf-8'));
      cases = cp.cases || [];
      startIdx = cp.idx || 0;
      console.log(`发现断点: 从第 ${startIdx} 张继续 (已有 ${cases.length} 条记录)`);
    } catch(_) { /* 忽略损坏的断点 */ }
  }

  // 先枚举全部文件列表（用于总数统计与顺序对齐）
  const allFiles = [...walkDir(TARGET_DIR, '')];
  console.log(`共发现 ${allFiles.length} 张 PNG`);

  let count = 0, metaCount = 0, thumbNew = 0, thumbCached = 0;
  // 工作流按文件夹分组收集：data-wf/<rootName>.js 懒加载用
  const wfByRoot = new Map(); // rootName -> Map(id -> workflow对象)

  for (let i = startIdx; i < allFiles.length; i++) {
    const { fullPath, relPath } = allFiles[i];
    count++;

    // rootName = 顶层文件夹；relPath 去掉顶层段（与详情页 ./images/<rootName>/<relPath> 拼接规则一致）
    const parts = relPath.split('/');
    let rootName, innerRel;
    if (parts.length >= 2) {
      rootName = parts[0];
      innerRel = parts.slice(1).join('/');
    } else {
      rootName = '_root';
      innerRel = parts[0];
    }

    const stat = fs.statSync(fullPath);
    const buf = fs.readFileSync(fullPath);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const parsed = parsePng(ab);
    if (!parsed) continue;

    const id = makeId(path.basename(fullPath), stat.size, stat.mtimeMs);

    // 缩略图：落盘 thumbs/<innerRel>.webp，已存在则复用
    const webpRel = innerRel.replace(/\.png$/i, '.webp');
    const thumbAbs = path.join(THUMBS_DIR, rootName, webpRel);
    let thumb = `./thumbs/${rootName}/${webpRel.split('\\').join('/')}`;
    if (fs.existsSync(thumbAbs)) {
      thumbCached++;
    } else {
      try {
        ensureDir(path.dirname(thumbAbs));
        await sharp(buf).resize(400, 400, { fit: 'inside' }).webp({ quality: 80 }).toFile(thumbAbs);
        thumbNew++;
      } catch (_) { thumb = ''; /* 失败则无缩略图，卡片走占位图标 */ }
    }

    let positive = '', negative = '', model = '', manualPrefix = '', aiDescription = '';
    let hasMeta = false;
    let phash = '';

    // 内容指纹：从缩略图计算 dHash（缩略图缺失则跳过）
    if (thumb && fs.existsSync(thumbAbs)) {
      try { phash = await computeDHash(thumbAbs); } catch (_) {}
    }

    const rawPrompt = parsed.texts['prompt'];
    if (rawPrompt) {
      const r = extractPromptJson(rawPrompt);
      positive = r.positive;
      negative = r.negative;
      model = r.model;
      manualPrefix = r.manualPrefix || '';
      aiDescription = r.aiDescription || '';
      hasMeta = !!r.positive;
      // 收集工作流（存对象而非字符串，省转义体积；详情页按 id 取用）
      try {
        const wfObj = JSON.parse(rawPrompt);
        if (!wfByRoot.has(rootName)) wfByRoot.set(rootName, new Map());
        wfByRoot.get(rootName).set(id, wfObj);
      } catch(_) {}
    }

    cases.push({
      id,
      fileName: path.basename(fullPath),
      relPath: innerRel,
      rootName,
      width: parsed.width,
      height: parsed.height,
      thumb,
      phash,
      prompt: positive,
      negativePrompt: negative,
      model,
      manualPrefix,
      aiDescription,
      workflowRaw: '', // 全量模式下不内嵌 workflow，控制文件体积；需要时用页面内"扫描文件夹"读取
      tags: [],
      note: '',
      hasMeta: hasMeta || !!parsed.texts['workflow'],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    if (positive) metaCount++;
    if (count % 100 === 0) {
      console.log(`进度 ${i + 1}/${allFiles.length} (${Math.round((i+1)/allFiles.length*100)}%) | 有提示词 ${metaCount} | 缩略图 新${thumbNew}/缓存${thumbCached}`);
      // 断点保存（含当前记录数组与下一个索引）
      try { fs.writeFileSync(CHECKPOINT, JSON.stringify({ idx: i + 1, cases })); } catch(_) {}
    }
  }

  console.log(`扫描完成: ${cases.length} 条记录, ${metaCount} 张有提示词, 缩略图 新增${thumbNew} 复用${thumbCached}`);

  // 紧凑输出（不缩进，控制体积）
  const js = `// 自动生成：node scripts/scan-images.mjs — 请勿手改\n// 来源: images/ 全部文件夹 (${cases.length} 张)\nwindow.PRE_SCANNED_CASES = ${JSON.stringify(cases)};\n`;
  fs.writeFileSync(OUT, js, 'utf-8');
  console.log(`输出文件: ${path.relative(ROOT, OUT)} (${(fs.statSync(OUT).size / 1024 / 1024).toFixed(1)} MB)`);

  // 工作流按文件夹输出：data-wf/<rootName>.js（详情页按需 <script> 注入，file:// 可用）
  ensureDir(WF_DIR);
  let wfCount = 0, wfTotal = 0;
  for (const [rootName, idMap] of wfByRoot) {
    const entries = [];
    for (const [rid, obj] of idMap) {
      entries.push(`${JSON.stringify(rid)}:${JSON.stringify(obj)}`);
      wfTotal++;
    }
    const outJs = `// 自动生成 — ${rootName} 工作流数据 (${idMap.size} 条)\nwindow.WF_STORE=window.WF_STORE||{};window.WF_STORE[${JSON.stringify(rootName)}]=Object.assign(window.WF_STORE[${JSON.stringify(rootName)}]||{}, {${entries.join(',')}});\n`;
    const wfFile = path.join(WF_DIR, `${rootName.replace(/[\\/:*?"<>|]/g, '_')}.js`);
    fs.writeFileSync(wfFile, outJs, 'utf-8');
    wfCount++;
  }
  console.log(`工作流文件: data-wf/ 共 ${wfCount} 个文件夹, ${wfTotal} 条工作流`);
  // 完成后清除断点
  try { if (fs.existsSync(CHECKPOINT)) fs.unlinkSync(CHECKPOINT); } catch(_) {}
}

main().catch(console.error);
