const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" },
  pingTimeout: 20000,
  pingInterval: 10000
});

app.use(express.json());

// Phục vụ đồng thời thư mục gốc và wwwroot/
const WWWROOT = path.join(__dirname, 'wwwroot');
if (fs.existsSync(WWWROOT)) {
  app.use(express.static(WWWROOT));
}
app.use(express.static(__dirname));
app.use('/rank', express.static(path.join(__dirname, 'rank')));

// ==========================================
// 1. LƯU TRỮ BỀN VỮNG & CHỐNG HỎNG FILE
// ==========================================
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_FILE = path.join(DATA_DIR, 'database.json');
const TEMP_DB_FILE = path.join(DATA_DIR, 'database.tmp.json');
const BACKUP_FILE = path.join(__dirname, 'database.backup.json');

const RANKS = [
  { level: 1, name: "Nhất Chuyển • Sơ Giai", minPts: 0, icon: "1.png" },
  { level: 2, name: "Nhị Chuyển • Cao Giai", minPts: 3, icon: "2.png" },
  { level: 3, name: "Tứ Chuyển • Sơ Giai", minPts: 7, icon: "3.png" },
  { level: 4, name: "Ngũ Chuyển • Cao Giai", minPts: 12, icon: "4.png" },
  { level: 5, name: "Thất Chuyển • Sơ Giai", minPts: 18, icon: "5.png" },
  { level: 6, name: "Bát Chuyển • Cao Giai", minPts: 25, icon: "6.png" },
  { level: 7, name: "Cửu Chuyển • Cao Giai", minPts: 35, icon: "7.png" }
];

function getRankInfo(points) {
  const pts = Math.max(0, Number(points) || 0);
  let current = RANKS[0];
  for (const r of RANKS) {
    if (pts >= r.minPts) current = r;
  }
  return current;
}

function loadDatabase() {
  for (const file of [DB_FILE, BACKUP_FILE]) {
    try {
      if (fs.existsSync(file)) {
        const raw = fs.readFileSync(file, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.users === 'object') {
          return parsed;
        }
      }
    } catch (e) {
      console.error(`Lỗi đọc file ${file}:`, e.message);
    }
  }
  return { users: {}, updatedAt: Date.now() };
}

let db = loadDatabase();
let isDirty = false;

function saveDatabase(force = false) {
  if (!isDirty && !force) return;
  db.updatedAt = Date.now();
  const content = JSON.stringify(db, null, 2);
  try {
    fs.writeFileSync(TEMP_DB_FILE, content, 'utf8');
    fs.renameSync(TEMP_DB_FILE, DB_FILE);
    fs.writeFileSync(BACKUP_FILE, content, 'utf8');
    isDirty = false;
  } catch (e) {
    console.error("Lỗi lưu database:", e.message);
  }
}

setInterval(() => saveDatabase(false), 15000);
process.on('SIGTERM', () => { saveDatabase(true); process.exit(0); });
process.on('SIGINT', () => { saveDatabase(true); process.exit(0); });

// ==========================================
// 2. API ĐĂNG KÝ / ĐĂNG NHẬP / BẢNG XẾP HẠNG
// ==========================================
app.post('/api/register', (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '').trim();

  if (!username || !password) {
    return res.status(400).json({ ok: false, message: "Vui lòng nhập đầy đủ tài khoản và mật khẩu!" });
  }
  if (username.length < 2 || username.length > 20) {
    return res.status(400).json({ ok: false, message: "Tên tài khoản phải từ 2 đến 20 ký tự!" });
  }
  if (!/^[a-zA-Z0-9_À-ỹ\s]+$/.test(username)) {
    return res.status(400).json({ ok: false, message: "Tên tài khoản không được chứa ký tự đặc biệt!" });
  }

  const key = username.toLowerCase();
  if (db.users[key]) {
    return res.status(409).json({ ok: false, message: "Tài khoản này đã tồn tại! Hãy bấm Đăng Nhập." });
  }

  db.users[key] = {
    username,
    password,
    wins: 0,
    losses: 0,
    points: 0,
    createdAt: Date.now()
  };
  isDirty = true;
  saveDatabase(true);

  const u = db.users[key];
  res.json({
    ok: true,
    user: { username: u.username, wins: u.wins, losses: u.losses, points: u.points, rank: getRankInfo(u.points) }
  });
});

app.post('/api/login', (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '').trim();

  if (!username || !password) {
    return res.status(400).json({ ok: false, message: "Vui lòng nhập đầy đủ tài khoản và mật khẩu!" });
  }

  const key = username.toLowerCase();
  const u = db.users[key];
  if (!u) {
    return res.status(404).json({ ok: false, message: "Tài khoản chưa tồn tại! Hãy bấm 'Đăng Ký Tài Khoản Mới'." });
  }
  if (u.password !== password) {
    return res.status(401).json({ ok: false, message: "Sai mật khẩu!" });
  }

  res.json({
    ok: true,
    user: { username: u.username, wins: u.wins, losses: u.losses, points: u.points, rank: getRankInfo(u.points) }
  });
});

app.get('/api/leaderboard', (req, res) => {
  const list = Object.values(db.users)
    .map(u => ({
      username: u.username,
      wins: u.wins || 0,
      losses: u.losses || 0,
      points: u.points || 0,
      rank: getRankInfo(u.points || 0)
    }))
    .sort((a, b) => (b.points - a.points) || (b.wins - a.wins) || (a.losses - b.losses))
    .slice(0, 50);

  res.json({ ok: true, leaderboard: list });
});

// ==========================================
// 3. SOCKET.IO - SẢNH CHỜ, THÁCH ĐẤU & PHÒNG ĐẤU
// ==========================================
const onlineUsers = new Map();
const rooms = new Map();
let chatHistory = [];

// Dọn chat mỗi 5 phút
setInterval(() => {
  chatHistory = [];
  io.emit('clear_chat');
}, 5 * 60 * 1000);

// Dọn rác các phòng đấu đã kết thúc hoặc quá 3 tiếng để chống tràn RAM
setInterval(() => {
  const now = Date.now();
  for (const [roomId, room] of rooms.entries()) {
    if (room.finished || (now - room.createdAt > 3 * 60 * 60 * 1000)) {
      rooms.delete(roomId);
    }
  }
}, 60 * 1000);

function broadcastOnlineList() {
  const list = [];
  for (const [sid, info] of onlineUsers.entries()) {
    const u = db.users[info.username.toLowerCase()];
    list.push({
      socketId: sid,
      username: info.username,
      status: info.roomId ? 'Đang đấu' : 'Đang rảnh',
      wins: u ? u.wins : 0,
      losses: u ? u.losses : 0,
      points: u ? u.points : 0,
      rank: getRankInfo(u ? u.points : 0)
    });
  }
  io.emit('online_users', list);
}

function finalizeMatch(roomId, winnerUsername, loserUsername) {
  const winKey = String(winnerUsername || '').trim().toLowerCase();
  const loseKey = String(loserUsername || '').trim().toLowerCase();

  if (roomId && rooms.has(roomId)) {
    const r = rooms.get(roomId);
    if (r.finished) return;

    const validPlayers = [r.black.toLowerCase(), r.white.toLowerCase()];
    if (!validPlayers.includes(winKey) || !validPlayers.includes(loseKey) || winKey === loseKey) {
      return;
    }
    r.finished = true;
  }

  if (winKey && db.users[winKey]) {
    db.users[winKey].wins = (db.users[winKey].wins || 0) + 1;
    db.users[winKey].points = (db.users[winKey].points || 0) + 1;
    isDirty = true;
  }
  if (loseKey && db.users[loseKey]) {
    db.users[loseKey].losses = (db.users[loseKey].losses || 0) + 1;
    db.users[loseKey].points = Math.max(0, (db.users[loseKey].points || 0) - 1);
    isDirty = true;
  }

  saveDatabase(true);

  io.emit('stats_updated', {
    winner: winKey && db.users[winKey] ? {
      username: db.users[winKey].username,
      wins: db.users[winKey].wins,
      losses: db.users[winKey].losses,
      points: db.users[winKey].points,
      rank: getRankInfo(db.users[winKey].points)
    } : null,
    loser: loseKey && db.users[loseKey] ? {
      username: db.users[loseKey].username,
      wins: db.users[loseKey].wins,
      losses: db.users[loseKey].losses,
      points: db.users[loseKey].points,
      rank: getRankInfo(db.users[loseKey].points)
    } : null
  });
}

io.on('connection', (socket) => {
  socket.on('auth_user', (payload) => {
    const username = String((payload && payload.username) || '').trim();
    if (!username) return;
    const key = username.toLowerCase();
    const u = db.users[key];
    if (!u) return;

    for (const [oldSid, info] of onlineUsers.entries()) {
      if (info.username.toLowerCase() === key && oldSid !== socket.id) {
        onlineUsers.delete(oldSid);
      }
    }

    onlineUsers.set(socket.id, { username: u.username, roomId: null });
    socket.emit('auth_success', {
      username: u.username,
      wins: u.wins,
      losses: u.losses,
      points: u.points,
      rank: getRankInfo(u.points)
    });
    socket.emit('chat_history', chatHistory);
    broadcastOnlineList();
  });

  socket.on('world_chat', (msg) => {
    if (!msg) return;
    const sender = onlineUsers.get(socket.id);
    const name = sender ? sender.username : String(msg.username || 'Khách').slice(0, 20);
    const text = String(msg.text || '').trim().slice(0, 300);
    if (!text) return;

    const item = { username: name, text, time: Date.now() };
    chatHistory.push(item);
    if (chatHistory.length > 50) chatHistory.shift();
    io.emit('world_chat', item);
  });

  socket.on('send_challenge', ({ targetSocketId, size, timeMinutes }) => {
    if (targetSocketId === socket.id) {
      socket.emit('toast', { message: "Không thể tự thách đấu chính mình!" });
      return;
    }
    const from = onlineUsers.get(socket.id);
    const target = onlineUsers.get(targetSocketId);
    if (!from || !target) {
      socket.emit('toast', { message: "Người chơi này đã thoát khỏi sảnh!" });
      return;
    }
    if (from.roomId) {
      socket.emit('toast', { message: "Bạn đang ở trong một trận đấu khác!" });
      return;
    }
    if (target.roomId) {
      socket.emit('toast', { message: `${target.username} đang trong trận khác!` });
      return;
    }

    const boardSize = [9, 13, 19].includes(Number(size)) ? Number(size) : 9;
    const mins = Math.min(180, Math.max(1, Number(timeMinutes) || 5));

    io.to(targetSocketId).emit('receive_challenge', {
      fromSocketId: socket.id,
      fromUsername: from.username,
      size: boardSize,
      timeMinutes: mins
    });
  });

  socket.on('accept_challenge', ({ fromSocketId, size, timeMinutes }) => {
    const challenger = onlineUsers.get(fromSocketId);
    const accepter = onlineUsers.get(socket.id);
    if (!challenger || !accepter) {
      socket.emit('toast', { message: "Đối thủ đã hủy hoặc thoát khỏi sảnh!" });
      return;
    }
    if (challenger.roomId || accepter.roomId) {
      socket.emit('toast', { message: "Một trong hai người chơi đã vào trận khác!" });
      return;
    }

    const roomId = `room_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const boardSize = [9, 13, 19].includes(Number(size)) ? Number(size) : 9;
    const mins = Math.min(180, Math.max(1, Number(timeMinutes) || 5));

    const room = {
      id: roomId,
      size: boardSize,
      timeMinutes: mins,
      black: challenger.username,
      white: accepter.username,
      finished: false,
      createdAt: Date.now()
    };
    rooms.set(roomId, room);

    challenger.roomId = roomId;
    accepter.roomId = roomId;

    const s1 = io.sockets.sockets.get(fromSocketId);
    if (s1) s1.join(roomId);
    socket.join(roomId);

    io.to(fromSocketId).emit('match_start', {
      roomId,
      color: 'black',
      opponent: accepter.username,
      size: boardSize,
      timeMinutes: mins
    });
    socket.emit('match_start', {
      roomId,
      color: 'white',
      opponent: challenger.username,
      size: boardSize,
      timeMinutes: mins
    });

    broadcastOnlineList();
  });

  socket.on('join_room', ({ roomId, username }) => {
    if (!roomId) return;
    socket.join(roomId);
    if (username && db.users[username.toLowerCase()]) {
      onlineUsers.set(socket.id, { username, roomId });
      broadcastOnlineList();
    }
  });

  socket.on('game_move', (data) => {
    if (data && data.roomId) {
      socket.to(data.roomId).emit('game_move', data);
    }
  });

  socket.on('game_pass', (data) => {
    if (data && data.roomId) {
      socket.to(data.roomId).emit('game_pass', data);
    }
  });

  socket.on('game_resign', (data) => {
    if (data && data.roomId) {
      socket.to(data.roomId).emit('game_resign', data);
      const room = rooms.get(data.roomId);
      const sender = onlineUsers.get(socket.id);
      if (room && !room.finished && sender) {
        const loser = sender.username;
        const winner = (room.black.toLowerCase() === loser.toLowerCase()) ? room.white : room.black;
        finalizeMatch(data.roomId, winner, loser);
      }
    }
  });

  socket.on('report_match_result', ({ roomId, winnerUsername, loserUsername }) => {
    finalizeMatch(roomId, winnerUsername, loserUsername);
  });

  socket.on('leave_room', () => {
    const info = onlineUsers.get(socket.id);
    if (info && info.roomId) {
      const roomId = info.roomId;
      const room = rooms.get(roomId);
      if (room && !room.finished) {
        socket.to(roomId).emit('opponent_left', { username: info.username });
      }
      socket.leave(roomId);
      info.roomId = null;
      broadcastOnlineList();
    }
  });

  socket.on('disconnect', () => {
    const info = onlineUsers.get(socket.id);
    if (info && info.roomId) {
      const room = rooms.get(info.roomId);
      if (room && !room.finished) {
        socket.to(info.roomId).emit('opponent_disconnected', { username: info.username });
      }
    }
    onlineUsers.delete(socket.id);
    broadcastOnlineList();
  });
});

app.get('/', (req, res) => {
  const pWww = path.join(WWWROOT, 'index.html');
  res.sendFile(fs.existsSync(pWww) ? pWww : path.join(__dirname, 'index.html'));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server Cờ Vây đang chạy tại cổng ${PORT}`);
});