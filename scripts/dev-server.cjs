// 极简静态服务器（仅本地调试用）
const http = require('http');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.json': 'application/json' };
http.createServer((req, res) => {
  // 按路径段逐段解码：某段含非法百分号编码（如文件名里的 %Random）不影响其他段
  let p = req.url.split('?')[0].split('/').map(seg => {
    try { return decodeURIComponent(seg); } catch (_) { return seg; }
  }).join('/');
  if (p === '/') p = '/index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}).listen(8931, () => console.log('serving on http://localhost:8931'));
process.on('uncaughtException', (err) => console.error('uncaught:', err.message));
