const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(__dirname, { index: 'index1.html' }));

// ==========================================
// 1. LƯU TRỮ DỮ LIỆU VĨNH VIỄN TRÊN SERVER
// ==========================================
const DATA_FILE = path.join(__dirname, 'users_data.json');
let users = {};

function loadUsers() {
    try {
        if (fs.existsSync(DATA_FILE)) {
            const raw = fs.readFileSync(DATA_FILE, 'utf8');
            users = JSON.parse(raw) || {};
            // Đảm bảo dữ liệu cũ tương thích với hệ thống Rank mới
            for (const u of Object.keys(users)) {
                if (typeof users[u].rank !== 'number') users[u].rank = 1;
                if (typeof users[u].rankWins !== 'number') users[u].rankWins = 0;
                if (typeof users[u].score !== 'number') users[u].score = 0;
            }
        }
    } catch (err) {
        console.error('Lỗi đọc file users_data.json:', err);
        users = {};
    }
}

function saveUsers() {
    try {
        fs.writeFileSync(DATA_FILE, JSON.stringify(users, null, 2), 'utf8');
    } catch (err) {
        console.error('Lỗi ghi file users_data.json:', err);
    }
}

loadUsers();

// ==========================================
// 2. HỆ THỐNG 7 BẬC RANK (KHÔNG CỘNG DỒN WIN)
// ==========================================
// Hạng 1: 4 win | Hạng 2: 5 win | Hạng 3: 5 win | Hạng 4: 5 win | Hạng 5: 6 win | Hạng 6: 7 win | Hạng 7: 7 win
const RANK_REQUIREMENTS = {
    1: 4,
    2: 5,
    3: 5,
    4: 5,
    5: 6,
    6: 7,
    7: 7
};

function applyMatchRankResult(winnerName, loserName) {
    if (users[winnerName]) {
        const w = users[winnerName];
        w.score = (w.score || 0) + 1;
        w.rank = w.rank || 1;
        w.rankWins = (w.rankWins || 0) + 1;

        const reqWins = RANK_REQUIREMENTS[w.rank] || 7;
        if (w.rank < 7 && w.rankWins >= reqWins) {
            // Đủ số win yêu cầu -> Lên hạng tiếp theo và reset số win của hạng mới về 0 (không cộng dồn)
            w.rank += 1;
            w.rankWins = 0;
        } else if (w.rank === 7 && w.rankWins > reqWins) {
            w.rankWins = reqWins;
        }
    }

    if (users[loserName]) {
        const l = users[loserName];
        l.rank = l.rank || 1;
        // Thua 1 trận bị trừ 1 win trong hạng hiện tại (không âm dưới 0)
        l.rankWins = Math.max(0, (l.rankWins || 0) - 1);
    }

    saveUsers();
}

function getLeaderboardData() {
    return Object.entries(users)
        .map(([username, data]) => {
            const rank = data.rank || 1;
            const rankWins = data.rankWins || 0;
            const reqWins = RANK_REQUIREMENTS[rank] || 7;
            return {
                username,
                rank,
                rankWins,
                reqWins,
                score: data.score || 0
            };
        })
        .sort((a, b) => {
            if (b.rank !== a.rank) return b.rank - a.rank;
            if (b.rankWins !== a.rankWins) return b.rankWins - a.rankWins;
            return b.score - a.score;
        });
}

const onlinePlayers = {};
const games = {};

function broadcastOnlineList() {
    const list = [];
    for (const [socketId, info] of Object.entries(onlinePlayers)) {
        if (!info.inGame && users[info.username]) {
            const u = users[info.username];
            const rank = u.rank || 1;
            list.push({
                socketId,
                username: info.username,
                score: u.score || 0,
                rank,
                rankWins: u.rankWins || 0,
                reqWins: RANK_REQUIREMENTS[rank] || 7,
                isFocused: info.isFocused
            });
        }
    }
    io.emit('onlineList', list);
    io.emit('leaderboardUpdate', getLeaderboardData());
}

const DEFAULT_SIZE = 9;
const DEFAULT_INITIAL_TIME = 480; // Mặc định 8 phút = 480 giây
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const cloneBoard = (b) => b.map(row => [...row]);
const boardsEqual = (b1, b2) => b1 && b2 && JSON.stringify(b1) === JSON.stringify(b2);

function formatDurationLabel(seconds) {
    if (seconds >= 3600) {
        const hrs = Math.round(seconds / 3600);
        return `${hrs} tiếng`;
    }
    const mins = Math.round(seconds / 60);
    return `${mins} phút`;
}

function getGroupAndLiberties(board, startCol, startRow) {
    const size = board.length;
    const color = board[startCol][startRow];
    const visited = Array.from({ length: size }, () => Array(size).fill(false));
    const group = [];
    const liberties = new Set();
    const queue = [[startCol, startRow]];
    visited[startCol][startRow] = true;

    while (queue.length > 0) {
        const [c, r] = queue.shift();
        group.push([c, r]);
        for (const [dc, dr] of DIRS) {
            const nc = c + dc, nr = r + dr;
            if (nc >= 0 && nc < size && nr >= 0 && nr < size) {
                if (board[nc][nr] === 0) {
                    liberties.add(`${nc},${nr}`);
                } else if (board[nc][nr] === color && !visited[nc][nr]) {
                    visited[nc][nr] = true;
                    queue.push([nc, nr]);
                }
            }
        }
    }
    return { group, liberties: liberties.size };
}

function simulateMove(srcBoard, srcPrevBoard, col, row, color) {
    const size = srcBoard.length;
    if (col < 0 || col >= size || row < 0 || row >= size) return { ok: false, msg: 'Tọa độ không hợp lệ!' };
    if (srcBoard[col][row] !== 0) return { ok: false, msg: 'Ô này đã có quân!' };

    const nextBoard = cloneBoard(srcBoard);
    nextBoard[col][row] = color;
    const opponent = color === 1 ? 2 : 1;
    let capturedCount = 0;

    for (const [dc, dr] of DIRS) {
        const nc = col + dc, nr = row + dr;
        if (nc >= 0 && nc < size && nr >= 0 && nr < size && nextBoard[nc][nr] === opponent) {
            const { group, liberties } = getGroupAndLiberties(nextBoard, nc, nr);
            if (liberties === 0) {
                capturedCount += group.length;
                for (const [gc, gr] of group) nextBoard[gc][gr] = 0;
            }
        }
    }

    const selfCheck = getGroupAndLiberties(nextBoard, col, row);
    if (capturedCount === 0 && selfCheck.liberties === 0) {
        return { ok: false, msg: 'Nước đi tự sát không hợp lệ!' };
    }

    if (boardsEqual(nextBoard, srcPrevBoard)) {
        return { ok: false, msg: 'Phạm luật Cướp cờ (Ko)! Hãy đánh chỗ khác trước.' };
    }

    return { ok: true, nextBoard, capturedCount };
}

function hasAnyLegalMove(game, color) {
    const size = game.size || game.board.length;
    for (let c = 0; c < size; c++) {
        for (let r = 0; r < size; r++) {
            if (game.board[c][r] === 0 && simulateMove(game.board, game.prevBoard, c, r, color).ok) {
                return true;
            }
        }
    }
    return false;
}

function getLiveTimeLeft(game) {
    const elapsed = (Date.now() - game.lastTurnAt) / 1000;
    return {
        1: game.turn === 1 ? Math.max(0, game.timeLeft[1] - elapsed) : game.timeLeft[1],
        2: game.turn === 2 ? Math.max(0, game.timeLeft[2] - elapsed) : game.timeLeft[2]
    };
}

function tryPlayMove(game, col, row, color) {
    const sim = simulateMove(game.board, game.prevBoard, col, row, color);
    if (!sim.ok) return sim;

    const live = getLiveTimeLeft(game);
    game.timeLeft[1] = live[1];
    game.timeLeft[2] = live[2];
    game.lastTurnAt = Date.now();

    game.prevBoard = cloneBoard(game.board);
    game.board = sim.nextBoard;
    game.captures[color] += sim.capturedCount;
    game.lastMove = { col, row };
    game.turn = color === 1 ? 2 : 1;
    game.passCount = 0;
    return { ok: true };
}

function calculateTerritoryScore(game) {
    const size = game.size || game.board.length;
    const visited = Array.from({ length: size }, () => Array(size).fill(false));
    let blackTerritory = 0, whiteTerritory = 0;

    for (let c = 0; c < size; c++) {
        for (let r = 0; r < size; r++) {
            if (game.board[c][r] === 0 && !visited[c][r]) {
                const region = [];
                const borders = new Set();
                const queue = [[c, r]];
                visited[c][r] = true;

                while (queue.length > 0) {
                    const [cc, cr] = queue.shift();
                    region.push([cc, cr]);
                    for (const [dc, dr] of DIRS) {
                        const nc = cc + dc, nr = cr + dr;
                        if (nc >= 0 && nc < size && nr >= 0 && nr < size) {
                            if (game.board[nc][nr] === 0 && !visited[nc][nr]) {
                                visited[nc][nr] = true;
                                queue.push([nc, nr]);
                            } else if (game.board[nc][nr] !== 0) {
                                borders.add(game.board[nc][nr]);
                            }
                        }
                    }
                }
                if (borders.size === 1) {
                    if (borders.has(1)) blackTerritory += region.length;
                    if (borders.has(2)) whiteTerritory += region.length;
                }
            }
        }
    }
    return {
        blackTotal: blackTerritory + game.captures[1],
        whiteTotal: whiteTerritory + game.captures[2] + 6.5
    };
}

function finishMatch(roomId, winner, loser, reason) {
    const game = games[roomId];
    if (!game) return;
    delete games[roomId];

    // Cập nhật điểm, bậc Rank và số win (thắng +1, thua -1, không cộng dồn khi lên hạng)
    applyMatchRankResult(winner, loser);

    const wData = users[winner] || { score: 0, rank: 1, rankWins: 0 };
    const lData = users[loser] || { score: 0, rank: 1, rankWins: 0 };

    io.to(roomId).emit('matchOver', {
        winner,
        loser,
        reason,
        winnerNewScore: wData.score,
        winnerRank: wData.rank,
        winnerRankWins: wData.rankWins,
        winnerReqWins: RANK_REQUIREMENTS[wData.rank] || 7,
        loserRank: lData.rank,
        loserRankWins: lData.rankWins,
        loserReqWins: RANK_REQUIREMENTS[lData.rank] || 7
    });

    io.emit('leaderboardUpdate', getLeaderboardData());
}

setInterval(() => {
    for (const [roomId, game] of Object.entries(games)) {
        const live = getLiveTimeLeft(game);
        const timeText = formatDurationLabel(game.initialTime || DEFAULT_INITIAL_TIME);
        if (game.turn === 1 && live[1] <= 0) {
            finishMatch(roomId, game.white, game.black, `${game.black} (Đen) đã hết ${timeText} thời gian!`);
        } else if (game.turn === 2 && live[2] <= 0) {
            finishMatch(roomId, game.black, game.white, `${game.white} (Trắng) đã hết ${timeText} thời gian!`);
        }
    }
}, 500);

io.on('connection', (socket) => {
    socket.emit('leaderboardUpdate', getLeaderboardData());

    socket.on('auth', ({ username, password, isRegister }, cb) => {
        username = (username || '').trim();
        if (!username || !password) return cb({ ok: false, msg: 'Vui lòng nhập đủ tên và mật khẩu!' });

        if (isRegister) {
            if (users[username]) return cb({ ok: false, msg: 'Tên tài khoản đã tồn tại!' });
            users[username] = { password, score: 0, rank: 1, rankWins: 0 };
            saveUsers();
            return cb({
                ok: true,
                msg: 'Tạo tài khoản thành công! Bắt đầu ở Hạng 1 (0/4 win)',
                score: 0,
                rank: 1,
                rankWins: 0,
                reqWins: RANK_REQUIREMENTS[1]
            });
        } else {
            if (!users[username] || users[username].password !== password) {
                return cb({ ok: false, msg: 'Sai tên tài khoản hoặc mật khẩu!' });
            }
            const u = users[username];
            const rank = u.rank || 1;
            return cb({
                ok: true,
                score: u.score || 0,
                rank,
                rankWins: u.rankWins || 0,
                reqWins: RANK_REQUIREMENTS[rank] || 7
            });
        }
    });

    socket.on('getUserProfile', ({ username }, cb) => {
        if (!username || !users[username]) return cb && cb({ ok: false });
        const u = users[username];
        const rank = u.rank || 1;
        cb && cb({
            ok: true,
            score: u.score || 0,
            rank,
            rankWins: u.rankWins || 0,
            reqWins: RANK_REQUIREMENTS[rank] || 7
        });
    });

    socket.on('getLeaderboard', (cb) => {
        cb && cb(getLeaderboardData());
    });

    socket.on('setTabActive', ({ username, active }) => {
        if (!username || !users[username]) return;
        onlinePlayers[socket.id] = {
            username,
            inGame: onlinePlayers[socket.id]?.inGame || false,
            isFocused: active
        };
        broadcastOnlineList();
    });

    socket.on('sendInvite', ({ targetSocketId, fromUsername, boardSize, timeSeconds, modeLabel }) => {
        if (onlinePlayers[targetSocketId] && !onlinePlayers[targetSocketId].inGame) {
            io.to(targetSocketId).emit('receiveInvite', {
                fromSocketId: socket.id,
                fromUsername,
                fromScore: users[fromUsername]?.score || 0,
                fromRank: users[fromUsername]?.rank || 1,
                boardSize: boardSize || DEFAULT_SIZE,
                timeSeconds: timeSeconds || DEFAULT_INITIAL_TIME,
                modeLabel: modeLabel || '9x9 - 8 phút'
            });
        }
    });

    socket.on('acceptInvite', ({ fromSocketId, myUsername, boardSize, timeSeconds }) => {
        const challenger = onlinePlayers[fromSocketId];
        if (!challenger) return;

        const validSizes = [9, 13, 19];
        const size = validSizes.includes(Number(boardSize)) ? Number(boardSize) : DEFAULT_SIZE;
        const initialTime = Number(timeSeconds) > 0 ? Number(timeSeconds) : DEFAULT_INITIAL_TIME;

        const roomId = `room_${Date.now()}`;
        games[roomId] = {
            size,
            initialTime,
            board: Array.from({ length: size }, () => Array(size).fill(0)),
            prevBoard: null,
            turn: 1,
            black: challenger.username,
            white: myUsername,
            captures: { 1: 0, 2: 0 },
            lastMove: null,
            passCount: 0,
            timeLeft: { 1: initialTime, 2: initialTime },
            lastTurnAt: Date.now()
        };

        onlinePlayers[fromSocketId].inGame = true;
        if (onlinePlayers[socket.id]) onlinePlayers[socket.id].inGame = true;
        broadcastOnlineList();

        io.to(fromSocketId).emit('gameStart', { roomId, color: 1, opponent: myUsername, boardSize: size, timeSeconds: initialTime });
        io.to(socket.id).emit('gameStart', { roomId, color: 2, opponent: challenger.username, boardSize: size, timeSeconds: initialTime });
    });

    socket.on('joinGameRoom', ({ roomId, username }) => {
        const game = games[roomId];
        if (!game) return socket.emit('gameNotFound');
        socket.join(roomId);
        socket.emit('syncBoard', {
            ...game,
            timeLeft: getLiveTimeLeft(game)
        });
    });

    socket.on('playMove', ({ roomId, col, row, username }) => {
        const game = games[roomId];
        if (!game) return;
        const playerColor = game.black === username ? 1 : (game.white === username ? 2 : 0);
        if (playerColor !== game.turn) return;

        const res = tryPlayMove(game, col, row, playerColor);
        if (!res.ok) return socket.emit('invalidMove', res.msg);

        io.to(roomId).emit('syncBoard', {
            ...game,
            timeLeft: getLiveTimeLeft(game)
        });

        if (!hasAnyLegalMove(game, game.turn)) {
            const loserName = game.turn === 1 ? game.black : game.white;
            const winnerName = game.turn === 1 ? game.white : game.black;
            finishMatch(roomId, winnerName, loserName, `${loserName} không còn nước đi hợp lệ!`);
        }
    });

    socket.on('passTurn', ({ roomId, username }) => {
        const game = games[roomId];
        if (!game) return;
        const playerColor = game.black === username ? 1 : 2;
        if (playerColor !== game.turn) return;

        const live = getLiveTimeLeft(game);
        game.timeLeft[1] = live[1];
        game.timeLeft[2] = live[2];
        game.lastTurnAt = Date.now();

        game.passCount++;
        if (game.passCount >= 2) {
            const score = calculateTerritoryScore(game);
            const winner = score.blackTotal > score.whiteTotal ? game.black : game.white;
            const loser = winner === game.black ? game.white : game.black;
            finishMatch(roomId, winner, loser, `Đất + Tù binh — Đen: ${score.blackTotal} | Trắng: ${score.whiteTotal} (gồm 6.5 Komi)`);
        } else {
            game.turn = playerColor === 1 ? 2 : 1;
            io.to(roomId).emit('syncBoard', {
                ...game,
                timeLeft: getLiveTimeLeft(game)
            });
        }
    });

    socket.on('claimTimeout', ({ roomId, loserColor }) => {
        const game = games[roomId];
        if (!game) return;
        const live = getLiveTimeLeft(game);
        const timeText = formatDurationLabel(game.initialTime || DEFAULT_INITIAL_TIME);
        if (loserColor === 1 && live[1] <= 0.5) {
            finishMatch(roomId, game.white, game.black, `${game.black} (Đen) đã hết ${timeText} thời gian!`);
        } else if (loserColor === 2 && live[2] <= 0.5) {
            finishMatch(roomId, game.black, game.white, `${game.white} (Trắng) đã hết ${timeText} thời gian!`);
        }
    });

    socket.on('resignGame', ({ roomId, username }) => {
        const game = games[roomId];
        if (!game) return;
        const winner = game.black === username ? game.white : game.black;
        finishMatch(roomId, winner, username, `${username} đã đầu hàng`);
    });

    socket.on('disconnect', () => {
        delete onlinePlayers[socket.id];
        broadcastOnlineList();
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server chạy tại http://localhost:${PORT}`));

