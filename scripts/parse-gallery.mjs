// 解析 awesome-minimax-h3-prompts/prompts/GALLERY.zh-CN.md → app/data.js
// 运行一次: node scripts/parse-gallery.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'awesome-minimax-h3-prompts', 'prompts', 'GALLERY.zh-CN.md');
const OUT = path.join(ROOT, 'app', 'data.js');

const md = fs.readFileSync(SRC, 'utf-8');
const lines = md.split(/\r?\n/);

// ---- 1. 按分类切块 ----
const sections = []; // { category, startLine }
for (let i = 0; i < lines.length; i++) {
  const m = lines[i].match(/^## (.+)/);
  if (m) sections.push({ category: m[1].trim(), start: i });
}

// ---- 2. 逐条目解析 ----
const cases = [];
for (let s = 0; s < sections.length; s++) {
  const { category } = sections[s];
  const end = s + 1 < sections.length ? sections[s + 1].start : lines.length;
  // 条目以 "### N. 标题" 开始
  const heads = [];
  for (let i = sections[s].start + 1; i < end; i++) {
    const m = lines[i].match(/^### (\d+)\. (.+)$/);
    if (m) heads.push({ no: +m[1], title: m[2].trim(), line: i });
  }
  for (let h = 0; h < heads.length; h++) {
    const blockEnd = h + 1 < heads.length ? heads[h + 1].line : end;
    const block = lines.slice(heads[h].line, blockEnd).join('\n');

    const item = {
      id: '', title: heads[h].title, category,
      previewUrl: '', prompt: '', charCount: 0,
      author: '', sourceUrl: '',
      duration: '', aspectRatio: '', tags: [],
    };

    // id 锚点: #prompt-xxxx
    const idM = block.match(/#prompt-([a-z0-9]+)/i);
    if (idM) item.id = idM[1];

    // 预览图
    const imgM = block.match(/<img src="([^"]+)"/);
    if (imgM) item.previewUrl = imgM[1];

    // 提示词摘要: <strong>提示词</strong> — TEXT（到行尾，可能被截断）
    const pM = block.match(/<strong>提示词<\/strong>\s*[—-]\s*([\s\S]*?)(?:\n\n|$)/);
    if (pM) {
      let t = pM[1].trim();
      if (t.endsWith('…')) t = t.slice(0, -1);
      item.prompt = t;
    }

    // 字符数 （6412 字符，作者原文）
    const cM = block.match(/（(\d+)\s*字符/);
    if (cM) item.charCount = +cM[1];

    // 来源行: **来源:** [@xxx](url) · 15s · 16:9 · 标签 · 经 [...](...)
    const srcM = block.match(/\*\*来源:\*\*\s*(.+)/);
    if (srcM) {
      const seg = srcM[1];
      const aM = seg.match(/\[@([^\]]+)\]\(([^)]+)\)/);
      if (aM) { item.author = '@' + aM[1]; item.sourceUrl = aM[2]; }
      const rest = seg.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'); // 去掉链接保留文字
      const parts = rest.split('·').map(x => x.trim()).filter(Boolean);
      for (const p of parts) {
        if (/^\d+s$/.test(p)) item.duration = p;
        else if (/^\d+:\d+$/.test(p)) item.aspectRatio = p;
        else if (!p.startsWith('@') && !/^(经|via)/.test(p)) item.tags.push(p);
      }
    }

    if (item.id || item.title) cases.push(item);
  }
}

// ---- 3. 输出 data.js ----
const banner = `// 自动生成：node scripts/parse-gallery.mjs — 请勿手改
// 来源: awesome-minimax-h3-prompts/prompts/GALLERY.zh-CN.md (${cases.length} 条)
window.VIDEO_CASES = `;
fs.writeFileSync(OUT, banner + JSON.stringify(cases, null, 1) + ';\n', 'utf-8');
console.log(`OK: ${cases.length} cases -> ${path.relative(ROOT, OUT)}`);

// 分类统计
const byCat = {};
for (const c of cases) byCat[c.category] = (byCat[c.category] || 0) + 1;
console.log(byCat);
