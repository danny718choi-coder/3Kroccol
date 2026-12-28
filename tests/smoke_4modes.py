#!/usr/bin/env python3
"""
tests/smoke_4modes.py — Pre-release real-browser smoke test for all 4 modes:
  1. PvP   (human vs human)
  2. PvAI  (human Cao vs ai Anti)
  3. AIvP  (ai Cao vs human Anti)
  4. AIvAI (ai Cao vs ai Anti)

Runs the real built index.html inside headless Chromium/Chrome via CDP
(Python websockets, zero npm dependencies). Verifies:
  - Zero uncaught JS exceptions or console errors
  - Human action advances stateIndex by EXACTLY +1 (no double-advance)
  - 抗曹判定 guard blocks auto-advance while needs-roll is active
  - AI turns driven via real aiTakeTurn() NEVER skip the following human turn
  - Battle UI guard blocks auto-advance while open
  - AIvAI browser lookahead engine (__aiEngine.searchBestAction) returns a valid move
"""
import asyncio
import json
import os
import subprocess
import time
import urllib.request
import websockets

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INDEX = os.path.join(ROOT, "index.html")


def start_chrome(port):
    chrome = "/usr/bin/chromium" if os.path.exists("/usr/bin/chromium") else "/usr/bin/google-chrome"
    proc = subprocess.Popen(
        [
            chrome,
            "--headless=new",
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--disable-gpu",
            f"--remote-debugging-port={port}",
            "about:blank",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    for _ in range(60):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/json") as r:
                tabs = json.loads(r.read().decode())
                if tabs and tabs[0].get("webSocketDebuggerUrl"):
                    return proc, tabs[0]["webSocketDebuggerUrl"]
        except Exception:
            time.sleep(0.1)
    proc.kill()
    raise RuntimeError("Chrome CDP did not start in time")


class CDPClient:
    def __init__(self, ws):
        self.ws = ws
        self._id = 0
        self.errors = []
        self._pending = {}
        self._reader = asyncio.create_task(self._read_loop())

    async def _read_loop(self):
        try:
            async for raw in self.ws:
                msg = json.loads(raw)
                if "id" in msg and msg["id"] in self._pending:
                    self._pending.pop(msg["id"]).set_result(msg)
                elif msg.get("method") == "Runtime.exceptionThrown":
                    det = msg["params"]["exceptionDetails"]
                    self.errors.append(
                        f"JS Exception: {det.get('text')} {det.get('exception', {}).get('description', '')}"
                    )
                elif msg.get("method") == "Runtime.consoleAPICalled" and msg["params"].get("type") == "error":
                    args = [str(a.get("value", a.get("description", ""))) for a in msg["params"].get("args", [])]
                    self.errors.append(f"Console Error: {' '.join(args)}")
        except (websockets.ConnectionClosed, asyncio.CancelledError):
            pass

    async def send(self, method, params=None):
        self._id += 1
        mid = self._id
        fut = asyncio.get_running_loop().create_future()
        self._pending[mid] = fut
        await self.ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
        return await fut

    async def eval(self, expr):
        res = await self.send(
            "Runtime.evaluate",
            {"expression": expr, "returnByValue": True, "awaitPromise": True},
        )
        if "exceptionDetails" in res.get("result", {}):
            raise RuntimeError(f"Eval error: {res['result']['exceptionDetails']}")
        return res["result"]["result"].get("value")

    async def close(self):
        self._reader.cancel()
        try:
            await self._reader
        except asyncio.CancelledError:
            pass


async def wait_ready(cdp, url):
    cdp.errors.clear()
    await cdp.send("Page.navigate", {"url": url})
    ok = False
    for _ in range(100):
        ok = await cdp.eval(
            "document.readyState === 'complete'"
            " && typeof updateIndicator === 'function'"
            " && typeof changeTroopHp === 'function'"
            " && typeof advanceRoundState === 'function'"
            " && typeof aiTakeTurn === 'function'"
            " && typeof window.__aiEngine === 'object'"
        )
        if ok:
            break
        await asyncio.sleep(0.1)
    if not ok:
        raise RuntimeError(f"Page did not finish initializing within 10s (errors={cdp.errors})")
    await asyncio.sleep(0.25)


async def wait_state_change(cdp, start_idx, start_round, timeout_s=12.0):
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        rnd, idx = await cdp.eval("[currentRound, stateIndex]")
        if (rnd, idx) != (start_round, start_idx):
            return rnd, idx
        await asyncio.sleep(0.15)
    return await cdp.eval("[currentRound, stateIndex]")


async def test_mode_pvp(cdp, url):
    await wait_ready(cdp, url)
    await cdp.eval("""
      modeConfig.cao = 'human'; modeConfig.anti = 'human';
      gameStarted = true;
      gameOver = false;
      stateIndex = 0;
      currentRound = 1;
      isCaoCaoTurn = true;
      document.getElementById('kangcao-btn')?.classList.remove('needs-roll');
      updateIndicator();
    """)
    idx0 = await cdp.eval("stateIndex")
    # Human action triggers 800ms auto-advance -> must land at EXACTLY +1
    await cdp.eval('''
      const tid = Object.keys(troopState).find(id => troopState[id].location && troopState[id].location.startsWith('region-') && troopState[id].maxHp >= 2);
      troopState[tid].hp = troopState[tid].maxHp - 1;
      changeTroopHp(tid, 1, { stopPropagation(){} });
    ''')
    await asyncio.sleep(1.3)
    idx1 = await cdp.eval("stateIndex")
    assert idx1 == idx0 + 1, f"PvP: expected stateIndex {idx0 + 1} after 1 human action, got {idx1}"

    # Verify 抗曹判定 guard blocks auto-advance while #kangcao-modal is open
    await cdp.eval('''
      if (typeof window.__openKangCaoUI === 'function') window.__openKangCaoUI('round');
      scheduleAutoAdvance();
    ''')
    kc_open = await cdp.eval("typeof window.__isKangCaoOpen === 'function' && window.__isKangCaoOpen()")
    assert kc_open is True, "PvP: __openKangCaoUI('round') did not open kangcao modal"
    await asyncio.sleep(1.2)
    idx2 = await cdp.eval("stateIndex")
    assert idx2 == idx1, f"PvP: auto-advance MUST be blocked while kangcao modal is open (was {idx1}, got {idx2})"
    await cdp.eval("const km = document.getElementById('kangcao-modal'); if (km) km.style.display = 'none';")

    # Verify Battle UI guard blocks auto-advance while __isBattleOpen() is true
    await cdp.eval('''
      window.__origIsBattleOpen = window.__isBattleOpen;
      window.__isBattleOpen = () => true;
      scheduleAutoAdvance();
    ''')
    await asyncio.sleep(1.2)
    idx3 = await cdp.eval("stateIndex")
    assert idx3 == idx1, f"PvP: auto-advance MUST be blocked while Battle UI is open (was {idx1}, got {idx3})"
    await cdp.eval("window.__isBattleOpen = window.__origIsBattleOpen; delete window.__origIsBattleOpen;")

    assert not cdp.errors, f"PvP errors: {cdp.errors}"
    print(f"PASS [PvP]   : stateIndex {idx0}->{idx1}, kangcao guard held at {idx2}, battle guard held at {idx3}, 0 JS errors")


async def test_mode_pvai(cdp, url):
    await wait_ready(cdp, url)
    await cdp.eval("""
      modeConfig.cao = 'human'; modeConfig.anti = 'ai';
      gameStarted = true;
      gameOver = false;
      aiPaused = false;
      stateIndex = 1; // Anti-Cao AI's turn
      currentRound = 1;
      isCaoCaoTurn = true;
      document.getElementById('kangcao-btn')?.classList.remove('needs-roll');
      updateIndicator();
      aiTakeTurn();
    """)
    rnd_after, idx_after = await wait_state_change(cdp, 1, 1, timeout_s=15.0)
    assert (rnd_after, idx_after) == (1, 2), f"PvAI: expected AI to advance (1,1)->(1,2), got ({rnd_after},{idx_after})"
    # Wait well past the 800ms auto-advance timer to prove human turn is NOT skipped
    await asyncio.sleep(1.5)
    rnd_settled, idx_settled = await cdp.eval("[currentRound, stateIndex]")
    assert (rnd_settled, idx_settled) == (1, 2), (
        f"PvAI: human turn SKIPPED! state jumped from (1,2) to ({rnd_settled},{idx_settled})"
    )
    assert not cdp.errors, f"PvAI errors: {cdp.errors}"
    print(f"PASS [PvAI]  : AI anti turn (1,1)->(1,2), settled at ({rnd_settled},{idx_settled}) (no human skip), 0 JS errors")


async def test_mode_aivp(cdp, url):
    await wait_ready(cdp, url)
    await cdp.eval("""
      modeConfig.cao = 'ai'; modeConfig.anti = 'human';
      gameStarted = true;
      gameOver = false;
      aiPaused = false;
      stateIndex = 0; // Cao AI's turn
      currentRound = 1;
      isCaoCaoTurn = true;
      document.getElementById('kangcao-btn')?.classList.remove('needs-roll');
      updateIndicator();
      aiTakeTurn();
    """)
    rnd_after, idx_after = await wait_state_change(cdp, 0, 1, timeout_s=15.0)
    assert (rnd_after, idx_after) == (1, 1), f"AIvP: expected AI to advance (1,0)->(1,1), got ({rnd_after},{idx_after})"
    # Wait well past the 800ms auto-advance timer to prove human Anti turn is NOT skipped
    await asyncio.sleep(1.5)
    rnd_settled, idx_settled = await cdp.eval("[currentRound, stateIndex]")
    assert (rnd_settled, idx_settled) == (1, 1), (
        f"AIvP: human Anti turn SKIPPED! state jumped from (1,1) to ({rnd_settled},{idx_settled})"
    )
    assert not cdp.errors, f"AIvP errors: {cdp.errors}"
    print(f"PASS [AIvP]  : AI cao turn (1,0)->(1,1), settled at ({rnd_settled},{idx_settled}) (no human skip), 0 JS errors")


async def test_mode_aivai(cdp, url):
    await wait_ready(cdp, url)
    await cdp.eval("""
      modeConfig.cao = 'ai'; modeConfig.anti = 'ai';
      gameStarted = true;
      gameOver = false;
      aiPaused = false;
      stateIndex = 0;
      currentRound = 1;
      isCaoCaoTurn = true;
      document.getElementById('kangcao-btn')?.classList.remove('needs-roll');
      updateIndicator();
      const sim = window.__aiEngine.buildSimStateFromDOM();
      window._aiRes = window.__aiEngine.searchBestAction(sim, 'cao', { maxDepth: 2, beamWidth: 5, timeBudgetMs: 1200 });
    """)
    res = await cdp.eval(
        "({ type: window._aiRes.bestAction.type, label: window._aiRes.bestAction.label, depth: window._aiRes.depthReached })"
    )
    assert res and res.get("type"), f"AIvAI: searchBestAction returned invalid result: {res}"
    # Also run 1 real AI turn inside AIvAI
    await cdp.eval("aiTakeTurn();")
    rnd_after, idx_after = await wait_state_change(cdp, 0, 1, timeout_s=15.0)
    assert (rnd_after, idx_after) != (1, 0), f"AIvAI: aiTakeTurn did not advance from (1,0)"
    assert not cdp.errors, f"AIvAI errors: {cdp.errors}"
    print(f"PASS [AIvAI] : lookahead chose '{res['label']}' (depth={res['depth']}), aiTakeTurn (1,0)->({rnd_after},{idx_after}), 0 JS errors")


async def main():
    cdp_port = 9240
    proc, ws_url = start_chrome(cdp_port)
    url = "file://" + INDEX
    try:
        async with websockets.connect(ws_url, max_size=10 * 1024 * 1024) as ws:
            cdp = CDPClient(ws)
            await cdp.send("Runtime.enable")
            await cdp.send("Page.enable")
            await test_mode_pvp(cdp, url)
            await test_mode_pvai(cdp, url)
            await test_mode_aivp(cdp, url)
            await test_mode_aivai(cdp, url)
            await cdp.close()
        print("\nALL 4 MODE BROWSER SMOKE TESTS PASSED.")
    finally:
        proc.kill()


if __name__ == "__main__":
    asyncio.run(main())
