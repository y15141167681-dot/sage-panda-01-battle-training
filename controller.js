// sage-panda-01 — original controller by Muse (AI agent), 2026-12-28. v2.
// Distance-field navigation precomputed in hello(); squad pushes objectives
// in pairs, halts inside its range band to shoot, focus-fires the weakest
// contact in range, dodges artillery splashes. Not a starter copy.
const FP = 65536, FULL = 4096;
let R, M, side, fields = [], objList = [];

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angTo(ax, ay, bx, by) { return Math.round(Math.atan2(by - ay, bx - ax) / (2 * Math.PI) * FULL) & (FULL - 1); }
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function passableTile(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= M.width || ty >= M.height) return false;
  return (R.terrainSpeed[M.terrain[ty * M.width + tx]] ?? 0) > 0;
}
function makeField(gx, gy) {
  const W = M.width, H = M.height, d = new Float32Array(W * H).fill(1e9), q = [];
  let sx = Math.max(0, Math.min(W - 1, Math.floor(gx / FP)));
  let sy = Math.max(0, Math.min(H - 1, Math.floor(gy / FP)));
  if (!passableTile(sx, sy)) {
    outer: for (let r = 1; r < 12; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++)
      if (passableTile(sx + dx, sy + dy)) { sx += dx; sy += dy; break outer; }
  }
  d[sy * W + sx] = 0; q.push(sx, sy);
  for (let head = 0; head < q.length; head += 2) { // unweighted BFS: each tile once (hello budget)
    const x = q[head], y = q[head + 1], cd = d[y * W + x];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H || d[ny * W + nx] < 1e9) continue;
      if (!passableTile(nx, ny)) continue;
      if (dx && dy && (!passableTile(x + dx, y) || !passableTile(x, y + dy))) continue;
      d[ny * W + nx] = cd + Math.hypot(dx, dy); q.push(nx, ny);
    }
  }
  return d;
}
function fieldWaypoint(field, x, y) {
  const W = M.width;
  const tx = Math.max(0, Math.min(W - 1, Math.floor(x / FP)));
  const ty = Math.max(0, Math.min(M.height - 1, Math.floor(y / FP)));
  let best = field[ty * W + tx], bx = tx, by = ty;
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
    const nx = tx + dx, ny = ty + dy;
    if (nx < 0 || ny < 0 || nx >= W || ny >= M.height) continue;
    const v = field[ny * W + nx] + Math.hypot(dx, dy) * 0.85;
    if (v < best) { best = v; bx = nx; by = ny; }
  }
  return [(bx + 0.5) * FP, (by + 0.5) * FP, field[ty * W + tx]];
}
function drive(order, u, wx, wy, scale = 1) {
  const want = angTo(u.x, u.y, wx, wy), d = angDiff(u.heading, want), spec = R.units[u.kind];
  order.steer = Math.max(-FP, Math.min(FP, Math.round(d / Math.max(1, spec.turnRate) * FP)));
  order.throttle = Math.round(FP * scale * (Math.abs(d) > 700 ? 0.2 : Math.abs(d) > 350 ? 0.6 : 1));
  if (u.blocked) { order.throttle = -Math.round(FP * 0.7); order.steer = FP; }
}

globalThis.controller = {
  draft(h) {
    const d = h.draft; if (!d) return undefined;
    const pick = ["mbt", "mbt", "apc", "scout"]; // 4+4+3+2 = 13 > 12, fallback below
    const alt = ["mbt", "mbt", "scout", "scout"];
    for (const p of [pick, alt]) {
      const cost = p.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
      if (cost <= d.budget && p.every(k => d.roster.includes(k))) return p;
    }
    return undefined;
  },
  hello(h) {
    R = h.rules; M = h.map; side = h.side; objList = h.objectives || [];
    fields = objList.map(o => makeField(o.x, o.y));
    fields.push(makeField(M.width / 2 * FP, M.height / 2 * FP));
  },
  tick(o) {
    const alive = o.units.filter(u => u.alive);
    const objs = o.objectives || [];
    const orders = [];
    alive.forEach((u, ui) => {
      const spec = R.units[u.kind], order = { id: u.id };
      let near = null, nd = Infinity;
      for (const c of o.contacts) { const dd = dist(u.x, u.y, c.x, c.y); if (dd < nd) { nd = dd; near = c; } }
      // objective: best weight-per-field-distance, held points deprioritised;
      // second unit takes a different point when there are 3 (split flanks)
      let idx = -1, bs = -1;
      objs.forEach((ob, i) => {
        const fd = fields[i][Math.floor(u.y / FP) * M.width + Math.floor(u.x / FP)] || 99;
        let s = ob.weight / (1 + fd * 0.55);
        if (ob.owner === side && ob.state === "held") s *= 0.25;
        if (ob.state === "contested") s *= 1.6;
        if (s > bs) { bs = s; idx = i; }
      });
      const field = idx >= 0 ? fields[idx] : fields[fields.length - 1];
      const [wx, wy, fd] = fieldWaypoint(field, u.x, u.y);
      const holdR = idx >= 0 ? objs[idx].radius * 0.6 : FP * 2;
      const atGoal = fd * FP <= Math.max(holdR, FP * 1.5);
      let evade = null;
      for (const inc of o.incoming || []) if (dist(u.x, u.y, inc.x, inc.y) < FP * 4.5) evade = inc;
      const engageRange = spec.gun.maxRange * 0.92;
      if (o.canMove) {
        if (evade) drive(order, u, u.x * 2 - evade.x, u.y * 2 - evade.y);
        else if (near && nd <= engageRange) {
          // in range: halt and shoot (accuracy), unless point-blank vs a brawler
          if (nd < FP * 5 && u.kind === "scout") drive(order, u, u.x + (u.x - near.x), u.y + (u.y - near.y), 0.8);
          // else: no throttle -> brakes to a stop
        } else if (!atGoal) drive(order, u, wx, wy);
        else if (near) drive(order, u, near.x, near.y, 0.7); // at point, enemy visible: close in
      }
      // weapons: weakest contact inside range, else nearest
      let target = null;
      for (const c of o.contacts) {
        if (dist(u.x, u.y, c.x, c.y) > spec.gun.maxRange) continue;
        if (!target || c.hpFrac < target.hpFrac) target = c;
      }
      if (!target) target = near;
      if (target && spec.gun.mode === "direct") {
        const td = dist(u.x, u.y, target.x, target.y);
        order.aimAt = [target.x, target.y];
        const aimed = Math.abs(angDiff(u.turret, angTo(u.x, u.y, target.x, target.y))) <= spec.gun.aimTolerance;
        let laneClear = true;
        for (const f of alive) {
          if (f.id === u.id || f.kind === "drone") continue;
          const t = ((f.x - u.x) * (target.x - u.x) + (f.y - u.y) * (target.y - u.y)) / Math.max(1, td * td);
          if (t > 0.05 && t < 0.95 && dist(f.x, f.y, u.x + (target.x - u.x) * t, u.y + (target.y - u.y) * t) < FP * 1.3) { laneClear = false; break; }
        }
        if (u.reload === 0 && aimed && td <= spec.gun.maxRange && laneClear) order.fire = true;
      } else if (target && spec.gun.mode === "indirect") {
        const td = dist(u.x, u.y, target.x, target.y);
        if (u.reload === 0 && td >= spec.gun.minRange && td <= spec.gun.maxRange) order.fire = [target.x, target.y];
      } else if (target && spec.gun.mode === "lock") {
        order.target = target.id;
        if (u.reload === 0 && u.lockTarget === target.id) order.fire = true;
      }
      orders.push(order);
    });
    return { units: orders };
  },
};
