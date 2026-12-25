// 青农换物圈 - 零依赖 Node.js 网站 (http + node:sqlite)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data.db');
const db = new DatabaseSync(DB_PATH);
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, nickname TEXT UNIQUE, college TEXT, major TEXT, grade TEXT, campus TEXT, pass TEXT, points INTEGER DEFAULT 10, created TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER, created TEXT);
CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, title TEXT, category TEXT, condition TEXT, want TEXT, campus TEXT, dorm TEXT, description TEXT, image TEXT, status TEXT DEFAULT '在换', created TEXT);
CREATE TABLE IF NOT EXISTS intents(id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER, user_id INTEGER, message TEXT, status TEXT DEFAULT '待处理', created TEXT);
CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY AUTOINCREMENT, target_type TEXT, target_id INTEGER, user_id INTEGER, content TEXT, created TEXT);
CREATE TABLE IF NOT EXISTS likes(id INTEGER PRIMARY KEY AUTOINCREMENT, target_type TEXT, target_id INTEGER, user_id INTEGER, UNIQUE(target_type,target_id,user_id));
CREATE TABLE IF NOT EXISTS circles(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, name TEXT, intro TEXT, category TEXT, created TEXT);
CREATE TABLE IF NOT EXISTS circle_members(circle_id INTEGER, user_id INTEGER, UNIQUE(circle_id,user_id));
CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, circle_id INTEGER, board TEXT, title TEXT, content TEXT, created TEXT);
CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, text TEXT, is_read INTEGER DEFAULT 0, created TEXT);
CREATE TABLE IF NOT EXISTS checkins(user_id INTEGER, day TEXT, UNIQUE(user_id,day));
`);
const now = () => new Date().toISOString();
const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
const verify = (pw, stored) => { const [s] = stored.split(':'); return hash(pw, s) === stored; };
const notify = (uid, text) => { if (uid) db.prepare('INSERT INTO notifications(user_id,text,created) VALUES(?,?,?)').run(uid, text, now()); };
const addPoints = (uid, n) => db.prepare('UPDATE users SET points=points+? WHERE id=?').run(n, uid);
const pubUser = u => u && ({ id: u.id, nickname: u.nickname, college: u.college, major: u.major, grade: u.grade, campus: u.campus, points: u.points });

function send(res, code, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 6 * 1024 * 1024) { reject(new Error('文件太大')); req.destroy(); } chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}); } catch { resolve({}); } });
    req.on('error', reject);
  });
}
function authUser(req) {
  const m = (req.headers.cookie || '').match(/session=([a-f0-9]+)/);
  if (!m) return null;
  const s = db.prepare('SELECT user_id FROM sessions WHERE token=?').get(m[1]);
  return s ? db.prepare('SELECT * FROM users WHERE id=?').get(s.user_id) : null;
}
const BAD = ['加微信转账', '先付款', '刷单', '赌博'];
const checkBad = t => BAD.some(w => (t || '').includes(w));

// 智能匹配：给某物品找候选，算分并给理由
function matchesFor(item, limit = 10) {
  const others = db.prepare("SELECT i.*,u.nickname FROM items i JOIN users u ON u.id=i.user_id WHERE i.status='在换' AND i.id!=? AND i.user_id!=?").all(item.id, item.user_id);
  return others.map(o => {
    let score = 0; const reasons = [];
    if (item.want && (o.title.includes(item.want) || o.category === item.want || (o.description || '').includes(item.want))) { score += 50; reasons.push('对方的物品正是你想换的'); }
    if (o.want && (item.title.includes(o.want) || item.category === o.want)) { score += 40; reasons.push('对方正想换你的这类物品'); }
    if (o.campus && o.campus === item.campus) { score += 20; reasons.push('同校区，见面方便'); }
    if (o.category === item.category) { score += 10; reasons.push('同分类'); }
    return { ...o, score, reasons };
  }).filter(o => o.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (!p.startsWith('/api/')) {
      const file = p === '/' ? 'index.html' : p.slice(1);
      const fp = path.join(__dirname, 'public', path.basename(file));
      if (fs.existsSync(fp)) {
        const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.ico': 'image/x-icon' };
        res.writeHead(200, { 'Content-Type': (types[path.extname(fp)] || 'text/plain') + '; charset=utf-8' });
        return res.end(fs.readFileSync(fp));
      }
      res.writeHead(404); return res.end('Not found');
    }
    const me = authUser(req);
    const body = req.method === 'POST' ? await readBody(req) : {};
    const need = () => { if (!me) { send(res, 401, { error: '请先登录' }); return true; } return false; };

    if (p === '/api/register' && req.method === 'POST') {
      const { nickname, password, college, major, grade, campus } = body;
      if (!nickname || !password || password.length < 6) return send(res, 400, { error: '昵称必填，密码至少6位' });
      if (db.prepare('SELECT id FROM users WHERE nickname=?').get(nickname)) return send(res, 400, { error: '昵称已被占用' });
      const r = db.prepare('INSERT INTO users(nickname,college,major,grade,campus,pass,created) VALUES(?,?,?,?,?,?,?)')
        .run(nickname, college || '', major || '', grade || '', campus || '', hash(password), now());
      const token = crypto.randomBytes(32).toString('hex');
      db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(token, r.lastInsertRowid, now());
      return send(res, 200, { user: pubUser(db.prepare('SELECT * FROM users WHERE id=?').get(r.lastInsertRowid)) },
        { 'Set-Cookie': `session=${token}; HttpOnly; Path=/; Max-Age=2592000; SameSite=Lax` });
    }
    if (p === '/api/login' && req.method === 'POST') {
      const u = db.prepare('SELECT * FROM users WHERE nickname=?').get(body.nickname || '');
      if (!u || !verify(body.password || '', u.pass)) return send(res, 400, { error: '昵称或密码不对' });
      const token = crypto.randomBytes(32).toString('hex');
      db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(token, u.id, now());
      return send(res, 200, { user: pubUser(u) }, { 'Set-Cookie': `session=${token}; HttpOnly; Path=/; Max-Age=2592000; SameSite=Lax` });
    }
    if (p === '/api/logout') { const m = (req.headers.cookie || '').match(/session=([a-f0-9]+)/); if (m) db.prepare('DELETE FROM sessions WHERE token=?').run(m[1]); return send(res, 200, { ok: true }, { 'Set-Cookie': 'session=; Path=/; Max-Age=0' }); }
    if (p === '/api/me') return send(res, 200, { user: pubUser(me) });

    if (p === '/api/items' && req.method === 'GET') {
      const q = url.searchParams.get('q') || '', cat = url.searchParams.get('category') || '';
      let rows = db.prepare("SELECT i.*,u.nickname,(SELECT COUNT(*) FROM likes WHERE target_type='item' AND target_id=i.id) like_count FROM items i JOIN users u ON u.id=i.user_id WHERE i.status='在换' ORDER BY i.id DESC").all();
      if (q) rows = rows.filter(r => (r.title + r.description + r.want).includes(q));
      if (cat) rows = rows.filter(r => r.category === cat);
      return send(res, 200, { items: rows });
    }
    if (p === '/api/items' && req.method === 'POST') {
      if (need()) return;
      if (!body.title) return send(res, 400, { error: '物品名称必填' });
      if (checkBad(body.title + body.description)) return send(res, 400, { error: '内容含违规词，已拦截' });
      if (body.image && body.image.length > 3 * 1024 * 1024) return send(res, 400, { error: '图片太大，请压缩到2MB内' });
      const r = db.prepare('INSERT INTO items(user_id,title,category,condition,want,campus,dorm,description,image,created) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(me.id, body.title, body.category || '其他', body.condition || '', body.want || '', body.campus || me.campus || '', body.dorm || '', body.description || '', body.image || '', now());
      addPoints(me.id, 5);
      const item = db.prepare('SELECT * FROM items WHERE id=?').get(r.lastInsertRowid);
      matchesFor(item, 5).forEach(m => notify(m.user_id, `智能匹配：${me.nickname} 发布的「${item.title}」可能适合你（${m.reasons.join('、')}）`));
      return send(res, 200, { item, matches: matchesFor(item) });
    }
    let m;
    if ((m = p.match(/^\/api\/items\/(\d+)$/)) && req.method === 'GET') {
      const item = db.prepare('SELECT i.*,u.nickname FROM items i JOIN users u ON u.id=i.user_id WHERE i.id=?').get(+m[1]);
      if (!item) return send(res, 404, { error: '物品不存在' });
      const comments = db.prepare("SELECT c.*,u.nickname FROM comments c JOIN users u ON u.id=c.user_id WHERE target_type='item' AND target_id=? ORDER BY c.id").all(item.id);
      return send(res, 200, { item, comments, matches: matchesFor(item) });
    }
    if ((m = p.match(/^\/api\/items\/(\d+)\/status$/)) && req.method === 'POST') {
      if (need()) return;
      const item = db.prepare('SELECT * FROM items WHERE id=?').get(+m[1]);
      if (!item || item.user_id !== me.id) return send(res, 403, { error: '只能操作自己的物品' });
      db.prepare('UPDATE items SET status=? WHERE id=?').run(body.status || '已换出', item.id);
      return send(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/api\/items\/(\d+)\/intent$/)) && req.method === 'POST') {
      if (need()) return;
      const item = db.prepare('SELECT * FROM items WHERE id=?').get(+m[1]);
      if (!item) return send(res, 404, { error: '物品不存在' });
      if (item.user_id === me.id) return send(res, 400, { error: '不能和自己交换' });
      db.prepare('INSERT INTO intents(item_id,user_id,message,created) VALUES(?,?,?,?)').run(item.id, me.id, body.message || '', now());
      notify(item.user_id, `${me.nickname} 想和你交换「${item.title}」：${body.message || ''}`);
      return send(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/api\/intents\/(\d+)\/handle$/)) && req.method === 'POST') {
      if (need()) return;
      const it = db.prepare('SELECT t.*,i.user_id owner,i.title FROM intents t JOIN items i ON i.id=t.item_id WHERE t.id=?').get(+m[1]);
      if (!it || it.owner !== me.id) return send(res, 403, { error: '无权处理' });
      db.prepare('UPDATE intents SET status=? WHERE id=?').run(body.accept ? '已接受' : '已婉拒', it.id);
      if (body.accept) { db.prepare("UPDATE items SET status='已换出' WHERE id=?").run(it.item_id); addPoints(me.id, 10); addPoints(it.user_id, 10); }
      notify(it.user_id, `你对「${it.title}」的交换意向${body.accept ? '已被接受，去约当面交换吧' : '被婉拒了'}`);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/my' && req.method === 'GET') {
      if (need()) return;
      return send(res, 200, {
        items: db.prepare('SELECT * FROM items WHERE user_id=? ORDER BY id DESC').all(me.id),
        intents: db.prepare('SELECT t.*,i.title,u.nickname FROM intents t JOIN items i ON i.id=t.item_id JOIN users u ON u.id=t.user_id WHERE i.user_id=? ORDER BY t.id DESC').all(me.id),
        circles: db.prepare('SELECT c.* FROM circles c JOIN circle_members cm ON cm.circle_id=c.id WHERE cm.user_id=?').all(me.id),
      });
    }
    if (p === '/api/comment' && req.method === 'POST') {
      if (need()) return;
      if (checkBad(body.content)) return send(res, 400, { error: '内容含违规词' });
      db.prepare('INSERT INTO comments(target_type,target_id,user_id,content,created) VALUES(?,?,?,?,?)').run(body.target_type, body.target_id, me.id, body.content || '', now());
      return send(res, 200, { ok: true });
    }
    if (p === '/api/like' && req.method === 'POST') {
      if (need()) return;
      try { db.prepare('INSERT INTO likes(target_type,target_id,user_id) VALUES(?,?,?)').run(body.target_type, body.target_id, me.id); }
      catch { db.prepare('DELETE FROM likes WHERE target_type=? AND target_id=? AND user_id=?').run(body.target_type, body.target_id, me.id); }
      return send(res, 200, { ok: true });
    }
    if (p === '/api/circles' && req.method === 'GET') {
      return send(res, 200, { circles: db.prepare('SELECT c.*,u.nickname,(SELECT COUNT(*) FROM circle_members WHERE circle_id=c.id) member_count FROM circles c JOIN users u ON u.id=c.user_id ORDER BY member_count DESC,c.id DESC').all() });
    }
    if (p === '/api/circles' && req.method === 'POST') {
      if (need()) return;
      if (!body.name) return send(res, 400, { error: '圈子名必填' });
      const r = db.prepare('INSERT INTO circles(user_id,name,intro,category,created) VALUES(?,?,?,?,?)').run(me.id, body.name, body.intro || '', body.category || '其他', now());
      db.prepare('INSERT INTO circle_members VALUES(?,?)').run(r.lastInsertRowid, me.id);
      addPoints(me.id, 5);
      return send(res, 200, { circle: db.prepare('SELECT * FROM circles WHERE id=?').get(r.lastInsertRowid) });
    }
    if ((m = p.match(/^\/api\/circles\/(\d+)$/)) && req.method === 'GET') {
      const circle = db.prepare('SELECT c.*,u.nickname FROM circles c JOIN users u ON u.id=c.user_id WHERE c.id=?').get(+m[1]);
      if (!circle) return send(res, 404, { error: '圈子不存在' });
      const posts = db.prepare('SELECT p.*,u.nickname FROM posts p JOIN users u ON u.id=p.user_id WHERE circle_id=? ORDER BY p.id DESC').all(circle.id);
      const joined = me ? !!db.prepare('SELECT 1 FROM circle_members WHERE circle_id=? AND user_id=?').get(circle.id, me.id) : false;
      return send(res, 200, { circle, posts, joined });
    }
    if ((m = p.match(/^\/api\/circles\/(\d+)\/join$/)) && req.method === 'POST') {
      if (need()) return;
      const has = db.prepare('SELECT 1 FROM circle_members WHERE circle_id=? AND user_id=?').get(+m[1], me.id);
      if (has) db.prepare('DELETE FROM circle_members WHERE circle_id=? AND user_id=?').run(+m[1], me.id);
      else db.prepare('INSERT INTO circle_members VALUES(?,?)').run(+m[1], me.id);
      return send(res, 200, { joined: !has });
    }
    if (p === '/api/posts' && req.method === 'POST') {
      if (need()) return;
      if (checkBad(body.title + body.content)) return send(res, 400, { error: '内容含违规词' });
      const r = db.prepare('INSERT INTO posts(user_id,circle_id,board,title,content,created) VALUES(?,?,?,?,?,?)')
        .run(me.id, body.circle_id || null, body.board || '', body.title || '', body.content || '', now());
      addPoints(me.id, 2);
      return send(res, 200, { post: db.prepare('SELECT * FROM posts WHERE id=?').get(r.lastInsertRowid) });
    }
    if (p === '/api/board' && req.method === 'GET') {
      const b = url.searchParams.get('board') || '';
      let rows = db.prepare("SELECT p.*,u.nickname FROM posts p JOIN users u ON u.id=p.user_id WHERE p.board!='' ORDER BY p.id DESC").all();
      if (b) rows = rows.filter(r => r.board === b);
      return send(res, 200, { posts: rows });
    }
    if (p === '/api/feed') {
      return send(res, 200, {
        items: db.prepare("SELECT i.*,u.nickname,(SELECT COUNT(*) FROM likes WHERE target_type='item' AND target_id=i.id) lc FROM items i JOIN users u ON u.id=i.user_id WHERE status='在换' ORDER BY lc DESC,i.id DESC LIMIT 10").all(),
        posts: db.prepare('SELECT p.*,u.nickname FROM posts p JOIN users u ON u.id=p.user_id ORDER BY p.id DESC LIMIT 10').all(),
        recommend: me ? db.prepare("SELECT i.*,u.nickname FROM items i JOIN users u ON u.id=i.user_id WHERE status='在换' AND i.user_id!=? ORDER BY (i.campus=?) DESC,i.id DESC LIMIT 8").all(me.id, me.campus || '') : [],
      });
    }
    if (p === '/api/checkin' && req.method === 'POST') {
      if (need()) return;
      const day = new Date().toISOString().slice(0, 10);
      try { db.prepare('INSERT INTO checkins VALUES(?,?)').run(me.id, day); addPoints(me.id, 5); return send(res, 200, { ok: true, msg: '签到成功 +5积分' }); }
      catch { return send(res, 200, { ok: false, msg: '今天已签到' }); }
    }
    if (p === '/api/leaderboard') return send(res, 200, { users: db.prepare('SELECT nickname,college,points FROM users ORDER BY points DESC LIMIT 20').all() });
    if (p === '/api/notifications' && req.method === 'GET') {
      if (need()) return;
      const rows = db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 50').all(me.id);
      db.prepare('UPDATE notifications SET is_read=1 WHERE user_id=?').run(me.id);
      return send(res, 200, { notifications: rows, unread: rows.filter(r => !r.is_read).length });
    }
    if (p === '/api/matches' && req.method === 'GET') {
      if (need()) return;
      const mine = db.prepare("SELECT * FROM items WHERE user_id=? AND status='在换'").all(me.id);
      return send(res, 200, { groups: mine.map(i => ({ item: i, matches: matchesFor(i) })).filter(g => g.matches.length) });
    }
    return send(res, 404, { error: '接口不存在' });
  } catch (e) { return send(res, 500, { error: e.message }); }
});
server.listen(PORT, () => console.log(`青农换物圈已启动: http://localhost:${PORT}`));
