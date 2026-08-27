const fs = require('fs');
const path = require('path');
const ROOT = 'E:/Trae/prompts_web/images';
const dirs = fs.readdirSync(ROOT, { withFileTypes: true }).filter(d => d.isDirectory());
console.log('文件夹总数:', dirs.length);
// 输出所有非常见日期格式的文件夹名（日期格式 YYYY-MM-DD 之外的）
const dateRe = /^\d{4}-\d{2}-\d{2}$/;
const special = dirs.filter(d => !dateRe.test(d.name)).map(d => d.name);
console.log('非日期文件夹:', JSON.stringify(special));
// 输出最后修改的 5 个文件夹（最近整理的）
const withMtime = dirs.map(d => {
  const st = fs.statSync(path.join(ROOT, d.name));
  return { name: d.name, mtime: st.mtimeMs };
}).sort((a, b) => b.mtime - a.mtime).slice(0, 5);
console.log('最近修改的文件夹:');
withMtime.forEach(d => console.log(' ', d.name, new Date(d.mtime).toISOString()));
