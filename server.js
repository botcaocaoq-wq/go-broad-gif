const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" }
});

app.use(express.json());
app.use(express.static(__dirname));

// ==========================================
// 1. LƯU TRỮ BỀN VỮNG (TÀI KHOẢN & RANK)
// ==========================================
// Hỗ trợ cấu hình DATA_DIR qua biến môi trường (VD: gắn Persistent Disk /var/data trên Render)
// Ngoài ra tự động đồng bộ dự phòng giữa nhiều vị trí để chống mất dữ liệu khi cập nhật/khởi động lại
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_FILE = path.join(DATA_DIR, 'database.json');
const BACKUP_FILE = path.join(__dirname, 'database.backup.json');

// Hệ thống Rank theo điểm thắng thua (Win +1, Lose -1)
// 1.png (Sơ Nhập) -> 7.png (Kỳ Thánh)
const RANKS = [
  { level: 1, name: "Sơ Nhập", minPts: 0, icon: "1.png" },
  { level: 2, name: "Học Đồ", minPts: 3, icon: "2.png" },
  { level: 3, name: "Kỳ Thủ", minPts: 7, icon: "3.png" },
  { level: 4, name: "Cao Thủ", minPts: 12, icon: "4.png" },
  { level: 5, name: "Đại Sư", minPts: 18, icon: "5.png" },
  { level: 6, name: "Tông Sư", minPts: 25, icon: "6.png" },
  { level: 7, name: "Kỳ Thánh", minPts: 35, icon: "7.png" }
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
      console.error("Lỗi đọc DB từ", file, e.message);
    }
  }
  return { users: {}, updatedAt: Date.now() };
}

let db = loadDatabase();

function saveDatabase() {
  db.updatedAt = Date.now();
  const content = JSON.stringify(db, null, 2);
  try {
    fs.writeFileSync(DB_FILE, content, 'utf8');
  } catch (e) {
    console.error("Lỗi ghi DB_FILE:", e.message);
  }
  try {
    fs.writeFileSync(BACKUP_FILE, content, 'utf8');
  } catch (e) {
    console.error("Lỗi ghi BACKUP_FILE:", e.message);
  }
}

// Lưu định kỳ mỗi 30 giây & trước khi server tắt (khi deploy/update)
setInterval(saveDatabase, 30000);
process.on('SIGTERM', () => { saveDatabase(); process.exit(0); });
process.on('SIGINT', () => { saveDatabase(); process.exit(0); });

// ==========================================
// 2. API ĐĂNG KÝ / ĐĂNG NHẬP / BẢNG XẾP HẠNG / BACKUP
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
  saveDatabase();

  const u = db.users[key];
  const rank = getRankInfo(u.points);
  res.json({
    ok: true,
    user: {
      username: u.username,
      wins: u.wins,
      losses: u.losses,
      points: u.points,
      rank
    }
  });
});

app.post('/api/login', (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '').trim();

  if (!username || !password) {
    return res.status(400).json({ ok: false, message: "Vui lòng nhập tài khoản và mật khẩu!" });
  }

  const key = username.toLowerCase();
  const u = db.users[key];
  if (!u) {
    return res.status(404).json({ ok: false, message: "Tài khoản chưa tồn tại! Hãy bấm 'Đăng Ký Tài Khoản Mới'." });
  }
  if (u.password !== password) {
    return res.status(401).json({ ok: false, message: "Sai mật khẩu!" });
  }

  const rank = getRankInfo(u.points);
  res.json({
    ok: true,
    user: {
      username: u.username,
      wins: u.wins,
      losses: u.losses,
      points: u.points,
      rank
    }
  });
});

// Lấy thông tin 1 người chơi
app.get('/api/profile/:username', (req, res) => {
  const key = String(req.params.username || '').trim().toLowerCase();
  const u = db.users[key];
  if (!u) return res.status(404).json({ ok: false, message: "Không tìm thấy người chơi" });
  res.json({
    ok: true,
    user: {
      username: u.username,
      wins: u.wins,
      losses: u.losses,
      points: u.points,
      rank: getRankInfo(u.points)
    }
  });
});

// Bảng xếp hạng Win/Thua & Rank
app.get('/api/leaderboard', (req, res) => {
  const list = Object.values(db.users)
    .map(u => ({
      username: u.username,
      wins: u.wins || 0,
      losses: u.losses || 0,
      points: u.points || 0,
      rank: getRankInfo(u.points || 0)
    }))
    .sort((a, b) => (b.points - a.points) || (b.wins - a.wins) || (a.losses - b.losses));

  res.json({ ok: true, leaderboard: list });
});

// API Xuất / Nhập dữ liệu thủ công (đề phòng Render Free Tier xóa đĩa cứng khi redeploy)
app.get('/api/export-db', (req, res) => {
  res.json({ ok: true, data: db });
});

app.post('/api/import-db', (req, res) => {
  const incoming = req.body && req.body.users ? req.body : (req.body && req.body.data);
  if (!incoming || typeof incoming.users !== 'object') {
    return res.status(400).json({ ok: false, message: "Dữ liệu sao lưu không hợp lệ!" });
  }
  for (const [key, val] of Object.entries(incoming.users)) {
    if (val && val.username && val.password) {
      db.users[key.toLowerCase()] = {
        username: val.username,
        password: val.password,
        wins: Number(val.wins) || 0,
        losses: Number(val.losses) || 0,
        points: Math.max(0, Number(val.points) || 0),
        createdAt: val.createdAt || Date.now()
      };
    }
  }
  saveDatabase();
  res.json({ ok: true, count: Object.keys(db.users).length });
});

// ==========================================
// 3. SOCKET.IO - SẢNH CHỜ, THÁCH ĐẤU & CẬP NHẬT WIN/LOSE
// ==========================================
const onlineUsers = new Map(); // socket.id -> { username, roomId, status }
const rooms = new Map();       // roomId -> { id, size, timeMinutes, black, white, state, finished }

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

io.on('connection', (socket) => {
  // Đăng nhập socket
  socket.on('auth_user', (payload) => {
    const username = String((payload && payload.username) || '').trim();
    if (!username) return;
    const key = username.toLowerCase();
    const u = db.users[key];
    if (!u) {
      socket.emit('auth_error', { message: "Tài khoản không tồn tại trên máy chủ!" });
      return;
    }
    onlineUsers.set(socket.id, { username: u.username, roomId: null });
    socket.emit('auth_success', {
      username: u.username,
      wins: u.wins,
      losses: u.losses,
      points: u.points,
      rank: getRankInfo(u.points)
    });
    broadcastOnlineList();
  });

  // Chat sảnh chung
  socket.on('world_chat', (msg) => {
    const sender = onlineUsers.get(socket.id);
    const name = sender ? sender.username : (msg.username || 'Khách');
    const text = String(msg.text || '').trim().slice(0, 300);
    if (!text) return;
    io.emit('world_chat', { username: name, text, time: Date.now() });
  });

  // Gửi lời mời thách đấu
  socket.on('send_challenge', ({ targetSocketId, size, timeMinutes }) => {
    const from = onlineUsers.get(socket.id);
    const target = onlineUsers.get(targetSocketId);
    if (!from || !target) return;
    if (target.roomId) {
      socket.emit('toast', { message: `${target.username} đang trong trận khác!` });
      return;
    }
    io.to(targetSocketId).emit('receive_challenge', {
      fromSocketId: socket.id,
      fromUsername: from.username,
      size: Number(size) || 19,
      timeMinutes: Number(timeMinutes) || 15
    });
  });

  // Chấp nhận thách đấu -> Tạo phòng chơi
  socket.on('accept_challenge', ({ fromSocketId, size, timeMinutes }) => {
    const challenger = onlineUsers.get(fromSocketId);
    const accepter = onlineUsers.get(socket.id);
    if (!challenger || !accepter) return;

    const roomId = `room_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const boardSize = [9, 13, 19].includes(Number(size)) ? Number(size) : 19;
    const mins = Number(timeMinutes) || 15;

    const room = {
      id: roomId,
      size: boardSize,
      timeMinutes: mins,
      black: challenger.username,
      white: accepter.username,
      finished: false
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

  // Tham gia lại phòng nếu tải lại trang bàn cờ
  socket.on('join_room', ({ roomId, username }) => {
    if (!roomId) return;
    socket.join(roomId);
    if (username && db.users[username.toLowerCase()]) {
      onlineUsers.set(socket.id, { username, roomId });
      broadcastOnlineList();
    }
  });

  // Đồng bộ nước đi / xóa nước đi / đầu hàng
  socket.on('game_move', (data) => {
    if (data && data.roomId) {
      socket.to(data.roomId).emit('game_move', data);
    }
  });

  socket.on('game_undo', (data) => {
    if (data && data.roomId) {
      socket.to(data.roomId).emit('game_undo', data);
    }
  });

  // Kết thúc trận & Cộng +1 Win / Trừ -1 Lose vĩnh viễn trên Server
  socket.on('report_match_result', ({ roomId, winnerUsername, loserUsername }) => {
    const winKey = String(winnerUsername || '').trim().toLowerCase();
    const loseKey = String(loserUsername || '').trim().toLowerCase();

    if (roomId && rooms.has(roomId)) {
      const r = rooms.get(roomId);
      if (r.finished) return; // Tránh cộng trùng 2 lần
      r.finished = true;
    }

    if (winKey && db.users[winKey]) {
      db.users[winKey].wins = (db.users[winKey].wins || 0) + 1;
      db.users[winKey].points = (db.users[winKey].points || 0) + 1;
    }
    if (loseKey && db.users[loseKey]) {
      db.users[loseKey].losses = (db.users[loseKey].losses || 0) + 1;
      db.users[loseKey].points = Math.max(0, (db.users[loseKey].points || 0) - 1);
    }

    saveDatabase();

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
  });

  socket.on('leave_room', () => {
    const info = onlineUsers.get(socket.id);
    if (info && info.roomId) {
      socket.leave(info.roomId);
      info.roomId = null;
      broadcastOnlineList();
    }
  });

  socket.on('disconnect', () => {
    onlineUsers.delete(socket.id);
    broadcastOnlineList();
  });
});

// Route mặc định
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server Cờ Vây đang chạy tại cổng ${PORT} | Kho lưu trữ: ${DB_FILE}`);
});