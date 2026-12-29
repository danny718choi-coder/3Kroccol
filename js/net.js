import { validateGameState } from './state.js';

(function(){
'use strict';

window.openOnlineMenu = window.openOnlineMenu || function(){
    alert('線上功能需要網路連線到 PeerJS CDN，請檢查網路後重試。');
};
window.openModeMenu = window.openModeMenu || function(){
    // ...move the local-only mode menu definition here so it always exists
};

/* ---------- ICE config (same as card game) ---------- */
const TURN_URLS = [
    'turn:standard.relay.metered.ca:80',
    'turn:standard.relay.metered.ca:443',
    'turn:standard.relay.metered.ca:443?transport=tcp'
];
const TURN_USERNAME   = 'e3e90f451b9d9e99194a0ea9';
const TURN_CREDENTIAL = 'TDrNr91YZ2HoRbA8';
const ICE_SERVERS_CONFIG = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        ...TURN_URLS.map(u => ({ urls: u, username: TURN_USERNAME, credential: TURN_CREDENTIAL }))
    ],
    iceCandidatePoolSize: 10
};

/* ---------- Net state ---------- */
const net = {
    peer: null, conn: null,
    isHost: false, isGuest: false,
    applyingRemote: false,
    roomCode: null, myName: null, remoteName: null,
    broadcastTimer: null, broadcastDelay: 60,
    _suppressBroadcast: false,
    debug: false,
    _seq: 0, _stateVer: 0, _lastAppliedVer: 0, _pending: new Map(),

    // ★ NEW: control mode — 'shared' (both can act anytime) or 'turn' (only active side)
    controlMode: 'shared'
};
window.__net = net;

/* ---------- Control mode helpers ---------- */
function isSharedMode(){ return net.controlMode === 'shared'; }
function isTurnMode(){   return net.controlMode === 'turn'; }
function setControlMode(mode){
    if (mode !== 'shared' && mode !== 'turn') return;
    net.controlMode = mode;
    try { sessionStorage.setItem('caowei_ctrlMode', mode); } catch(e){ console.warn('[net] ignored error:', e); }
    // Host informs guest
    if (net.isHost && net.conn && net.conn.open){
        try { net.conn.send({ type:'CONTROL_MODE', mode }); } catch(e){ console.warn('[net] ignored error:', e); }
    }
    // Refresh any open menu so the toggle reflects the new state
    if (window.openOnlineMenu && document.getElementById('__online_modal__') &&
        document.getElementById('__online_modal__').style.display === 'flex'){
        window.openOnlineMenu();
    }
    netToast('🎮 模式：' + (mode === 'shared' ? '自由操作' : '輪流操作'), '#7cff7c');
}
/* Restore saved preference on page load */
(function(){
    try {
        const saved = sessionStorage.getItem('caowei_ctrlMode');
        if (saved === 'shared' || saved === 'turn') net.controlMode = saved;
    } catch(e){ console.warn('[net] ignored error:', e); }
})();
/* Actions allowed regardless of turn state (utility only) */
const ALWAYS_ALLOWED = [
    'togglePool','toggleRuleLang','toggleRuleText','toggleCoordDebug',
    'openSettings','openGameRules','openSave','openLoad',
    'undoLastStep','changeScore',
    'retreatInvaders',   // ★ both sides can retreat during a battle
    'openKangCaoUI','closeKangCaoUI','rollKangCaoPopup','passKangCaoReroll',
    'selectKangCaoFaction','deployKangCaoTroop','healKangCaoTroop',
    'selectKangCaoTroopOnMap','useKangCaoStrategist','passKangCao',
    'selectBattleStriker','rollBattleDie','rollAllBattleDice',
    'rerollBattleMiniDie','useBattleStrategist','applyBattleDamageTo',
    'confirmBattleDice','battleAdjustHp','handleBattleRetreat','closeBattleUI'
];

/* Which side is currently allowed to perform real game actions */
function sideOfCurrentTurn() {
    // true = 曹操方 (blue visuals), false = 反曹方 (red visuals)
    return typeof isCaoCaoTurn === 'boolean' ? isCaoCaoTurn : true;
}

/* Can the LOCAL player perform this action right now?
   Used by sendAction on the guest side. */
function actionAllowedForMe(action) {
    if (ALWAYS_ALLOWED.includes(action)) return true;
    if (isSharedMode()) return true;          // ★ shared → anyone
    const turnIsCao = sideOfCurrentTurn();
    const iAmCao = net.isHost;                // host = 曹操方, guest = 反曹方
    return turnIsCao === iAmCao;
}

/* Can the GUEST (the remote sender) perform this action right now?
   Used by the host when it receives an ACTION message. */
function guestCanAct(action) {
    if (ALWAYS_ALLOWED.includes(action)) return true;
    if (isSharedMode()) return true;          // ★ shared → anyone
    const turnIsCao = sideOfCurrentTurn();
    return turnIsCao === false;               // guest is always 反曹
}
/* ---------- debug toast ---------- */
function netToast(msg, color){
    if (!net.debug) return;
    let el = document.getElementById('__net_toast__');
    if (!el){
        el = document.createElement('div');
        el.id = '__net_toast__';
        el.style.cssText = 'position:fixed;bottom:20px;right:20px;background:rgba(0,0,0,.92);color:#7cff7c;padding:8px 14px;border:1px solid #44ff88;border-radius:6px;font-family:monospace;font-size:12px;z-index:99998;pointer-events:none;max-width:300px;line-height:1.5;';
        document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.color = color || '#7cff7c';
    el.style.borderColor = color || '#44ff88';
    clearTimeout(el._hide);
    el._hide = setTimeout(()=>{ try{ el.remove(); }catch(e){ console.warn('[net] ignored error:', e); } }, 2200);
}

function log(...a){ if (net.debug) console.log('[net]', ...a); }

/* ---------- helpers ---------- */
function makeRoomCode(){
    const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s=''; for(let i=0;i<6;i++) s+=chars[Math.floor(Math.random()*chars.length)];
    return s;
}

/* Identify a DOM element with a stable descriptor so the other side can find it */
function describeEl(el){
    if (!el || typeof el !== 'object' || el.nodeType !== 1) return null;
    const info = { __dom:true };
    if (el.id) info.id = el.id;
    if (el.dataset && el.dataset.troop) info.troop = el.dataset.troop;
    if (el.classList){
        if (el.classList.contains('dice')){
            info.diceIndex = Array.from(document.querySelectorAll('.dice')).indexOf(el);
        }
        // chess pieces: identify by faction so we find the right one on the other side
        const factions = ['liubei','liubiao','zhangxiu','zhangyang','yuanshu','lvbu'];
        for (const f of factions){
            if (el.classList.contains('piece-'+f)) { info.pieceFaction = f; break; }
        }
        // strategist pieces: identify by faction + name
        if (el.classList.contains('strategist-piece')){
            const sf = el.dataset && el.dataset.faction;
            if (sf) info.strategistFaction = sf;
            const spans = el.querySelectorAll('.strategist-inner span');
            if (spans.length) info.strategistName = Array.from(spans).map(s=>s.textContent).join('');
        }
    }
    return info;
}

function resolveEl(info){
    if (!info || !info.__dom) return null;
    if (info.diceIndex !== undefined){
        return document.querySelectorAll('.dice')[info.diceIndex] || null;
    }
    if (info.strategistName){
        let found = null;
        document.querySelectorAll('.strategist-piece:not(.kc-strat-clone)').forEach(p => {
            const spans = p.querySelectorAll('.strategist-inner span');
            const nm = Array.from(spans).map(s=>s.textContent).join('');
            if (nm === info.strategistName) found = p;
        });
        if (found) return found;
    }
    if (info.pieceFaction){
        return document.querySelector('.chess-piece.piece-'+info.pieceFaction+':not(.kc-chess-clone)') || null;
    }
    if (info.troop) return document.getElementById('tw-'+info.troop);
    if (info.id) return document.getElementById(info.id);
    return null;
}

/* Serialize a single argument for the wire */
function serializeArg(a){
    if (a === null || a === undefined) return a;
    if (typeof a === 'function') return null;
    if (typeof a !== 'object') return a;

    // DOM element?
    if (a.nodeType === 1) return describeEl(a);

    // Event object?  (has preventDefault and stopPropagation)
    if (typeof a.stopPropagation === 'function' || typeof a.preventDefault === 'function'){
        return { __event:true, button:(typeof a.button==='number'?a.button:0), key:(a.key||'') };
    }

    // Plain arrays / objects → shallow copy (deep for safety)
    try {
        return JSON.parse(JSON.stringify(a));
    } catch(e){
        return null;
    }
}

/* Restore a single argument received from the wire */
function deserializeArg(a){
    if (!a || typeof a !== 'object') return a;
    if (a.__dom) return resolveEl(a);
    if (a.__event){
        // Dummy event so functions calling e.stopPropagation() don't crash
        return {
            stopPropagation(){},
            preventDefault(){},
            button: a.button || 0,
            key: a.key || '',
            target: null,
            currentTarget: null,
            _dummy: true
        };
    }
    return a;
}

/* ---------- broadcast ---------- */
net.scheduleBroadcast = function(){
    if (!net.isHost || !net.conn || !net.conn.open) return;
    if (net._suppressBroadcast) return;
    if (net.broadcastTimer) clearTimeout(net.broadcastTimer);
    net.broadcastTimer = setTimeout(()=>{ net.broadcastTimer=null; net.broadcastNow(); }, net.broadcastDelay);
};
net.broadcastNow = function(){
    if (!net.isHost || !net.conn || !net.conn.open) return;
    try {
        const state = window.captureGameState();
        const ver = ++net._stateVer;
        net.conn.send({ type:'STATE', ver, state: JSON.stringify(state) });
    } catch(e){ console.warn('[net] broadcast failed', e); }
};

/* ---------- send action (guest) ---------- */
net.sendAction = function(name, args){
    if (!net.isGuest || !net.conn || !net.conn.open) return;

    if (!actionAllowedForMe(name)){
        netToast('⏳ 不是你的回合', '#ffb347');
        return;
    }
    try {
        const seq = ++net._seq;
        const safe = args.map(serializeArg);
        net.conn.send({ type:'ACTION', seq, action:name, args:safe });
        net._pending.set(seq, { action:name, ts:Date.now() });
        netToast('→ ' + name + ' #' + seq, '#7cff7c');
        log('sent:', seq, name, safe);
        // Safety: if no ACK in 3s, warn
        setTimeout(()=>{
            if (net._pending.has(seq)) {
                netToast('⚠️ ' + name + ' 未收到回應', '#ffb347');
                net._pending.delete(seq);
            }
        }, 3000);
    } catch(e){ console.warn('[net] sendAction failed', e); netToast('send failed: '+name, '#ff8080'); }
};

/* ---------- action wrapper ---------- */
const NET_ACTIONS = [
    'handleResetClick','performReset','continueSavedGame','undoLastStep',
    'toggleTurn','advanceRoundState','changeScore',
    'rollDice','rollMultipleDice','rollKangCao',
    'handleProvinceClick','handleTargetClick','handlePieceClick',
    /* ★ `handleTroopClick` MUST be relayed, otherwise the guest's click
         only mutates its own `selectedTroops`. When the guest then clicks
         a province, `handleProvinceClick` runs on the HOST where
         `selectedTroops` is still empty → the move is silently ignored.
         Relaying it keeps the selection state on the authoritative side. */
    'handleTroopClick',
    'flipStrategist','flipEmperor',
    'changeTroopHp',
    'dropTroopOnProvince','dropTroopOnExternal','dropTroopOnPool',
    'togglePool','resolveKangCaoSelection',
    'retreatInvaders',
    'openKangCaoUI','closeKangCaoUI','rollKangCaoPopup','passKangCaoReroll',
    'selectKangCaoFaction','deployKangCaoTroop','healKangCaoTroop',
    'selectKangCaoTroopOnMap','useKangCaoStrategist','passKangCao',
    'selectBattleStriker','rollBattleDie','rollAllBattleDice',
    'rerollBattleMiniDie','useBattleStrategist','applyBattleDamageTo',
    'confirmBattleDice','battleAdjustHp','handleBattleRetreat','closeBattleUI'
];

/* ★ Actions that are "local selection" — the guest must ALSO run them locally,
     otherwise:
       (a) the guest sees no immediate feedback, and
       (b) the original's `e.stopPropagation()` never runs, so the click
           bubbles up to the parent province / column handler. That parent
           handler fires a second relayed action which immediately CLEARS
           the just-made selection (this was the "visitor can't select" bug).
     Running the original locally fixes both, and state sync afterwards
     reconciles any divergence. */
const GUEST_LOCAL_ACTIONS = new Set(['handleTroopClick','handlePieceClick']);

NET_ACTIONS.forEach(name=>{
    const orig = window[name];
    if (typeof orig !== 'function') { console.warn('[net] missing action:', name); return; }
    window[name] = function(...args){
        if (net.isGuest && !net.applyingRemote){
            if (GUEST_LOCAL_ACTIONS.has(name)){
                /* Run locally first — instant visual feedback +
                   stopPropagation fires so no parent handler double-fires. */
                try { orig.apply(this, args); }
                catch(e){ console.warn('[net] local apply failed (' + name + '):', e); }
            } else {
                /* Still stop bubbling for non-local actions — a troop click
                   must not also trigger the province click handler. */
                for (const arg of args){
                    if (arg && typeof arg === 'object' && typeof arg.stopPropagation === 'function'){
                        try { arg.stopPropagation(); } catch(e){ console.warn('[net] ignored error:', e); }
                    }
                }
            }
            net.sendAction(name, args);
            return;
        }
        const r = orig.apply(this, args);
        if (net.isHost) net.scheduleBroadcast();
        return r;
    };
});

/* heartbeat: any autosave trigger also pushes a broadcast (host only) */
const _origAutoSave = window.scheduleAutoSave;
if (typeof _origAutoSave === 'function'){
    window.scheduleAutoSave = function(){
        _origAutoSave.apply(this, arguments);
        if (net.isHost) net.scheduleBroadcast();
    };
}

/* ---------- sync 抗曹 highlights after state arrives ---------- */
let _lastKangcaoSig = '';
const _origApplyState = window.applyGameState;
if (typeof _origApplyState === 'function'){
    window.applyGameState = function(state){
        if (state && typeof state === 'object'){
            const ref = window.__gameRef;
            if (ref){
                const check = validateGameState(state, ref.troopConfig, ref.VALID_PROVINCE_ID_SET);
                if (!check.ok) console.warn('[net] remote state validation warnings:', check.errors);
            }
        }
        _origApplyState.apply(this, arguments);
        // Re-run highlight algorithm if 抗曹 is active and the dice values changed
        if (state && state._kangcaoActive){
            const d = state._dice || [];
            const d1 = parseInt(d[0] && d[0].value) || 1;
            const d2 = parseInt(d[1] && d[1].value) || 1;
            const sig = d1 + '-' + d2;
            if (sig !== _lastKangcaoSig){
                _lastKangcaoSig = sig;
                try { if (typeof highlightKangCaoTargets === 'function') highlightKangCaoTargets(d1, d2); }
                catch(e){ console.warn('[net] highlight restore failed', e); }
            }
        } else {
            _lastKangcaoSig = '';
        }
    };
}

/* ---------- modal ---------- */
function ensureModal(){
    let el = document.getElementById('__online_modal__');
    if (!el){
        el = document.createElement('div');
        el.id = '__online_modal__';
        el.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.8);display:none;align-items:center;justify-content:center;z-index:99999;';
        el.onclick = e => { if (e.target===el) hideModal(); };
        el.innerHTML = '<div id="__online_inner__" style="background:#1c1c1c;color:#eee;border:3px solid #FFD700;border-radius:14px;padding:26px 34px;min-width:340px;max-width:480px;font-family:\'Microsoft JhengHei\',sans-serif;text-align:center;box-shadow:0 12px 40px rgba(0,0,0,.7);"></div>';
        document.body.appendChild(el);
    }
    return el;
}
function showModal(html){
    const el = ensureModal();
    document.getElementById('__online_inner__').innerHTML = html;
    el.style.display='flex';
}
function hideModal(){ const el=document.getElementById('__online_modal__'); if(el) el.style.display='none'; }
window.hideOnlineModal = hideModal;

/* ---------- top menu ---------- */
window.openOnlineMenu = function(){
    if (net.isHost || net.isGuest){
        const connected = net.conn && net.conn.open;
        const sharedOn = isSharedMode();
        const turnOn = isTurnMode();

        // Only the host gets clickable buttons; guest sees read-only status
        const modeSection = net.isHost ? `
            <div style="margin-top:16px;padding:12px;background:rgba(0,0,0,.3);border:1px solid #444;border-radius:8px;text-align:left;">
                <div style="font-size:12px;color:#a89070;letter-spacing:1px;margin-bottom:8px;">🎮 操作模式（房主可隨時切換）</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <button onclick="window.__net.setControlMode('shared')" style="flex:1;padding:10px;border-radius:6px;cursor:pointer;font-family:inherit;font-weight:bold;font-size:13px;border:2px solid ${sharedOn?'#7cff7c':'#444'};background:${sharedOn?'linear-gradient(180deg,#2a5a2a,#1a3a1a)':'#222'};color:${sharedOn?'#d8ffd8':'#888'};">🤝 自由操作<br><span style="font-size:10px;font-weight:normal;opacity:.8;">雙方隨時都能動</span></button>
                    <button onclick="window.__net.setControlMode('turn')" style="flex:1;padding:10px;border-radius:6px;cursor:pointer;font-family:inherit;font-weight:bold;font-size:13px;border:2px solid ${turnOn?'#ff7b7b':'#444'};background:${turnOn?'linear-gradient(180deg,#5a2020,#3a1010)':'#222'};color:${turnOn?'#ffd8d8':'#888'};">🎯 輪流操作<br><span style="font-size:10px;font-weight:normal;opacity:.8;">只有當前回合方可動</span></button>
                </div>
                <div style="font-size:11px;color:#888;margin-top:8px;line-height:1.6;">目前：<b style="color:${sharedOn?'#7cff7c':'#ff7b7b'};">${sharedOn?'自由操作（雙方都可隨時操作）':'輪流操作（只有當前回合方可以操作）'}</b></div>
            </div>
        ` : `
            <div style="margin-top:16px;padding:12px;background:rgba(0,0,0,.3);border:1px solid #444;border-radius:8px;text-align:left;">
                <div style="font-size:12px;color:#a89070;letter-spacing:1px;margin-bottom:6px;">🎮 操作模式（由房主決定）</div>
                <div style="font-size:13px;font-weight:bold;color:${sharedOn?'#7cff7c':'#ff7b7b'};">${sharedOn?'🤝 自由操作（雙方都可隨時操作）':'🎯 輪流操作（只有當前回合方可以操作）'}</div>
            </div>
        `;

        showModal(`
            <h2 style="color:#FFD700;margin:0 0 14px;">🌐 線上對戰</h2>
            <p style="font-size:14px;color:#bbb;">狀態：${net.isHost?'🏠 房主':'👤 訪客'} · ${connected?'✅ 已連線':'⏳ 等待中'}</p>
            <p style="font-size:13px;color:#888;">房間：<b style="font-family:monospace;letter-spacing:3px;color:#FFD700;">${net.roomCode||'—'}</b></p>
            ${net.isHost ? `<p style="font-size:12px;color:#888;margin-top:8px;">把房間代碼給朋友，他們按「🌐 線上 → 加入房間」輸入即可。</p>` : ''}
            ${modeSection}
            <div style="margin-top:16px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
                <button onclick="window.__net.toggleDebug()" style="padding:8px 14px;background:#333;color:#7cff7c;border:1px solid #444;border-radius:6px;cursor:pointer;font-family:inherit;font-size:12px;">${net.debug?'🐞 除錯 ON':'🐞 除錯 OFF'}</button>
                <button onclick="hideOnlineModal()" style="padding:8px 20px;background:#444;color:#fff;border:1px solid #666;border-radius:6px;cursor:pointer;font-family:inherit;">關閉</button>
                <button onclick="window.__net.leave()" style="padding:8px 20px;background:#7a0000;color:#fff;border:1px solid #cc3030;border-radius:6px;cursor:pointer;font-family:inherit;">🚪 離開房間</button>
            </div>
        `);
        return;
    }
    showModal(`
        <h2 style="color:#FFD700;margin:0 0 14px;">🌐 線上對戰</h2>
        <p style="font-size:13px;color:#aaa;margin-bottom:20px;">建立房間並分享代碼，或輸入朋友給你的代碼。</p>
        <div style="display:flex;flex-direction:column;gap:12px;">
            <button onclick="window.__net.createRoom()" style="padding:12px;background:linear-gradient(180deg,#c8a040,#8a6020);color:#fff;border:1px solid #FFD700;border-radius:8px;cursor:pointer;font-family:inherit;font-weight:bold;font-size:15px;">🏠 建立房間</button>
            <button onclick="window.__net.joinRoom()" style="padding:12px;background:linear-gradient(180deg,#2a4a8a,#0f2340);color:#fff;border:1px solid #4a7ac8;border-radius:8px;cursor:pointer;font-family:inherit;font-weight:bold;font-size:15px;">🔗 加入房間</button>
            <button onclick="hideOnlineModal()" style="padding:8px;background:#333;color:#aaa;border:1px solid #555;border-radius:6px;cursor:pointer;font-family:inherit;">取消</button>
        </div>
    `);
};

window.openModeMenu = function(){
    const mc = (window.__gameRef && window.__gameRef.modeConfig) || (typeof modeConfig !== 'undefined' ? modeConfig : { cao: 'human', anti: 'human' });
    const cao = mc.cao;
    const anti = mc.anti;

    const sideRow = (label, color, key, current) => `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:14px 16px;background:#222;border:2px solid #444;border-radius:10px;">
            <span style="color:${color};font-weight:bold;font-size:16px;">${label}</span>
            <div style="display:flex;gap:8px;">
                <button onclick="setMode('${key}','human')" style="padding:8px 16px;border-radius:6px;cursor:pointer;font-family:inherit;font-weight:bold;font-size:13px;border:2px solid ${current==='human'?'#44ff88':'#555'};background:${current==='human'?'linear-gradient(180deg,#2a5a2a,#1a3a1a)':'#2a2a2a'};color:${current==='human'?'#d8ffd8':'#888'};">🧑 人類</button>
                <button onclick="setMode('${key}','ai')" style="padding:8px 16px;border-radius:6px;cursor:pointer;font-family:inherit;font-weight:bold;font-size:13px;border:2px solid ${current==='ai'?'#ffb84d':'#555'};background:${current==='ai'?'linear-gradient(180deg,#5a3a10,#3a2208)':'#2a2a2a'};color:${current==='ai'?'#ffe0b0':'#888'};">🤖 電腦</button>
            </div>
        </div>
    `;

    showModal(`
        <h2 style="color:#FFD700;margin:0 0 6px;">🎮 遊戲模式</h2>
        <p style="font-size:12px;color:#888;margin-bottom:12px;">快速選擇單人／對戰模式，或下方個別設定操作者，再按「開始遊戲」。</p>
        <div class="mode-preset-grid">
            <button class="mode-preset-btn" onclick="applyModePreset('single-cao')" style="border-color:${cao==='human'&&anti==='ai'?'#FFD700':'#555'};">⚔ 單人：我執 曹操</button>
            <button class="mode-preset-btn" onclick="applyModePreset('single-anti')" style="border-color:${cao==='ai'&&anti==='human'?'#FFD700':'#555'};">🛡 單人：我執 反曹</button>
            <button class="mode-preset-btn" onclick="applyModePreset('local-pvp')" style="border-color:${cao==='human'&&anti==='human'?'#FFD700':'#555'};">👥 雙人：本地對戰</button>
            <button class="mode-preset-btn" onclick="applyModePreset('ai-vs-ai')" style="border-color:${cao==='ai'&&anti==='ai'?'#FFD700':'#555'};">🤖 觀戰：AI vs AI</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:10px;">
            ${sideRow('曹操方', '#6fb6ff', 'cao', cao)}
            ${sideRow('反曹方', '#ff7b7b', 'anti', anti)}
        </div>
        <div style="margin-top:22px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
            <button onclick="startModeGame()" style="padding:10px 28px;background:linear-gradient(180deg,#c8a040,#8a6020);color:#fff;border:1px solid #FFD700;border-radius:8px;cursor:pointer;font-family:inherit;font-weight:bold;font-size:15px;">▶ 開始遊戲</button>
            <button onclick="hideOnlineModal()" style="padding:10px 22px;background:#444;color:#ccc;border:1px solid #666;border-radius:8px;cursor:pointer;font-family:inherit;font-size:14px;">關閉</button>
        </div>
    `);
};

net.toggleDebug = function(){
    net.debug = !net.debug;
    log('debug toggled:', net.debug);
    window.openOnlineMenu();
};

/* ---------- host: create room ---------- */
net.createRoom = function(){
    const code = makeRoomCode();
    net.roomCode = code;
    net.isHost = true;
    net.isGuest = false;
    try { sessionStorage.setItem('caowei_net', JSON.stringify({ roomCode:code, role:'host' })); } catch(e){ console.warn('[net] ignored error:', e); }	
    const peerId = 'caowei-online-' + code;

    showModal(`<h2 style="color:#FFD700;margin:0 0 14px;">🌐 建立房間中…</h2><p style="color:#888;font-size:13px;">正在與伺服器連線…</p>`);

    try { net.peer = new Peer(peerId, { debug: 2, config: ICE_SERVERS_CONFIG }); }
    catch(e){ showModal(`<h2 style="color:#ff5050;">建立失敗</h2><p style="color:#aaa;">${e.message}</p><button onclick="hideOnlineModal()" style="margin-top:12px;padding:8px 20px;background:#444;color:#fff;border:1px solid #666;border-radius:6px;cursor:pointer;font-family:inherit;">關閉</button>`); net.isHost=false; return; }

    net.peer.on('open', ()=>{
        showModal(`
            <h2 style="color:#FFD700;margin:0 0 14px;">🏠 房間已建立</h2>
            <p style="font-size:13px;color:#aaa;">將下面這串代碼分享給朋友：</p>
            <div style="margin:14px 0;padding:14px;background:#000;border:2px solid #FFD700;border-radius:10px;font-family:monospace;font-size:34px;letter-spacing:8px;color:#FFD700;font-weight:bold;">${code}</div>
            <button onclick="navigator.clipboard&&navigator.clipboard.writeText('${code}').then(()=>alert('已複製房間代碼：${code}'))" style="padding:8px 16px;background:#333;color:#FFD700;border:1px solid #FFD700;border-radius:6px;cursor:pointer;font-family:inherit;font-size:13px;">📋 複製代碼</button>
            <p style="margin-top:20px;color:#888;font-size:13px;">⏳ 等待對方加入…</p>
            <button onclick="window.__net.leave()" style="margin-top:14px;padding:6px 16px;background:#500;color:#fff;border:1px solid #a03030;border-radius:6px;cursor:pointer;font-family:inherit;font-size:12px;">取消</button>
        `);
    });

    net.peer.on('connection', (c)=>{
        if (net.conn && net.conn.open){ try{c.close();}catch(e){ console.warn('[net] ignored error:', e); } return; }
        net.conn = c;
        c.on('open', ()=>{
            c.send({ type:'HELLO', name: net.myName || '房主' });
            setTimeout(()=>net.broadcastNow(), 250);
            netToast('✅ 訪客已加入', '#7cff7c');
            showModal(`
                <h2 style="color:#FFD700;margin:0 0 14px;">✅ 已連線！</h2>
                <p style="font-size:14px;color:#7cff7c;">對方已加入房間。</p>
                <p style="font-size:13px;color:#888;">棋盤已同步。任何一方操作都會立刻反映在另一邊。</p>
                <button onclick="hideOnlineModal()" style="margin-top:14px;padding:8px 24px;background:linear-gradient(180deg,#c8a040,#8a6020);color:#fff;border:1px solid #FFD700;border-radius:6px;cursor:pointer;font-family:inherit;font-weight:bold;">開始對戰</button>
            `);
        });
        c.on('data', (data)=>{
            if (!data || typeof data!=='object') return;

            if (data.type==='ACTION'){
                // Turn-gate: verify the guest is allowed to act right now.
                if (!guestCanAct(data.action)){
                    c.send({ type:'ACTION_ACK', seq:data.seq, ok:false, error:'not_your_turn' });
                    netToast('🚫 ' + data.action + ' #' + data.seq + ' 拒絕（非訪客回合）', '#ff8080');
                    return;
                }

                log('received:', data.seq, data.action, data.args);
                net.applyingRemote = true;
                let ok = true, errMsg = null;
                try {
                    const fn = window[data.action];
                    if (typeof fn === 'function'){
                        const realArgs = (data.args || []).map(deserializeArg);
                        fn.apply(null, realArgs);
                    } else {
                        ok = false; errMsg = 'unknown action';
                        console.warn('[net] unknown action:', data.action);
                    }
                } catch(e){
                    ok = false; errMsg = e.message;
                    console.error('[net] apply action error (' + data.action + '):', e);
                }
                finally { net.applyingRemote = false; }

                try {
                    const ver = ++net._stateVer;
                    c.send({
                        type: 'ACTION_ACK',
                        seq: data.seq,
                        ver,
                        ok, error: errMsg,
                        state: JSON.stringify(window.captureGameState())
                    });
                } catch(e){ console.warn('[net] ack send failed', e); }

                netToast((ok?'← ':'❌ ') + data.action + ' #' + data.seq, ok?'#ffd700':'#ff8080');
                return;
            }

            if (data.type==='HELLO'){ net.remoteName = data.name || '訪客'; return; }
            if (data.type==='REQUEST_STATE'){ net.broadcastNow(); return; }
            if (data.type==='CHAT'){ if (typeof window.__receiveChatMessage==='function') window.__receiveChatMessage(data.msg); return; }
        });
        c.on('close', ()=>{
            net.conn = null;
            netToast('⚠️ 對方已離線', '#ff8080');
            showModal(`
                <h2 style="color:#ff8080;">⚠️ 對方已離線</h2>
                <p style="color:#aaa;font-size:13px;">你可以繼續本地遊玩，或重新建立房間。</p>
                <button onclick="window.__net.leave()" style="margin-top:12px;padding:8px 20px;background:#444;color:#fff;border:1px solid #666;border-radius:6px;cursor:pointer;font-family:inherit;">關閉房間</button>
            `);
        });
        c.on('error', err=>console.error('[net] conn error', err));
    });

    net.peer.on('error', err=>{
        console.error('[net] peer error', err);
        showModal(`<h2 style="color:#ff8080;">連線錯誤</h2><p style="color:#aaa;font-size:13px;">${err.message||err.type||'未知錯誤'}</p><button onclick="window.__net.leave()" style="margin-top:12px;padding:8px 20px;background:#444;color:#fff;border:1px solid #666;border-radius:6px;cursor:pointer;font-family:inherit;">關閉</button>`);
    });
    net.peer.on('disconnected', ()=>{ try{ net.peer.reconnect(); }catch(e){ console.warn('[net] ignored error:', e); } });
};

/* ---------- guest: join room ---------- */
net.joinRoom = function(prefilledCode){
    const raw = prefilledCode || prompt('請輸入房間代碼（6 個字母）:');
    if (!raw) return;
    const code = String(raw).trim().toUpperCase();
    if (!code) return;
    net.roomCode = code;
    net.isGuest = true;
    net.isHost = false;
    try { sessionStorage.setItem('caowei_net', JSON.stringify({ roomCode:code, role:'guest' })); } catch(e){ console.warn('[net] ignored error:', e); }	

    showModal(`<h2 style="color:#FFD700;margin:0 0 14px;">🌐 連線中…</h2><p style="color:#888;font-size:13px;">正在加入房間 <b style="font-family:monospace;letter-spacing:3px;">${code}</b></p>`);

    try { net.peer = new Peer({ debug: 2, config: ICE_SERVERS_CONFIG }); }
    catch(e){ showModal(`<h2 style="color:#ff5050;">建立失敗</h2><p style="color:#aaa;">${e.message}</p><button onclick="hideOnlineModal()" style="margin-top:12px;padding:8px 20px;background:#444;color:#fff;border:1px solid #666;border-radius:6px;cursor:pointer;font-family:inherit;">關閉</button>`); net.isGuest=false; return; }

    const timeout = setTimeout(()=>{
        if (!net.conn || !net.conn.open){
            showModal(`<h2 style="color:#ff8080;">⏱ 連線逾時</h2><p style="color:#aaa;font-size:13px;">找不到房間或網路不通。<br>請確認代碼是否正確。</p><button onclick="window.__net.leave()" style="margin-top:12px;padding:8px 20px;background:#444;color:#fff;border:1px solid #666;border-radius:6px;cursor:pointer;font-family:inherit;">關閉</button>`);
        }
    }, 30000);

    net.peer.on('open', ()=>{
        const c = net.peer.connect('caowei-online-'+code, { reliable:true });
        net.conn = c;

        c.on('open', ()=>{
            clearTimeout(timeout);
            c.send({ type:'HELLO', name: net.myName || '訪客' });
            c.send({ type:'REQUEST_STATE' });
            netToast('✅ 已連上房主', '#7cff7c');
            showModal(`
                <h2 style="color:#FFD700;margin:0 0 14px;">✅ 已連線！</h2>
                <p style="font-size:14px;color:#7cff7c;">已加入房間。</p>
                <p style="font-size:13px;color:#888;">棋盤已同步。點擊任何棋子 / 部隊會轉送給房主執行。</p>
                <button onclick="hideOnlineModal()" style="margin-top:14px;padding:8px 24px;background:linear-gradient(180deg,#2a4a8a,#0f2340);color:#fff;border:1px solid #4a7ac8;border-radius:6px;cursor:pointer;font-family:inherit;font-weight:bold;">開始對戰</button>
            `);
        });

        c.on('data', (data)=>{
            if (!data || typeof data!=='object') return;
            if (data.type==='STATE'){
                if (typeof data.ver === 'number' && data.ver < net._lastAppliedVer) return;
                if (typeof data.ver === 'number') net._lastAppliedVer = data.ver;
                try {
                    const parsed = JSON.parse(data.state);
                    net.applyingRemote = true;
                    window.applyGameState(parsed);
                } catch(e){ console.error('[net] applyState error', e); }
                finally { net.applyingRemote = false; }
                return;
            }
            if (data.type==='ACTION_ACK'){
                net._pending.delete(data.seq);
                if (data.ok){
                    if (typeof data.ver === 'number' && data.ver < net._lastAppliedVer) return;
                    if (typeof data.ver === 'number') net._lastAppliedVer = data.ver;
                    netToast('✅ #' + data.seq + ' 已確認', '#7cff7c');
                    try {
                        const parsed = JSON.parse(data.state);
                        net.applyingRemote = true;
                        window.applyGameState(parsed);
                    } catch(e){ console.error('[net] apply ack state', e); }
                    finally { net.applyingRemote = false; }
                } else {
                    const msg = (data.error === 'not_your_turn') ? '不是你的回合' : (data.error||'');
                    netToast('❌ #' + data.seq + ' 失敗: ' + msg, '#ff8080');
                }
                return;
            }
            // ★ NEW: host changed the control mode
            if (data.type==='CHAT'){ if (typeof window.__receiveChatMessage==='function') window.__receiveChatMessage(data.msg); return; }
            if (data.type==='CONTROL_MODE'){
                net.controlMode = data.mode === 'turn' ? 'turn' : 'shared';
                try { sessionStorage.setItem('caowei_ctrlMode', net.controlMode); } catch(e){ console.warn('[net] ignored error:', e); }
                netToast('🎮 房主已切換為：' + (net.controlMode === 'shared' ? '自由操作' : '輪流操作'), '#ffd700');
                // Refresh menu if open
                if (window.openOnlineMenu && document.getElementById('__online_modal__') &&
                    document.getElementById('__online_modal__').style.display === 'flex'){
                    window.openOnlineMenu();
                }
                return;
            }
        });

        c.on('close', ()=>{
            net.conn = null;
            netToast('⚠️ 與房主斷線', '#ff8080');
            showModal(`<h2 style="color:#ff8080;">⚠️ 與房主的連線中斷</h2><p style="color:#aaa;font-size:13px;">你可以繼續本地遊玩。</p><button onclick="window.__net.leave()" style="margin-top:12px;padding:8px 20px;background:#444;color:#fff;border:1px solid #666;border-radius:6px;cursor:pointer;font-family:inherit;">關閉</button>`);
        });
        c.on('error', err=>console.error('[net] conn error', err));
    });

    net.peer.on('error', err=>{
        clearTimeout(timeout);
        console.error('[net] peer error', err);
        const msg = err.type==='peer-unavailable' ? `找不到房間「${code}」` : (err.message||err.type||'未知錯誤');
        showModal(`<h2 style="color:#ff8080;">連線失敗</h2><p style="color:#aaa;font-size:13px;">${msg}</p><button onclick="window.__net.leave()" style="margin-top:12px;padding:8px 20px;background:#444;color:#fff;border:1px solid #666;border-radius:6px;cursor:pointer;font-family:inherit;">關閉</button>`);
    });
    net.peer.on('disconnected', ()=>{ try{ net.peer.reconnect(); }catch(e){ console.warn('[net] ignored error:', e); } });
};

/* ---------- leave ---------- */
net.leave = function(){
    if (net.conn && net.conn.open){ try{ net.conn.send({ type:'LEAVE' }); }catch(e){ console.warn('[net] ignored error:', e); } }
    if (net.conn){ try{ net.conn.close(); }catch(e){ console.warn('[net] ignored error:', e); } net.conn=null; }
    if (net.peer){ try{ net.peer.destroy(); }catch(e){ console.warn('[net] ignored error:', e); } net.peer=null; }	
    net.isHost = net.isGuest = false;
    net.roomCode = net.remoteName = null;
    _lastKangcaoSig = '';
    net._stateVer = 0; net._lastAppliedVer = 0;
    net._pending.clear();	
    try { sessionStorage.removeItem('caowei_net'); } catch(e){ console.warn('[net] ignored error:', e); }	
    hideModal();
};

/* ---------- player name ---------- */

/* ══════════════════════════════════════════════════════════════════
   ★ Remote dice-roll animation
   ──────────────────────────────────────────────────────────────────
   When a state update arrives showing a die mid-roll, we start a
   LOCAL flicker here. The flicker keeps going until either:
     • the host's settled value arrives (buffered in dataset.remoteFinal), or
     • MAX_DURATION elapses (safety net).
   MIN_DURATION guarantees the animation is visibly LONGER than the
   host's ~200ms roll, so the viewer actually perceives the roll.
   ══════════════════════════════════════════════════════════════════ */
window.startRemoteDiceFlicker = function(el, finalValue){
  if (!el || !el.dataset) return;

  if (el.dataset.remoteRolling === 'true'){
    /* Already animating — just record the newly-arrived final value. */
    if (finalValue !== undefined) el.dataset.remoteFinal = String(finalValue);
    return;
  }

  el.dataset.remoteRolling = 'true';
  el.dataset.rolling = 'true';
  if (finalValue !== undefined) el.dataset.remoteFinal = String(finalValue);
  else delete el.dataset.remoteFinal;

  const start       = Date.now();
  const MAX_DURATION = 2500;   /* absolute cap for a stuck/missing final value */
  const MIN_DURATION = 400;    /* floor — keeps the remote animation longer than host's */
  const FLICKER_MS   = 60;

  const timer = setInterval(() => {
    const elapsed = Date.now() - start;

    /* Final value received AND minimum visible time satisfied → settle */
    if (el.dataset.remoteFinal !== undefined
        && el.dataset.remoteFinal !== ''
        && elapsed >= MIN_DURATION){
      clearInterval(timer);
      el.dataset.value = el.dataset.remoteFinal;
      el.dataset.rolling = 'false';
      delete el.dataset.remoteRolling;
      delete el.dataset.remoteFinal;
      return;
    }

    /* Safety net — stop flickering if the final value never arrives */
    if (elapsed > MAX_DURATION){
      clearInterval(timer);
      el.dataset.rolling = 'false';
      delete el.dataset.remoteRolling;
      delete el.dataset.remoteFinal;
      return;
    }

    /* Keep flickering */
    el.dataset.value = Math.floor(Math.random() * 6) + 1;
  }, FLICKER_MS);
};
net.myName = (function(){ try { return localStorage.getItem('caowei_myname') || null; } catch(e){ return null; } })();
function ensureName(){
    if (net.myName) return true;
    const n = prompt('請輸入你的名稱（顯示給對手）:', '玩家');
    if (!n) return false;
    net.myName = n.slice(0, 12);
    try { localStorage.setItem('caowei_myname', net.myName); } catch(e){ console.warn('[net] ignored error:', e); }
    return true;
}
/* Offer to rejoin if a session was interrupted */
(function(){
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem('caowei_net') || 'null'); } catch(e){ console.warn('[net] ignored error:', e); }
    if (!saved || !saved.roomCode) return;
    if (saved.role === 'guest') {
        setTimeout(()=>{
            if (confirm('偵測到未結束的線上對戰（房間 ' + saved.roomCode + '）。要重新加入嗎？')) {
                net.joinRoom(saved.roomCode);
            } else {
                try { sessionStorage.removeItem('caowei_net'); } catch(e){ console.warn('[net] ignored error:', e); }
            }
        }, 400);
    }
})();
log('online patch loaded ✔');
})();

window.__netSendChat = function(msg){ const n = window.__net; if (n && n.conn) { try { n.conn.send({ type:'CHAT', msg }); } catch(e){ console.warn('[net] chat send failed', e); } } };
