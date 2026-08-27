// png-meta.js — 解析 PNG tEXt chunk，提取 ComfyUI prompt / workflow 元数据
// 支持标准工作流 + 用户自定义拼接工作流（easy promptConcat + QwenVL + PrimitiveStringMultiline）
//
// 标准工作流：CLIPTextEncode → KSampler.positive
// 拼接工作流：PrimitiveStringMultiline + QwenVL → easy promptConcat → CLIPTextEncode → KSampler
(function () {
  'use strict';

  const latin1 = new TextDecoder('latin1');

  /** 读取 PNG 的所有 tEXt/iTXt 关键字 + IHDR 尺寸 */
  function parsePng(buffer) {
    const b = new Uint8Array(buffer);
    const dv = new DataView(buffer);
    if (b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4E || b[3] !== 0x47) {
      return { isPng: false };
    }
    let off = 8;
    const texts = {};
    let width = 0, height = 0;
    while (off + 8 <= b.length) {
      const len = dv.getUint32(off);
      const t0 = String.fromCharCode(b[off + 4], b[off + 5], b[off + 6], b[off + 7]);
      if (t0 === 'IHDR') {
        width = dv.getUint32(off + 8);
        height = dv.getUint32(off + 12);
      } else if (t0 === 'tEXt') {
        const seg = b.subarray(off + 8, off + 8 + len);
        let nul = seg.indexOf(0);
        if (nul > 0) {
          const keyword = latin1.decode(seg.subarray(0, nul));
          try { texts[keyword] = latin1.decode(seg.subarray(nul + 1)); } catch (_) { /* skip */ }
        }
      } else if (t0 === 'iTXt') {
        const seg = b.subarray(off + 8, off + 8 + len);
        let nul = seg.indexOf(0);
        if (nul > 0) {
          const keyword = latin1.decode(seg.subarray(0, nul));
          if (!(keyword in texts)) {
            try { texts[keyword] = new TextDecoder('utf-8').decode(seg.subarray(nul + 3)); } catch (_) { /* skip */ }
          }
        }
      } else if (t0 === 'IEND') {
        break;
      }
      off += 12 + len;
    }
    return { isPng: true, width, height, texts };
  }

  // ========== 拼接工作流追踪 ==========

  /** 解析节点引用 [nodeId, slot] → nodeId 字符串 */
  function resolveRef(ref) {
    if (Array.isArray(ref)) return String(ref[0]);
    return null;
  }

  /**
   * 递归追踪文本来源，收集拼接链上的所有文本片段
   * 支持的节点类型：
   *   - PrimitiveStringMultiline → 直接取 string 字段
   *   - easy promptConcat / Concat → 递归追踪每个 input
   *   - AILab_QwenVL / QwenVL / VisionModel 等 → 取 prompt 或 system_prompt
   *   - CLIPTextEncode → 取 text 字段（可能是字符串或连接引用）
   *   - 带 string/text/prompt 输入的任意节点 → 取对应字段
   */
  function collectTextSources(nodes, node, nodeId, visited, depth) {
    if (!node || depth > 10) return [];
    if (visited.has(nodeId)) return [];
    visited.add(nodeId);

    const ct = (node.class_type || '').toLowerCase();
    const inputs = node.inputs || {};
    const sources = [];

    // 1) PrimitiveStringMultiline — 用户手动输入的多行字符串
    if (ct.includes('primitivestringmultiline') || ct.includes('stringmultiline')) {
      const s = inputs.string || inputs.value;
      if (typeof s === 'string' && s.trim()) {
        sources.push({ type: 'manual', text: s.trim(), nodeId });
      }
      return sources;
    }

    // 2) easy promptConcat / Concat / String Concat — 提示词拼接
    if (ct.includes('promptconcat') || ct.includes('concat') || ct.includes('stringconcat')) {
      // 收集所有 inputX / textX / stringX 类型的连接
      const inputKeys = Object.keys(inputs).sort((a, b) => {
        const na = parseInt(a.replace(/\D/g, '')) || 0;
        const nb = parseInt(b.replace(/\D/g, '')) || 0;
        return na - nb;
      });
      for (const key of inputKeys) {
        const val = inputs[key];
        if (Array.isArray(val)) {
          const refId = resolveRef(val);
          const upstream = refId ? nodes[refId] : null;
          if (upstream) {
            sources.push(...collectTextSources(nodes, upstream, refId, visited, depth + 1));
          }
        } else if (typeof val === 'string' && val.trim()) {
          sources.push({ type: 'concat-literal', text: val.trim(), nodeId });
        }
      }
      return sources;
    }

    // 3) QwenVL / VisionModel / AILab — custom_prompt 是系统指令，不是输出结果；跳过
    if (ct.includes('qwenvl') || ct.includes('visionmodel') || ct.includes('ailab') || ct.includes('vlm')) {
      return sources;
    }

    // 3.5) showAnything / show_any / ShowText — QwenVL 实际输出结果在这里
    if (ct.includes('showanything') || ct.includes('show_any') || ct.includes('previewtext') || ct.includes('showtext')) {
      // 先检查 text_0 / text_1 等编号字段（ShowText|pysssss 把输出存这里）
      for (const tk of Object.keys(inputs)) {
        if (/^text_\d+$/.test(tk) && typeof inputs[tk] === 'string' && inputs[tk].trim().length > 10) {
          sources.push({ type: 'ai-output', text: inputs[tk].trim(), nodeId });
          return sources;
        }
      }
      // 再检查 text 字段（easy showAnything 把输出存这里）
      const t = inputs.text;
      if (typeof t === 'string' && t.trim().length > 10) {
        sources.push({ type: 'ai-output', text: t.trim(), nodeId });
        return sources;
      }
    }

    // 4) CLIPTextEncode — text 可能是字符串或连接引用
    if (ct.includes('cliptextencode')) {
      const t = inputs.text;
      if (typeof t === 'string' && t.trim()) {
        sources.push({ type: 'clip-raw', text: t.trim(), nodeId });
      } else if (Array.isArray(t)) {
        const refId = resolveRef(t);
        const upstream = refId ? nodes[refId] : null;
        if (upstream) {
          sources.push(...collectTextSources(nodes, upstream, refId, visited, depth + 1));
        }
      }
      return sources;
    }

    // 5) 通用兜底：有 text/string/prompt 字段的节点
    for (const key of ['text', 'string', 'prompt', 'input_text']) {
      const val = inputs[key];
      if (typeof val === 'string' && val.trim()) {
        sources.push({ type: 'generic', text: val.trim(), nodeId });
        return sources;
      }
      if (Array.isArray(val)) {
        const refId = resolveRef(val);
        const upstream = refId ? nodes[refId] : null;
        if (upstream) {
          sources.push(...collectTextSources(nodes, upstream, refId, visited, depth + 1));
          return sources;
        }
      }
    }

    return sources;
  }

  /** 从 API 格式 prompt JSON 中提取正/负向提示词与模型名 */
  function extractFromPromptJson(promptJson) {
    const nodes = typeof promptJson === 'string' ? JSON.parse(promptJson) : promptJson;
    const result = { positive: '', negative: '', model: '', manualPrefix: '', aiDescription: '', samplers: [] };

    const nodeById = (ref) => {
      if (!Array.isArray(ref)) return null;
      return nodes[ref[0]] || null;
    };

    // === 策略 1: 追踪 KSampler.positive 连接 ===
    for (const node of Object.values(nodes)) {
      const ct = (node.class_type || '').toLowerCase();
      if (ct.includes('ksampler') || ct.includes('samplercustom')) {
        result.samplers.push(node.class_type);
        const posRef = node.inputs && node.inputs.positive;
        const negRef = node.inputs && node.inputs.negative;

        if (Array.isArray(posRef)) {
          const posNodeId = String(posRef[0]);
          const posNode = nodeById(posRef);
          if (posNode) {
            const visited = new Set();
            const sources = collectTextSources(nodes, posNode, posNodeId, visited, 0);
            // 分类收集
            const manual = sources.filter(s => s.type === 'manual').map(s => s.text);
            const ai = sources.filter(s => s.type === 'ai-vlm').map(s => s.text);
            const raw = sources.filter(s => s.type === 'clip-raw').map(s => s.text);
            const concat = sources.filter(s => s.type === 'concat-literal').map(s => s.text);

            if (manual.length) result.manualPrefix = manual.join('');
            if (ai.length) result.aiDescription = ai.join('');
            if (raw.length) result.positive = raw.join('');
            // 如果有拼接来源但没有 raw，用所有来源拼接
            if (!result.positive && (manual.length || ai.length || concat.length)) {
              result.positive = [...manual, ...ai, ...concat].join('');
            }
          }
        }

        if (Array.isArray(negRef)) {
          const negNodeId = String(negRef[0]);
          const negNode = nodeById(negRef);
          if (negNode) {
            const visited = new Set();
            const sources = collectTextSources(nodes, negNode, negNodeId, visited, 0);
            result.negative = sources.map(s => s.text).join('');
          }
        }
      }
    }

    // === 策略 2: 无 KSampler 时，找 CLIPTextEncode ===
    if (!result.positive) {
      for (const [nid, node] of Object.entries(nodes)) {
        if ((node.class_type || '').toLowerCase().includes('cliptextencode')) {
          const visited = new Set();
          const sources = collectTextSources(nodes, node, nid, visited, 0);
          const texts = sources.map(s => s.text).filter(Boolean);
          if (texts.length) {
            result.positive = texts.join('');
            break;
          }
        }
      }
    }

    // === 策略 3: 查找 "展示任何" / Show Any 节点作为最终输出参考 ===
    if (!result.positive) {
      for (const [nid, node] of Object.entries(nodes)) {
        const ct = (node.class_type || '').toLowerCase();
        if (ct.includes('showany') || ct.includes('show_any') || ct.includes('previewtext')) {
          const inputs = node.inputs || {};
          for (const key of Object.keys(inputs)) {
            const val = inputs[key];
            if (typeof val === 'string' && val.trim().length > 10) {
              result.positive = val.trim();
              break;
            }
            if (Array.isArray(val)) {
              const refId = resolveRef(val);
              const upstream = refId ? nodes[refId] : null;
              if (upstream) {
                const visited = new Set();
                const sources = collectTextSources(nodes, upstream, refId, visited, 0);
                const text = sources.map(s => s.text).join('');
                if (text) { result.positive = text; break; }
              }
            }
          }
          if (result.positive) break;
        }
      }
    }

    // === 模型名提取 ===
    for (const node of Object.values(nodes)) {
      const ct = (node.class_type || '').toLowerCase();
      if (ct.includes('loader') || ct.includes('load')) {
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
  }

  /**
   * 主入口：File/Blob → 提取结果
   * @returns {{isPng, width, height, hasMeta, positive, negative, model, manualPrefix, aiDescription, workflowRaw}}
   */
  async function extract(fileOrBlob) {
    const buf = await fileOrBlob.arrayBuffer();
    const parsed = parsePng(buf);
    if (!parsed.isPng) {
      return { isPng: false, width: 0, height: 0, hasMeta: false, positive: '', negative: '', model: '', manualPrefix: '', aiDescription: '', workflowRaw: '' };
    }
    const out = {
      isPng: true,
      width: parsed.width,
      height: parsed.height,
      hasMeta: false,
      positive: '', negative: '', model: '',
      manualPrefix: '', aiDescription: '',
      workflowRaw: '',
    };
    const rawPrompt = parsed.texts['prompt'];
    if (rawPrompt) {
      try {
        const r = extractFromPromptJson(rawPrompt);
        out.positive = r.positive;
        out.negative = r.negative;
        out.model = r.model;
        out.manualPrefix = r.manualPrefix;
        out.aiDescription = r.aiDescription;
        out.hasMeta = !!(r.positive || r.model);
      } catch (_) { /* JSON 损坏则忽略 */ }
    }
    const rawWf = parsed.texts['workflow'];
    if (rawWf) {
      out.hasMeta = true;
      out.workflowRaw = rawWf.length > 400000 ? rawWf.slice(0, 400000) : rawWf;
    }
    return out;
  }

  window.PNGMeta = { parsePng, extractFromPromptJson, extract };
})();
