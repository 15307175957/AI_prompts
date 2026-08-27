// 检查 设计资源 文件夹与幽灵记录
const fs = require('fs');
const path = require('path');
const ROOT = 'E:/Trae/prompts_web/images';
const target = path.join(ROOT, '设计资源');
console.log('设计资源 exists:', fs.existsSync(target));
if (fs.existsSync(target)) {
  const subs = fs.readdirSync(target, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
  console.log('子文件夹:', subs.join(', '));
  let count = 0;
  const samples = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.toLowerCase().endsWith('.png')) {
        count++;
        if (samples.length < 5) samples.push(path.relative(ROOT, p));
      }
    }
  })(target);
  console.log('PNG 总数:', count);
  console.log('样例:');
  samples.forEach(s => console.log(' ', s));
  // 查找特定文件
  const found = [];
  (function walk2(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk2(p);
      else if (e.name.includes('RandomNoise') && e.name.endsWith('.png')) found.push(path.relative(ROOT, p));
    }
  })(target);
  console.log('RandomNoise 文件在设计资源中:', found.length ? found.join('\n  ') : '无');
}
// 旧位置确认
const old = path.join(ROOT, 'exp_data', '图标', '1012');
console.log('旧位置 exp_data/图标/1012 存在:', fs.existsSync(old));
if (fs.existsSync(old)) console.log('旧位置文件数:', fs.readdirSync(old).length);
