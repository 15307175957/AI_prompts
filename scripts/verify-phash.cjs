// 验证 data-images.js 的 phash 字段
const fs = require('fs');
const s = fs.readFileSync('E:/Trae/prompts_web/data-images.js', 'utf8');
const m = s.match(/"phash":"([0-9a-f]{16})"/);
console.log('phash sample:', m ? m[1] : 'NONE');
console.log('file MB:', (s.length / 1048576).toFixed(1));
console.log('records:', (s.match(/"id":/g) || []).length);
console.log('with phash:', (s.match(/"phash":"[0-9a-f]/g) || []).length);
