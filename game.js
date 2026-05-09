(function(){
    'use strict';

    // ============ TELEGRAM WEB APP ============
    const tg = window.Telegram?.WebApp;
    if (tg) {
        tg.ready();
        tg.expand();
        tg.enableClosingConfirmation?.();
        tg.setHeaderColor?.('#0a0a0f');
        tg.setBackgroundColor?.('#0a0a0f');
    }

    // ============ CANVAS SETUP ============
    const canvas = document.getElementById('gameCanvas');
    const ctx = canvas.getContext('2d');
    let W, H, scale, offsetX, offsetY;

    function resize() {
        W = window.innerWidth;
        H = window.innerHeight;
        canvas.width = W;
        canvas.height = H;
        canvas.style.width = W + 'px';
        canvas.style.height = H + 'px';

        // Table fits in screen with padding
        const pad = Math.min(W, H) * 0.06;
        const tableW = W - pad * 2;
        const tableH = H - pad * 2 - 100; // leave room for UI
        scale = Math.min(tableW / 1200, tableH / 600);
        offsetX = (W - 1200 * scale) / 2;
        offsetY = (H - 600 * scale) / 2 + 30;
    }
    window.addEventListener('resize', resize);
    resize();

    // ============ CONSTANTS ============
    const TABLE_W = 1200;
    const TABLE_H = 600;
    const BALL_R = 12;
    const POCKET_R = 22;
    const MAX_POWER = 1200;
    const MIN_POWER = 100;
    const STOP_THRESHOLD = 3;
    const FRICTION = 0.985;
    const RAIL_THICK = 28;

    const COLORS = {
        felt: ['#0d3d0d', '#0f4a0f'],
        rail: '#1a1410',
        railLight: '#2a2018',
        cushion: '#3d5c33',
        pocket: '#0a0a0a',
        aim: 'rgba(255,255,255,0.3)',
        cueStick: '#8B5A2B',
        cueTip: '#2a1a0a',
        ball: {
            0: '#ffffff', // cue
            1: '#e62e2e', // red
            2: '#ffcc00', // yellow
            3: '#2eb82e', // green
            4: '#8B4513', // brown
            5: '#226ee6', // blue
            6: '#ff6699', // pink
            7: '#111111', // black
            8: '#222222', // 8-ball
        },
        ballStripe: {
            2: '#ffcc00', 4: '#8B4513', 6: '#ff6699', 8: '#ffffff',
        }
    };

    // ============ AUDIO ============
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    let audioCtx;
    function playSound(type) {
        if (!audioCtx) audioCtx = new AudioCtx();
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        const now = audioCtx.currentTime;
        if (type === 'hit') {
            osc.type = 'sine';
            osc.frequency.setValueAtTime(800, now);
            osc.frequency.exponentialRampToValueAtTime(200, now + 0.1);
            gain.gain.setValueAtTime(0.3, now);
            gain.gain.exponentialRampToValueAtTime(0.01, now + 0.1);
            osc.start(now); osc.stop(now + 0.1);
        } else if (type === 'pocket') {
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(400, now);
            osc.frequency.exponentialRampToValueAtTime(100, now + 0.3);
            gain.gain.setValueAtTime(0.25, now);
            gain.gain.exponentialRampToValueAtTime(0.01, now + 0.3);
            osc.start(now); osc.stop(now + 0.3);
        } else if (type === 'win') {
            osc.type = 'sine';
            osc.frequency.setValueAtTime(523, now);
            gain.gain.setValueAtTime(0.2, now);
            gain.gain.exponentialRampToValueAtTime(0.01, now + 0.5);
            osc.start(now); osc.stop(now + 0.5);
        }
    }

    // ============ STATE ============
    const State = {
        MENU: 0, AIMING: 1, CHARGING: 2, SHOT: 3, SETTLING: 4, GAMEOVER: 5
    };
    let state = State.MENU;
    let balls = [];
    let cueBall = null;
    let currentPlayer = 0; // 0=human, 1=AI
    let playerScore = 0, aiScore = 0;
    let cueDir = { x: 1, y: 0 };
    let cuePower = 0;
    let isCharging = false;
    let chargeStart = 0;
    let chargeDuration = 2000;
    let aimStart = null;
    let touchPos = { x: 0, y: 0 };
    let aiDifficulty = 0.65;
    let gameMode = 0; // 0=1v1, 1=vsAI

    // ============ BALL CLASS ============
    class Ball {
        constructor(x, y, type, num) {
            this.x = x; this.y = y;
            this.vx = 0; this.vy = 0;
            this.type = type;
            this.num = num || 0;
            this.r = BALL_R;
            this.active = true;
            this.pocketed = false;
        }
        update() {
            if (!this.active || this.pocketed) return;
            this.x += this.vx;
            this.y += this.vy;
            this.vx *= FRICTION;
            this.vy *= FRICTION;
            const spd = Math.hypot(this.vx, this.vy);
            if (spd < STOP_THRESHOLD) { this.vx = 0; this.vy = 0; }

            // Cushion bounce
            if (this.x - this.r < RAIL_THICK) {
                this.x = RAIL_THICK + this.r;
                this.vx = Math.abs(this.vx) * 0.85;
            }
            if (this.x + this.r > TABLE_W - RAIL_THICK) {
                this.x = TABLE_W - RAIL_THICK - this.r;
                this.vx = -Math.abs(this.vx) * 0.85;
            }
            if (this.y - this.r < RAIL_THICK) {
                this.y = RAIL_THICK + this.r;
                this.vy = Math.abs(this.vy) * 0.85;
            }
            if (this.y + this.r > TABLE_H - RAIL_THICK) {
                this.y = TABLE_H - RAIL_THICK - this.r;
                this.vy = -Math.abs(this.vy) * 0.85;
            }

            // Pocket detection
            const pockets = [
                { x: 0, y: 0 }, { x: TABLE_W / 2, y: 0 }, { x: TABLE_W, y: 0 },
                { x: 0, y: TABLE_H }, { x: TABLE_W / 2, y: TABLE_H }, { x: TABLE_W, y: TABLE_H }
            ];
            for (const p of pockets) {
                const d = Math.hypot(this.x - p.x, this.y - p.y);
                if (d < POCKET_R + this.r * 0.5) {
                    this.pocketed = true;
                    this.active = false;
                    onPocketed(this);
                    return;
                }
            }
        }
        draw(ctx) {
            if (!this.active || this.pocketed) return;
            const cx = this.x * scale + offsetX;
            const cy = this.y * scale + offsetY;
            const r = this.r * scale;

            // Shadow
            ctx.beginPath();
            ctx.arc(cx + r * 0.15, cy + r * 0.15, r, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(0,0,0,0.3)';
            ctx.fill();

            // Ball body
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            const grad = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.3, r * 0.1, cx, cy, r);
            grad.addColorStop(0, lighten(COLORS.ball[this.type] || '#999', 40));
            grad.addColorStop(1, COLORS.ball[this.type] || '#999');
            ctx.fillStyle = grad;
            ctx.fill();

            // Highlight
            ctx.beginPath();
            ctx.arc(cx - r * 0.35, cy - r * 0.35, r * 0.25, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(255,255,255,0.4)';
            ctx.fill();

            // Number
            if (this.type >= 1 && this.type <= 8) {
                ctx.fillStyle = this.type === 8 ? '#fff' : '#fff';
                ctx.font = `bold ${Math.max(8, r * 0.8)}px sans-serif`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(this.type, cx, cy);
            }
        }
    }

    // ============ UTILS ============
    function lighten(hex, amt) {
        const num = parseInt(hex.replace('#', ''), 16);
        const r = Math.min(255, (num >> 16) + amt);
        const g = Math.min(255, ((num >> 8) & 0xFF) + amt);
        const b = Math.min(255, (num & 0xFF) + amt);
        return `rgb(${r},${g},${b})`;
    }

    function dist(a, b) {
        return Math.hypot(a.x - b.x, a.y - b.y);
    }

    function allStopped() {
        return balls.every(b => !b.active || b.pocketed || Math.hypot(b.vx, b.vy) < STOP_THRESHOLD);
    }

    // ============ GAME LOGIC ============
    function createRack() {
        balls = [];
        // Cue ball
        cueBall = new Ball(300, TABLE_H / 2, 0, 0);
        balls.push(cueBall);

        // Rack (triangle)
        const cx = TABLE_W - 250, cy = TABLE_H / 2;
        const types = [1,2,3,4,5,6,7,8,1,2,1,3,1,2,8];
        let idx = 0;
        for (let row = 0; row < 5; row++) {
            for (let col = 0; col <= row; col++) {
                const bx = cx + row * BALL_R * 2 * 0.866;
                const by = cy + (col - row / 2) * BALL_R * 2;
                if (idx < types.length) {
                    balls.push(new Ball(bx, by, types[idx], types[idx]));
                    idx++;
                }
            }
        }
    }

    function onPocketed(ball) {
        playSound('pocket');
        const points = {1:1, 2:2, 3:3, 4:4, 5:5, 6:6, 7:7, 8:8}[ball.type] || 0;
        if (ball.type === 0) {
            // Foul - respawn cue ball
            setTimeout(() => { respawnCueBall(); }, 300);
            return;
        }
        if (ball.type === 8) {
            // 8-ball ends game
            if (currentPlayer === 0) playerScore += 100; else aiScore += 100;
            endGame();
            return;
        }
        if (currentPlayer === 0) playerScore += points; else aiScore += points;
        updateUI();
    }

    function respawnCueBall() {
        cueBall.x = 300; cueBall.y = TABLE_H / 2;
        cueBall.vx = 0; cueBall.vy = 0;
        cueBall.active = true; cueBall.pocketed = false;
    }

    function ballCollisions() {
        for (let i = 0; i < balls.length; i++) {
            for (let j = i + 1; j < balls.length; j++) {
                const a = balls[i], b = balls[j];
                if (!a.active || a.pocketed || !b.active || b.pocketed) continue;
                const d = dist(a, b);
                if (d < a.r + b.r && d > 0) {
                    // Separate
                    const overlap = (a.r + b.r - d) / 2;
                    const nx = (b.x - a.x) / d;
                    const ny = (b.y - a.y) / d;
                    a.x -= nx * overlap; a.y -= ny * overlap;
                    b.x += nx * overlap; b.y += ny * overlap;

                    // Bounce
                    const dvx = b.vx - a.vx, dvy = b.vy - a.vy;
                    const dot = dvx * nx + dvy * ny;
                    a.vx += dot * nx * 0.95; a.vy += dot * ny * 0.95;
                    b.vx -= dot * nx * 0.95; b.vy -= dot * ny * 0.95;

                    playSound('hit');
                }
            }
        }
    }

    function endTurn() {
        currentPlayer = 1 - currentPlayer;
        state = State.AIMING;
        cuePower = 0; isCharging = false;
        updateUI();
        if (currentPlayer === 1 && gameMode === 1) {
            setTimeout(aiTakeTurn, 800);
        }
    }

    function endGame() {
        state = State.GAMEOVER;
        playSound('win');
        const winner = playerScore > aiScore ? 'ПОБЕДА!' : aiScore > playerScore ? 'ПОРАЖЕНИЕ' : 'НИЧЬЯ';
        const emoji = playerScore >= aiScore ? '🏆' : '😿';
        document.getElementById('winnerText').textContent = winner;
        document.getElementById('winnerEmoji').textContent = emoji;
        document.getElementById('finalScore').textContent = `${playerScore} — ${aiScore}`;
        document.getElementById('gameOverScreen').classList.remove('hidden');
        document.getElementById('gameUI').classList.add('hidden');
    }

    function checkWinner() {
        const coloredLeft = balls.filter(b => b.active && b.type !== 0 && b.type !== 8).length;
        if (coloredLeft <= 0) return true;
        const eight = balls.find(b => b.active && b.type === 8);
        if (!eight) return true;
        return false;
    }

    // ============ AI ============
    function aiTakeTurn() {
        if (state !== State.AIMING || !cueBall.active) return;
        // Simple AI: find nearest ball, aim at it with toward nearest pocket
        const targets = balls.filter(b => b.active && b !== cueBall);
        if (targets.length === 0) { endTurn(); return; }

        let best = { dir: { x: 1, y: 0 }, power: 500, score: -999 };
        const angles = 24;
        for (let i = 0; i < angles; i++) {
            const ang = (Math.PI * 2 / angles) * i;
            const dir = { x: Math.cos(ang), y: Math.sin(ang) };
            // Raycast to first ball
            let hitBall = null, hitT = 999;
            for (const b of targets) {
                // circle-line intersection
                const oc = { x: cueBall.x - b.x, y: cueBall.y - b.y };
                const b2 = 2 * (oc.x * dir.x + oc.y * dir.y);
                const c = oc.x * oc.x + oc.y * oc.y - (BALL_R * 2) * (BALL_R * 2);
                const disc = b2 * b2 - 4 * c;
                if (disc >= 0) {
                    const t = (-b2 - Math.sqrt(disc)) / 2;
                    if (t > 0 && t < hitT) { hitT = t; hitBall = b; }
                }
            }
            let score = 0;
            if (hitBall) {
                const hitX = cueBall.x + dir.x * hitT;
                const hitY = cueBall.y + dir.y * hitT;
                // Check which pocket is nearest to hit ball after bounce
                const pockets = [
                    { x: 0, y: 0 }, { x: TABLE_W / 2, y: 0 }, { x: TABLE_W, y: 0 },
                    { x: 0, y: TABLE_H }, { x: TABLE_W / 2, y: TABLE_H }, { x: TABLE_W, y: TABLE_H }
                ];
                let bestPocket = 999;
                for (const p of pockets) {
                    const d = Math.hypot(hitBall.x - p.x, hitBall.y - p.y);
                    if (d < bestPocket) bestPocket = d;
                }
                score = 1000 / (bestPocket + 10);
                // Prefer medium power
                score += 20;
            }
            // Add noise for imperfect AI
            score += (Math.random() - 0.5) * 60 * (1 - aiDifficulty);
            if (score > best.score) {
                best = { dir, power: 500 + Math.random() * 400, score };
            }
        }
        cueDir = best.dir;
        cuePower = best.power;
        executeShot();
    }

    // ============ INPUT ============
    function toTable(px, py) {
        return { x: (px - offsetX) / scale, y: (py - offsetY) / scale };
    }

    canvas.addEventListener('pointerdown', e => {
        e.preventDefault();
        if (state !== State.AIMING || currentPlayer !== 0) return;
        const p = toTable(e.clientX, e.clientY);
        aimStart = { x: e.clientX, y: e.clientY };
        touchPos = p;
        startCharging();
    });

    canvas.addEventListener('pointermove', e => {
        e.preventDefault();
        const p = toTable(e.clientX, e.clientY);
        touchPos = p;
        if (state === State.AIMING && currentPlayer === 0 && cueBall.active) {
            cueDir = { x: p.x - cueBall.x, y: p.y - cueBall.y };
            const len = Math.hypot(cueDir.x, cueDir.y);
            if (len > 0) { cueDir.x /= len; cueDir.y /= len; }
        }
    });

    canvas.addEventListener('pointerup', e => {
        e.preventDefault();
        if (state === State.CHARGING && currentPlayer === 0) {
            executeShot();
        }
        aimStart = null;
    });

    function startCharging() {
        state = State.CHARGING;
        isCharging = true;
        chargeStart = performance.now();
        cuePower = MIN_POWER;
    }

    function executeShot() {
        if (cuePower <= 0 || !cueBall.active) { cancelCharge(); return; }
        isCharging = false;
        state = State.SHOT;
        cueBall.vx = cueDir.x * cuePower * 0.015;
        cueBall.vy = cueDir.y * cuePower * 0.015;
        playSound('hit');
    }

    window.cancelCharge = function() {
        isCharging = false;
        state = State.AIMING;
        cuePower = 0;
        updateUI();
    };

    // ============ UI ============
    function updateUI() {
        document.getElementById('turnLabel').textContent = currentPlayer === 0 ? 'ВАШ ХОД' : 'ХОД AI';
        document.getElementById('scoreLabel').textContent = `${playerScore} — ${aiScore}`;
        const pb = document.getElementById('powerBar');
        if (isCharging && state === State.CHARGING) {
            const elapsed = performance.now() - chargeStart;
            const ratio = Math.min(elapsed / chargeDuration, 1);
            pb.style.width = (ratio * 100) + '%';
        } else {
            pb.style.width = '0%';
        }
    }

    window.showMenu = function() {
        state = State.MENU;
        document.getElementById('menuScreen').classList.remove('hidden');
        document.getElementById('gameUI').classList.add('hidden');
        document.getElementById('gameOverScreen').classList.add('hidden');
        document.getElementById('tutorialScreen').classList.add('hidden');
    };

    window.startGame = function(mode) {
        gameMode = mode;
        playerScore = 0; aiScore = 0; currentPlayer = 0;
        createRack();
        state = State.AIMING;
        document.getElementById('menuScreen').classList.add('hidden');
        document.getElementById('gameUI').classList.remove('hidden');
        document.getElementById('gameOverScreen').classList.add('hidden');
        updateUI();
    };

    window.restartGame = function() {
        document.getElementById('gameOverScreen').classList.add('hidden');
        startGame(gameMode);
    };

    window.showTutorial = function() {
        document.getElementById('tutorialScreen').classList.remove('hidden');
        document.getElementById('menuScreen').classList.add('hidden');
    };

    window.hideTutorial = function() {
        document.getElementById('tutorialScreen').classList.add('hidden');
        document.getElementById('menuScreen').classList.remove('hidden');
    };

    // ============ DRAW ============
    function drawTable() {
        // Felt (gradient)
        const pad = RAIL_THICK;
        const grad = ctx.createLinearGradient(offsetX, offsetY, offsetX + TABLE_W * scale, offsetY + TABLE_H * scale);
        grad.addColorStop(0, COLORS.felt[0]);
        grad.addColorStop(1, COLORS.felt[1]);
        ctx.fillStyle = grad;
        ctx.fillRect(offsetX + pad * scale, offsetY + pad * scale,
            (TABLE_W - pad * 2) * scale, (TABLE_H - pad * 2) * scale);

        // Center spot
        ctx.beginPath();
        ctx.arc(offsetX + (TABLE_W / 2) * scale, offsetY + (TABLE_H / 2) * scale, 3 * scale, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.15)';
        ctx.fill();

        // Head string
        ctx.strokeStyle = 'rgba(255,255,255,0.1)';
        ctx.lineWidth = 1 * scale;
        ctx.beginPath();
        ctx.moveTo(offsetX + (TABLE_W / 4) * scale, offsetY + pad * scale);
        ctx.lineTo(offsetX + (TABLE_W / 4) * scale, offsetY + (TABLE_H - pad) * scale);
        ctx.stroke();

        // Rails
        const r = RAIL_THICK * scale;
        const corners = [
            [offsetX, offsetY, offsetX + TABLE_W * scale, offsetY + r], // top
            [offsetX, offsetY + (TABLE_H - RAIL_THICK) * scale, offsetX + TABLE_W * scale, offsetY + TABLE_H * scale], // bottom
            [offsetX, offsetY, offsetX + r, offsetY + TABLE_H * scale], // left
            [offsetX + (TABLE_W - RAIL_THICK) * scale, offsetY, offsetX + TABLE_W * scale, offsetY + TABLE_H * scale], // right
        ];
        for (const c of corners) {
            ctx.fillStyle = COLORS.rail;
            ctx.fillRect(c[0], c[1], c[2] - c[0], c[3] - c[1]);
            // Bevel highlight
            ctx.fillStyle = COLORS.railLight;
            ctx.fillRect(c[0], c[1], c[2] - c[0], 2 * scale);
        }

        // Pockets
        const pockets = [
            { x: 0, y: 0 }, { x: TABLE_W / 2, y: 0 }, { x: TABLE_W, y: 0 },
            { x: 0, y: TABLE_H }, { x: TABLE_W / 2, y: TABLE_H }, { x: TABLE_W, y: TABLE_H }
        ];
        for (const p of pockets) {
            ctx.beginPath();
            ctx.arc(offsetX + p.x * scale, offsetY + p.y * scale, POCKET_R * scale, 0, Math.PI * 2);
            ctx.fillStyle = COLORS.pocket;
            ctx.fill();
            // Inner shadow
            ctx.beginPath();
            ctx.arc(offsetX + p.x * scale, offsetY + p.y * scale, POCKET_R * scale * 0.7, 0, Math.PI * 2);
            ctx.fillStyle = '#000';
            ctx.fill();
        }
    }

    function drawCue() {
        if (state === State.SHOT || !cueBall.active) return;
        const cx = cueBall.x * scale + offsetX;
        const cy = cueBall.y * scale + offsetY;
        const pull = isCharging ? (cuePower / MAX_POWER) * 80 * scale : 0;
        const len = 140 * scale;
        const tipLen = 15 * scale;
        const ang = Math.atan2(cueDir.y, cueDir.x);

        // Stick body
        ctx.save();
        ctx.translate(cx - cueDir.x * (40 * scale + pull), cy - cueDir.y * (40 * scale + pull));
        ctx.rotate(ang);

        // Shadow
        ctx.fillStyle = 'rgba(0,0,0,0.3)';
        ctx.fillRect(-len, 4, len, 7 * scale);

        // Wood shaft
        ctx.fillStyle = COLORS.cueStick;
        ctx.fillRect(-len, -3.5 * scale, len - tipLen, 7 * scale);

        // Tip
        ctx.fillStyle = COLORS.cueTip;
        ctx.fillRect(-tipLen, -4 * scale, tipLen, 8 * scale);

        // Ferrule
        ctx.fillStyle = '#ddd';
        ctx.fillRect(-tipLen - 3 * scale, -2.5 * scale, 3 * scale, 5 * scale);

        ctx.restore();

        // Aim line
        if (state === State.AIMING || state === State.CHARGING) {
            ctx.save();
            ctx.setLineDash([6 * scale, 4 * scale]);
            ctx.strokeStyle = COLORS.aim;
            ctx.lineWidth = 1.5 * scale;
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + cueDir.x * 200 * scale, cy + cueDir.y * 200 * scale);
            ctx.stroke();
            ctx.restore();
        }
    }

    function drawChicoAvatar() {
        // Draw a cute pixel-art style lizard in bottom-right corner
        const ax = W - 90, ay = H - 130;
        const s = 0.6; // scale of avatar
        ctx.save();
        ctx.translate(ax, ay);
        ctx.scale(s, s);

        // Body (orange)
        ctx.fillStyle = '#ff7733';
        ctx.beginPath();
        ctx.ellipse(50, 80, 35, 45, 0, 0, Math.PI * 2);
        ctx.fill();

        // Head
        ctx.fillStyle = '#ff8833';
        ctx.beginPath();
        ctx.ellipse(50, 30, 32, 28, 0, 0, Math.PI * 2);
        ctx.fill();

        // Eyes
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(38, 22, 10, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(62, 22, 10, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#00ccff';
        ctx.beginPath(); ctx.arc(40, 24, 5, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(60, 24, 5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#111';
        ctx.beginPath(); ctx.arc(40, 24, 2.5, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(60, 24, 2.5, 0, Math.PI * 2); ctx.fill();

        // Smile
        ctx.strokeStyle = '#cc3300';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(50, 38, 12, 0.1 * Math.PI, 0.9 * Math.PI);
        ctx.stroke();

        // Cap
        ctx.fillStyle = '#cc2222';
        ctx.beginPath();
        ctx.ellipse(50, 5, 30, 12, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillRect(20, -8, 60, 16);
        ctx.fillStyle = '#aa1111';
        ctx.beginPath();
        ctx.ellipse(55, 12, 25, 6, 0, 0, Math.PI * 2);
        ctx.fill();

        // Flannel shirt (simplified)
        ctx.fillStyle = '#aa3322';
        ctx.fillRect(20, 60, 60, 30);
        ctx.fillStyle = '#ff6644';
        ctx.fillRect(20, 60, 60, 4);
        ctx.fillRect(20, 72, 60, 4);
        ctx.fillRect(20, 84, 60, 4);

        // Arms
        ctx.fillStyle = '#ff7733';
        ctx.beginPath(); ctx.ellipse(15, 65, 8, 20, -0.3, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.ellipse(85, 65, 8, 20, 0.3, 0, Math.PI * 2); ctx.fill();

        // Tail
        ctx.fillStyle = '#ff7733';
        ctx.beginPath();
        ctx.moveTo(35, 120);
        ctx.quadraticCurveTo(20, 150, 5, 130);
        ctx.quadraticCurveTo(15, 110, 40, 115);
        ctx.fill();

        // Spikes on tail
        ctx.fillStyle = '#cc5522';
        ctx.beginPath();
        ctx.moveTo(25, 125); ctx.lineTo(18, 118); ctx.lineTo(30, 122);
        ctx.moveTo(18, 135); ctx.lineTo(10, 128); ctx.lineTo(22, 132);
        ctx.fill();

        ctx.restore();
    }

    // ============ MAIN LOOP ============
    function update(dt) {
        if (state === State.CHARGING && isCharging) {
            const elapsed = performance.now() - chargeStart;
            const ratio = Math.min(elapsed / chargeDuration, 1);
            cuePower = MIN_POWER + (MAX_POWER - MIN_POWER) * ratio;
            updateUI();
        }

        if (state === State.SHOT) {
            for (const b of balls) b.update();
            ballCollisions();
            if (allStopped()) {
                state = State.SETTLING;
                setTimeout(() => {
                    if (checkWinner()) endGame();
                    else endTurn();
                }, 400);
            }
        }
    }

    function draw() {
        ctx.clearRect(0, 0, W, H);

        // Background
        ctx.fillStyle = '#0a0a0f';
        ctx.fillRect(0, 0, W, H);

        if (state === State.MENU || state === State.GAMEOVER) {
            drawChicoAvatar();
            return;
        }

        drawTable();
        for (const b of balls) b.draw(ctx);
        drawCue();
        drawChicoAvatar();
    }

    let lastTime = performance.now();
    function loop(now) {
        const dt = now - lastTime;
        lastTime = now;
        update(dt);
        draw();
        requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);

    // Start in menu
    showMenu();

})();
